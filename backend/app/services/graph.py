"""节点相关的共用查询与序列化辅助函数。"""

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import ConversationNode, NodeEdge, Project
from app.schemas import EdgeOut, NodeOut
from app.services import settings as runtime_settings

# 笔记卡片的默认尺寸与最小尺寸（笔记不共享全局卡片尺寸）
NOTE_DEFAULT_WIDTH = 320
NOTE_DEFAULT_HEIGHT = 220
NOTE_MIN_WIDTH = 280
NOTE_MIN_HEIGHT = 240


def get_owned_node(
    db: Session, node_id: str, user=None, detail: str = "节点不存在"
) -> ConversationNode:
    """按 id 取节点并校验归属；local 模式（user 为空）只校验存在性。

    server 模式下非本人节点一律按不存在处理，避免泄露资源存在性。
    """
    node = db.get(ConversationNode, node_id)
    if node is None:
        raise HTTPException(status_code=404, detail=detail)
    if user is not None:
        project = db.get(Project, node.project_id)
        if project is None or project.owner_id != user.id:
            raise HTTPException(status_code=404, detail=detail)
    return node


def node_to_dto(node: ConversationNode) -> dict:
    """ORM 节点转 camelCase 字典：解析 suggestions JSON，时间转 ISO 字符串。"""
    data = NodeOut.model_validate(node)
    # 旧库没有 prompt 列时回落到标题，保证前端始终拿到原始提问
    if not data.prompt:
        data.prompt = node.question or ""
    return data.model_dump(by_alias=True)


def next_child_position(
    db: Session, parent: ConversationNode, user=None
) -> tuple[float, float]:
    """按连接方式与「卡片间距」计算新子节点坐标。

    第一子卡片永远是主干：父卡片正右方、同一 y。
    第二个及以后为分支头：
    - 直接分支：父卡片正下方，同 x 列；
    - 共用母线：父卡片右侧下一列，纵向错开。
    """
    runtime = runtime_settings.effective(db, user)
    gap = runtime["card_gap"]
    style = runtime["connection_style"]
    sibling_count = (
        db.scalar(
            select(func.count())
            .select_from(ConversationNode)
            .where(ConversationNode.parent_id == parent.id)
        )
        or 0
    )
    main_x = parent.x + runtime["card_width"] + gap
    if sibling_count == 0:
        return main_x, parent.y

    x = parent.x if style == "direct" else main_x
    return x, parent.y + sibling_count * (runtime["card_height"] + gap)


def collect_subtree_ids(db: Session, root_id: str) -> list[str]:
    """递归收集节点自身及全部后代的 id（用于级联删除）。"""
    ids = [root_id]
    child_ids = db.scalars(
        select(ConversationNode.id).where(ConversationNode.parent_id == root_id)
    ).all()
    for child_id in child_ids:
        ids.extend(collect_subtree_ids(db, child_id))
    return ids


def edge_to_dto(edge: NodeEdge) -> dict:
    """连接 ORM 转 camelCase 字典。"""
    return EdgeOut.model_validate(edge).model_dump(by_alias=True)


def project_edges(db: Session, project_id: str) -> list[NodeEdge]:
    """取画布全部通用连接，按创建时间排序。"""
    return list(
        db.scalars(
            select(NodeEdge)
            .where(NodeEdge.project_id == project_id)
            .order_by(NodeEdge.created_at, NodeEdge.id)
        ).all()
    )


def would_create_cycle(
    db: Session, source_id: str, target_id: str
) -> bool:
    """从 target 沿出边搜索，如果能到 source，则 source->target 会形成环。"""
    if source_id == target_id:
        return True
    seen = {target_id}
    queue = [target_id]
    while queue:
        current = queue.pop()
        next_ids = db.scalars(
            select(NodeEdge.target_id).where(NodeEdge.source_id == current)
        ).all()
        for next_id in next_ids:
            if next_id == source_id:
                return True
            if next_id not in seen:
                seen.add(next_id)
                queue.append(next_id)
    return False


def sync_primary_parent(db: Session, target: ConversationNode) -> None:
    """把 chat 目标的 parent_id 同步为最早的 chat 入边 source。

    parent_id 只缓存「chat -> chat」的主父关系；涉及笔记的连接只存在于
    NodeEdge，避免笔记被当作子卡片影响建议箭头、根卡片判断与删除回退。
    """
    if target.node_type != "chat":
        target.parent_id = None
        return
    first_source = db.scalar(
        select(NodeEdge.source_id)
        .join(ConversationNode, ConversationNode.id == NodeEdge.source_id)
        .where(
            NodeEdge.target_id == target.id,
            ConversationNode.node_type == "chat",
        )
        .order_by(NodeEdge.created_at, NodeEdge.id)
        .limit(1)
    )
    target.parent_id = first_source


def create_edge(
    db: Session,
    project_id: str,
    source: ConversationNode,
    target: ConversationNode,
) -> NodeEdge:
    """创建一条通用连接；已存在时返回原记录。"""
    if source.id == target.id:
        raise HTTPException(status_code=400, detail="卡片不能连接自身")
    if source.project_id != project_id or target.project_id != project_id:
        raise HTTPException(status_code=400, detail="卡片不属于该画布")

    existing = db.scalar(
        select(NodeEdge).where(
            NodeEdge.project_id == project_id,
            or_(
                (NodeEdge.source_id == source.id)
                & (NodeEdge.target_id == target.id),
                (NodeEdge.source_id == target.id)
                & (NodeEdge.target_id == source.id),
            ),
        )
    )
    if existing is not None:
        # 同一对卡片只保留一条连接：无论从哪一端发起都视为同一条
        return existing

    if would_create_cycle(db, source.id, target.id):
        raise HTTPException(status_code=400, detail="该连接会形成环")

    edge = NodeEdge(
        project_id=project_id,
        source_id=source.id,
        target_id=target.id,
    )
    db.add(edge)
    db.flush()
    # 主父节点只缓存 chat -> chat 关系，且只在为空时补上；已有主父不覆盖
    if target.parent_id is None and source.node_type == "chat" and target.node_type == "chat":
        target.parent_id = source.id
    return edge
