"""分支上下文：把「根 → 当前节点」的唯一路径拼成 DeepSeek messages。

DeepSeek 的 /chat/completions 是无状态的，每次请求都要传完整历史；
这里只沿 parent_id 上溯，兄弟分支的问答不会进入上下文。
"""

from typing import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ConversationNode, NodeEdge

# 上溯层数上限，防止数据异常（断链或成环）导致死循环
MAX_DEPTH = 200

# 系统提示词：约束回答风格，避免模型臆造事实
SYSTEM_PROMPT = (
    "你是一个严谨的思考助手。请用 Markdown 简洁地回答用户的问题；"
    "只依据已知事实与上下文作答，不臆造事实，不确定时请明确说明。"
)


def _user_content(
    node: ConversationNode,
    attachments_for: Callable[[ConversationNode], tuple[str, list[dict], list[dict]]] | None,
) -> str | list[dict]:
    """拼一条 user 消息的 content：有文档/图片则改用内容块数组。

    内容块顺序固定为文档 → 图片 → 文本，文本里包含问题与文本附件正文。
    """
    # 优先使用原始提问；旧数据或轻量测试节点没有 prompt 时退回标题
    question = getattr(node, "prompt", "") or node.question
    if attachments_for is None:
        return question
    extra_text, images, documents = attachments_for(node)
    content = question + (extra_text or "")
    if documents or images:
        return [*documents, *images, {"type": "text", "text": content}]
    return content


def build_messages(
    path: list[ConversationNode],
    attachments_for: Callable[[ConversationNode], tuple[str, list[dict], list[dict]]] | None = None,
) -> list[dict]:
    """把祖先路径拼成 messages 列表（纯函数，不查库，便于单测）。

    path 顺序为「根 → 当前节点」，最后一项是待回答节点。
    祖先只回传问题与最终回答，绝不包含 reasoning（思考过程不进上下文）。
    attachments_for 为空时保持旧的纯文本行为；传入时按节点注入附件文本与图片。
    """
    if not path:
        return []

    messages: list[dict] = [{"role": "system", "content": SYSTEM_PROMPT}]
    for ancestor in path[:-1]:
        messages.append(
            {"role": "user", "content": _user_content(ancestor, attachments_for)}
        )
        messages.append({"role": "assistant", "content": ancestor.answer})
    messages.append(
        {"role": "user", "content": _user_content(path[-1], attachments_for)}
    )
    return messages


def get_path(db: Session, node: ConversationNode) -> list[ConversationNode]:
    """从当前节点沿 parent_id 上溯到根，返回「根 → 当前」顺序的路径。"""
    path: list[ConversationNode] = [node]
    current = node
    # 最多上溯 MAX_DEPTH 层，断链（父节点已不存在）时提前结束
    for _ in range(MAX_DEPTH - 1):
        if current.parent_id is None:
            break
        parent = db.get(ConversationNode, current.parent_id)
        if parent is None:
            break
        path.append(parent)
        current = parent
    path.reverse()
    return path


def get_ancestor_chain(db: Session, node: ConversationNode) -> list[ConversationNode]:
    """返回当前节点的全部上下文祖先，按稳定拓扑序。

    - 沿 NodeEdge 反向遍历，收集全部祖先（含笔记）；
    - 笔记默认只参与拓扑排序；勾选「卡片进入上下文」的笔记保留在结果中；
    - 多父节点时按 created_at + id 稳定排序；
    - 环或脏数据最多处理 MAX_DEPTH 层，不阻塞回答。
    """
    # 1) 收集祖先节点与祖先子图
    ancestor_ids: set[str] = set()
    stack = [node.id]
    seen = {node.id}
    sub_edges: list[tuple[str, str]] = []
    while stack and len(seen) <= MAX_DEPTH:
        target_id = stack.pop()
        incoming = db.scalars(
            select(NodeEdge).where(NodeEdge.target_id == target_id)
        ).all()
        for edge in incoming:
            if edge.source_id not in seen:
                seen.add(edge.source_id)
                ancestor_ids.add(edge.source_id)
                stack.append(edge.source_id)
            if edge.source_id in ancestor_ids:
                sub_edges.append((edge.source_id, target_id))

    # 2) Kahn 拓扑排序（只在祖先集合内部）
    indegree = {node_id: 0 for node_id in ancestor_ids}
    adjacency: dict[str, list[str]] = {node_id: [] for node_id in ancestor_ids}
    for source_id, target_id in sub_edges:
        if source_id not in ancestor_ids or target_id not in ancestor_ids:
            continue
        adjacency[source_id].append(target_id)
        indegree[target_id] = indegree.get(target_id, 0) + 1

    nodes = {
        item.id: item
        for item in db.scalars(
            select(ConversationNode).where(ConversationNode.id.in_(ancestor_ids))
        ).all()
    } if ancestor_ids else {}

    def sort_key(node_id: str) -> tuple[str, str]:
        item = nodes.get(node_id)
        created = item.created_at.isoformat() if item and item.created_at else ""
        return (created, node_id)

    queue = sorted(
        [node_id for node_id, degree in indegree.items() if degree == 0],
        key=sort_key,
    )
    ordered: list[str] = []
    while queue:
        current_id = queue.pop(0)
        ordered.append(current_id)
        for next_id in adjacency.get(current_id, []):
            indegree[next_id] -= 1
            if indegree[next_id] == 0:
                queue.append(next_id)
        queue.sort(key=sort_key)

    # 理论上不应出现环；兜底按创建时间排序，保证回答不被阻塞
    if len(ordered) != len(ancestor_ids):
        ordered = sorted(ancestor_ids, key=sort_key)

    return [
        nodes[node_id]
        for node_id in ordered
        if node_id in nodes
        and (
            nodes[node_id].node_type == "chat"
            # 勾选进入上下文的附件卡片作为独立 user 消息插入
            or (
                nodes[node_id].node_type == "note"
                and bool(getattr(nodes[node_id], "note_in_context", False))
            )
        )
    ]


def _note_context_content(
    note: ConversationNode,
    attachments_for: Callable[[ConversationNode], tuple[str, list[dict], list[dict]]] | None,
) -> str | list[dict] | None:
    """拼一条附件卡片进入上下文时的 user 内容；空卡片返回 None。

    文字卡片使用正文；媒体 / 文件卡片沿用节点附件的注入规则，
    服务商能力判定与提问附件一致（不支持的附件由 build_message_parts 跳过）。
    """
    kind = getattr(note, "note_kind", "text") or "text"
    title = (note.question or "").strip() or "附件卡片"
    extra_text = ""
    images: list[dict] = []
    documents: list[dict] = []
    if attachments_for is not None:
        extra_text, images, documents = attachments_for(note)
    # 只有文字卡片把正文当作内容；媒体卡片的正文为空
    body = (note.answer or "").strip() if kind == "text" else ""
    if not body and not extra_text and not images and not documents:
        return None

    text = f"【附件卡片：{title}】"
    if body:
        text = f"{text}\n{body}"
    text += extra_text
    if documents or images:
        return [*documents, *images, {"type": "text", "text": text}]
    return text


def build_messages_from_ancestors(
    ancestors: list[ConversationNode],
    current: ConversationNode,
    attachments_for: Callable[[ConversationNode], tuple[str, list[dict], list[dict]]] | None = None,
) -> list[dict]:
    """把全部上下文祖先按顺序拼成 messages，最后追加当前问题。

    对话祖先保留 user + assistant 问答对；进入上下文的附件卡片只插入一条 user 消息。
    """
    messages: list[dict] = [{"role": "system", "content": SYSTEM_PROMPT}]
    for ancestor in ancestors:
        if ancestor.node_type == "note":
            content = _note_context_content(ancestor, attachments_for)
            if content is not None:
                messages.append({"role": "user", "content": content})
            continue
        messages.append(
            {"role": "user", "content": _user_content(ancestor, attachments_for)}
        )
        messages.append({"role": "assistant", "content": ancestor.answer})
    messages.append(
        {"role": "user", "content": _user_content(current, attachments_for)}
    )
    return messages
