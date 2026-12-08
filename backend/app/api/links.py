"""笔记连接 API：回答卡片（chat）与笔记卡片（note）之间的连接关系。"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.projects import _get_project_or_404
from app.db import get_db
from app.models import ConversationNode, NodeEdge, NoteLink, User
from app.schemas import NoteLinkCreate, NoteLinkOut, NoteLinksSync
from app.services.auth import require_user
from app.services.graph import create_edge, project_edges

router = APIRouter(prefix="/api/projects", tags=["links"])


def _validate_pair(
    db: Session, project_id: str, item: NoteLinkCreate
) -> tuple[ConversationNode, ConversationNode]:
    """校验一条连接：同画布、起点为回答卡片、终点为笔记卡片、且不能是同一节点。"""
    if item.answer_node_id == item.note_node_id:
        raise HTTPException(status_code=400, detail="回答卡片与笔记卡片不能相同")

    answer = db.get(ConversationNode, item.answer_node_id)
    if answer is None or answer.project_id != project_id:
        raise HTTPException(status_code=400, detail="回答卡片不属于该画布")
    note = db.get(ConversationNode, item.note_node_id)
    if note is None or note.project_id != project_id:
        raise HTTPException(status_code=400, detail="笔记卡片不属于该画布")
    if answer.node_type != "chat":
        raise HTTPException(status_code=400, detail="连接的起点必须是回答卡片")
    if note.node_type != "note":
        raise HTTPException(status_code=400, detail="连接的终点必须是笔记卡片")
    return answer, note


def _link_dto(link: NoteLink) -> dict:
    """连接 ORM 转 camelCase 字典。"""
    return NoteLinkOut.model_validate(link).model_dump(by_alias=True)


def _project_links(db: Session, project_id: str) -> list[NoteLink]:
    """取画布全部连接，按创建时间排序。"""
    return list(
        db.scalars(
            select(NoteLink)
            .where(NoteLink.project_id == project_id)
            .order_by(NoteLink.created_at)
        ).all()
    )


def _derived_links(db: Session, project_id: str) -> list[dict]:
    """从通用边派生旧版笔记连接视图（chat -> note）。"""
    edges = project_edges(db, project_id)
    node_types = {
        node.id: node.node_type
        for node in db.scalars(
            select(ConversationNode).where(ConversationNode.project_id == project_id)
        ).all()
    }
    return [
        {
            "id": edge.id,
            "projectId": project_id,
            "answerNodeId": edge.source_id,
            "noteNodeId": edge.target_id,
        }
        for edge in edges
        if node_types.get(edge.source_id) == "chat"
        and node_types.get(edge.target_id) == "note"
    ]


@router.get("/{project_id}/links")
def list_links(
    project_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> list[dict]:
    """列出画布的全部笔记连接。"""
    _get_project_or_404(db, project_id, user)
    return _derived_links(db, project_id)


@router.post("/{project_id}/links")
def create_link(
    project_id: str,
    payload: NoteLinkCreate,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """新建一条连接；已存在的组合幂等返回原记录。"""
    _get_project_or_404(db, project_id, user)
    answer, note = _validate_pair(db, project_id, payload)

    existing = db.scalar(
        select(NoteLink).where(
            NoteLink.project_id == project_id,
            NoteLink.answer_node_id == answer.id,
            NoteLink.note_node_id == note.id,
        )
    )
    if existing is not None:
        return _link_dto(existing)

    link = NoteLink(
        project_id=project_id,
        answer_node_id=answer.id,
        note_node_id=note.id,
    )
    db.add(link)
    # 兼容旧笔记连接 API：同时维护通用边
    create_edge(db, project_id, answer, note)
    db.commit()
    db.refresh(link)
    return _link_dto(link)


@router.delete("/{project_id}/links/{link_id}")
def delete_link(
    project_id: str,
    link_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """删除一条连接。"""
    _get_project_or_404(db, project_id, user)
    # 新前端使用通用边 id；旧客户端仍可能传 NoteLink id
    edge = db.get(NodeEdge, link_id)
    if edge is not None and edge.project_id == project_id:
        db.execute(
            delete(NoteLink).where(
                NoteLink.project_id == project_id,
                NoteLink.answer_node_id == edge.source_id,
                NoteLink.note_node_id == edge.target_id,
            )
        )
        db.delete(edge)
        db.commit()
        return {"ok": True}

    link = db.get(NoteLink, link_id)
    if link is None or link.project_id != project_id:
        raise HTTPException(status_code=404, detail="连接不存在")
    # 同步删除通用边
    db.execute(
        delete(NodeEdge).where(
            NodeEdge.project_id == project_id,
            NodeEdge.source_id == link.answer_node_id,
            NodeEdge.target_id == link.note_node_id,
        )
    )
    db.delete(link)
    db.commit()
    return {"ok": True}


@router.put("/{project_id}/links")
def sync_links(
    project_id: str,
    payload: NoteLinksSync,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> list[dict]:
    """全量覆盖连接（撤销用）：先整体校验，再删除重建，保证失败时不部分写入。"""
    _get_project_or_404(db, project_id, user)

    # 先全量校验并去重，任意一项非法直接 400，此时尚未改动数据库
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in payload.links:
        answer, note = _validate_pair(db, project_id, item)
        key = (answer.id, note.id)
        if key in seen:
            continue
        seen.add(key)
        pairs.append(key)

    old_pairs = [
        (link.answer_node_id, link.note_node_id)
        for link in _project_links(db, project_id)
    ]
    db.execute(delete(NoteLink).where(NoteLink.project_id == project_id))
    # 只删除旧 NoteLink 对应的通用边，保留其它通用连接
    for answer_id, note_id in old_pairs:
        db.execute(
            delete(NodeEdge).where(
                NodeEdge.project_id == project_id,
                NodeEdge.source_id == answer_id,
                NodeEdge.target_id == note_id,
            )
        )
    links = [
        NoteLink(
            project_id=project_id,
            answer_node_id=answer_id,
            note_node_id=note_id,
        )
        for answer_id, note_id in pairs
    ]
    db.add_all(links)
    # 旧 API 全量覆盖后，重新建立对应的通用边
    for answer_id, note_id in pairs:
        answer = db.get(ConversationNode, answer_id)
        note = db.get(ConversationNode, note_id)
        if answer is not None and note is not None:
            create_edge(db, project_id, answer, note)
    db.commit()
    for link in links:
        db.refresh(link)
    return [_link_dto(link) for link in links]
