"""通用卡片连接 API：任意 chat / note 卡片之间的 DAG 边。"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.projects import _get_project_or_404
from app.db import get_db
from app.models import ConversationNode, NodeEdge, User
from app.schemas import EdgeCreate, EdgeOut, EdgesSync
from app.services.auth import require_user
from app.services.graph import (
    create_edge,
    edge_to_dto,
    project_edges,
    sync_primary_parent,
    would_create_cycle,
)

router = APIRouter(prefix="/api/projects", tags=["edges"])


def _get_edge_or_404(db: Session, project_id: str, edge_id: str) -> NodeEdge:
    """按 id 取连接并校验画布归属。"""
    edge = db.get(NodeEdge, edge_id)
    if edge is None or edge.project_id != project_id:
        raise HTTPException(status_code=404, detail="连接不存在")
    return edge


def _get_node_or_400(db: Session, project_id: str, node_id: str) -> ConversationNode:
    """取连接端点；不存在或不属于该画布时返回 400。"""
    node = db.get(ConversationNode, node_id)
    if node is None or node.project_id != project_id:
        raise HTTPException(status_code=400, detail="连接端点不属于该画布")
    return node


@router.get("/{project_id}/edges")
def list_edges(
    project_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> list[dict]:
    """列出画布的全部通用连接。"""
    _get_project_or_404(db, project_id, user)
    return [edge_to_dto(edge) for edge in project_edges(db, project_id)]


@router.post("/{project_id}/edges")
def add_edge(
    project_id: str,
    payload: EdgeCreate,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """新建 source -> target 连接；已存在则幂等返回。"""
    _get_project_or_404(db, project_id, user)
    source = _get_node_or_400(db, project_id, payload.source_id)
    target = _get_node_or_400(db, project_id, payload.target_id)
    edge = create_edge(db, project_id, source, target)
    db.commit()
    db.refresh(edge)
    return edge_to_dto(edge)


@router.delete("/{project_id}/edges/{edge_id}")
def remove_edge(
    project_id: str,
    edge_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """删除一条连接；若它是目标卡片的主父边，自动改选下一条入边。"""
    _get_project_or_404(db, project_id, user)
    edge = _get_edge_or_404(db, project_id, edge_id)
    target = db.get(ConversationNode, edge.target_id)
    db.delete(edge)
    db.flush()
    if target is not None:
        sync_primary_parent(db, target)
    db.commit()
    return {"ok": True}


@router.put("/{project_id}/edges")
def sync_edges(
    project_id: str,
    payload: EdgesSync,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> list[dict]:
    """全量覆盖连接（撤销用）：先整体校验环，再删除重建。"""
    _get_project_or_404(db, project_id, user)

    # 先校验端点与自环
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in payload.edges:
        if item.source_id == item.target_id:
            raise HTTPException(status_code=400, detail="卡片不能连接自身")
        _get_node_or_400(db, project_id, item.source_id)
        _get_node_or_400(db, project_id, item.target_id)
        key = (item.source_id, item.target_id)
        if key in seen:
            continue
        seen.add(key)
        pairs.append(key)

    # 新边集合的环检测：Kahn 拓扑
    nodes = {node_id for pair in pairs for node_id in pair}
    adjacency: dict[str, list[str]] = {node_id: [] for node_id in nodes}
    indegree: dict[str, int] = {node_id: 0 for node_id in nodes}
    for source_id, target_id in pairs:
        adjacency[source_id].append(target_id)
        indegree[target_id] = indegree.get(target_id, 0) + 1
    queue = [node_id for node_id in nodes if indegree.get(node_id, 0) == 0]
    visited = 0
    while queue:
        current = queue.pop()
        visited += 1
        for next_id in adjacency.get(current, []):
            indegree[next_id] -= 1
            if indegree[next_id] == 0:
                queue.append(next_id)
    if visited != len(nodes):
        raise HTTPException(status_code=400, detail="连接集合中存在环")

    # 复用已有边的 id 与创建时间，保证撤销后上下文顺序稳定
    existing = {
        (edge.source_id, edge.target_id): edge
        for edge in project_edges(db, project_id)
    }
    db.execute(delete(NodeEdge).where(NodeEdge.project_id == project_id))
    created: list[NodeEdge] = []
    for source_id, target_id in pairs:
        old = existing.get((source_id, target_id))
        kwargs: dict = {
            "project_id": project_id,
            "source_id": source_id,
            "target_id": target_id,
        }
        if old is not None:
            kwargs["id"] = old.id
            kwargs["created_at"] = old.created_at
        edge = NodeEdge(**kwargs)
        db.add(edge)
        created.append(edge)
    db.flush()

    # 重算画布内所有节点的主父节点
    targets = db.scalars(
        select(ConversationNode).where(ConversationNode.project_id == project_id)
    ).all()
    for node in targets:
        sync_primary_parent(db, node)
    db.commit()
    for edge in created:
        db.refresh(edge)
    return [edge_to_dto(edge) for edge in created]
