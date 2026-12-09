"""节点 API：保存坐标、删除子树、写入问题、流式回答、候选方向。"""

import json
import logging
from types import SimpleNamespace
from typing import AsyncIterator, Iterator

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.db import SessionLocal, get_db
from app.models import ConversationNode, NodeEdge, NoteLink, Project, User
from app.schemas import NodePatch, NodeQuestion, NodeStopRequest, SuggestionRequest
from app.services import attachments, llm, naming, suggestions
from app.services import search as search_service
from app.services import settings as runtime_settings
from app.services.auth import require_user
from app.services.citations import apply_citations
from app.services.context import build_messages_from_ancestors, get_ancestor_chain
from app.services.graph import (
    NOTE_MIN_HEIGHT,
    NOTE_MIN_WIDTH,
    create_edge,
    get_owned_node,
    next_child_position,
    node_to_dto,
    sync_primary_parent,
)
from app.services.suggestions import used_suggestion_ids
from app.services.urls import build_url_prompt, extract_urls

router = APIRouter(prefix="/api/nodes", tags=["nodes"])

# SSE 响应头：禁用缓存与反向代理缓冲，保证增量及时到达浏览器
SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}

# 继续生成时追加的指令：要求紧接着已有内容续写
CONTINUE_PROMPT = "请从中断处继续输出，不要重复已有内容，不要重新开头。"

# 未配置 Key 时的提示：带上当前服务商名，同时作为节点错误信息落库
PROVIDER_LABELS = {"deepseek": "DeepSeek", "ark": "火山方舟", "openai": "OpenAI"}

# 新画布的默认名：仍是该名字时才允许会话标题自动改名
DEFAULT_PROJECT_NAME = "新画布"

# 智能搜索：在 Chat Completions 顶层声明服务端联网工具（不能用 tool_choice 强制）
WEB_SEARCH_TOOL = [{"type": "deepseek_web_search"}]

# 用户消息含链接时只声明读取链接工具：与联网搜索同时声明会走深度思考搜索而不读链接
READ_URL_TOOL = [{"type": "deepseek_read_url"}]


def _no_key_message(provider: str) -> str:
    """生成「未配置 Key」提示，保留统一的关键字便于前端识别。"""
    label = PROVIDER_LABELS.get(provider, "当前服务商")
    return f"当前服务商 {label} 未配置 API Key，请点击左下角「设置」填写后重试"


def _sse(event: str, data: dict) -> str:
    """拼一条 SSE 消息：event 行 + JSON data 行 + 结尾空行。"""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _persist_answer(
    node_id: str,
    answer: str,
    reasoning: str,
    status: str,
    error: str | None,
    suggestion_list: list[dict] | None = None,
    sources: list[dict] | None = None,
    web_tool_used: bool | None = None,
) -> None:
    """用新的会话落库回答结果；suggestion_list 非空时一并写入候选方向。

    生成器里不能跨 await 复用请求级的同步会话，所以这里单独开一个会话。
    sources 非 None 时写入本次搜索来源（即使回答失败也保留）。
    web_tool_used 非 None 时写入「本次回答是否用过服务端联网工具」。
    """
    db = SessionLocal()
    try:
        node = db.get(ConversationNode, node_id)
        if node is None:
            return
        # 用户已「停止生成」（input）或「暂停」（paused）时，迟到的流式结果不再覆盖
        if node.status in ("input", "paused"):
            return
        node.answer = answer
        node.reasoning = reasoning
        node.status = status
        node.error = error
        if suggestion_list is not None:
            node.suggestions = json.dumps(suggestion_list, ensure_ascii=False)
        if sources is not None:
            node.sources = json.dumps(sources, ensure_ascii=False)
        if web_tool_used is not None:
            node.web_tool_used = web_tool_used
        db.commit()
    finally:
        db.close()


def _apply_project_title(project_id: str, title: str) -> bool:
    """把会话标题写入画布名，仅当画布未被手动改名且仍是默认名；返回是否写入。"""
    db = SessionLocal()
    try:
        project = db.get(Project, project_id)
        if (
            project is None
            or project.name_is_custom
            or project.name != DEFAULT_PROJECT_NAME
        ):
            return False
        project.name = title
        # 标题属于自动命名，保持「未手动改名」状态
        project.name_is_custom = False
        db.commit()
        return True
    finally:
        db.close()


def _sources_prompt(sources: list[dict]) -> str:
    """把搜索结果拼成系统提示词，要求模型用 [序号] 标注引用。"""
    lines = [
        "以下是与问题相关的联网搜索结果，请结合这些资料回答。"
        "若回答使用了其中某条资料，请在相应句子末尾用 [序号] 标注，序号对应下面的资料编号（例如 [3]）；"
        "不要在正文中粘贴链接或网址，前端会把序号渲染成可点击的引用角标。"
        "没有使用资料时不必标注。"
    ]
    for index, item in enumerate(sources, start=1):
        lines.append(
            f"{index}. 标题：{item.get('title') or '无'}\n"
            f"   站点：{item.get('siteName') or '无'}\n"
            f"   日期：{item.get('date') or '未知'}\n"
            f"   摘要：{item.get('summary') or item.get('snippet') or '无'}\n"
            f"   链接：{item.get('url') or '无'}"
        )
    return "\n".join(lines)


@router.patch("/{node_id}")
def patch_node(
    node_id: str,
    payload: NodePatch,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """保存节点坐标，并支持固定、标题、正文、笔记尺寸与候选方向修改。

    - pinned：任何节点可改
    - title：写入 question，并标记为用户自定义标题
    - prompt：写入原始提问；未手动改过标题时按同步规则自动更新标题
    - content：仅笔记节点写入 answer，聊天卡片忽略
    - width/height：仅笔记节点写入（最小 280×240），聊天卡片忽略
    - suggestions：整组覆盖候选方向（撤销「换一个方向」时回写）
    """
    node = get_owned_node(db, node_id, user)
    if payload.x is not None:
        node.x = payload.x
    if payload.y is not None:
        node.y = payload.y
    if payload.pinned is not None:
        node.pinned = payload.pinned
    if payload.collapsed is not None:
        node.collapsed = payload.collapsed
    if payload.branch_above is not None:
        node.branch_above = payload.branch_above
    # title 优先：同时提交 title 与 prompt 时以 title 为准
    if payload.title is not None:
        node.question = payload.title
        node.title_custom = True
    if payload.prompt is not None:
        node.prompt = payload.prompt.strip()
        # 未手动改过标题时，用新提问自动更新标题（同步规则，不调用模型）
        if not node.title_custom:
            node.question = naming.clean_title(node.prompt) or node.question
    if payload.attachments is not None:
        metas = attachments.resolve_ids(payload.attachments, user)
        node.attachments = json.dumps(metas, ensure_ascii=False)
        # 附件卡片从空白转为具体类型时，标题默认使用文件名
        if node.node_type == "note" and not node.question and metas:
            node.question = metas[0]["name"]
    if payload.suggestions_consumed is not None:
        node.suggestions_consumed = payload.suggestions_consumed
    if payload.suggestions is not None:
        items = [suggestion.model_dump() for suggestion in payload.suggestions]
        # 撤销「换一个方向」时整组回写；空 id/text 属于非法内容，直接拒绝
        if any(not str(item["id"]).strip() or not str(item["text"]).strip() for item in items):
            raise HTTPException(status_code=400, detail="候选方向内容不能为空")
        node.suggestions = json.dumps(items, ensure_ascii=False)
    # 笔记专属字段：聊天卡片不接收正文与独立尺寸
    if node.node_type == "note":
        if payload.content is not None:
            node.answer = payload.content
        if payload.note_markdown is not None:
            node.note_markdown = payload.note_markdown
        if payload.note_in_context is not None:
            node.note_in_context = payload.note_in_context
        if payload.note_kind is not None:
            allowed_kinds = {"blank", "text", "image", "video", "audio", "file"}
            if payload.note_kind not in allowed_kinds:
                raise HTTPException(status_code=400, detail="未知的附件卡片类型")
            previous_kind = node.note_kind
            node.note_kind = payload.note_kind
            # 空白卡片首次变成具体类型且仍是默认尺寸时，按类型默认尺寸调整
            if (
                previous_kind == "blank"
                and node.note_kind != "blank"
                and (node.width, node.height) == (320.0, 220.0)
            ):
                node.width, node.height = {
                    "text": (320.0, 220.0),
                    "image": (320.0, 260.0),
                    "video": (320.0, 260.0),
                    "audio": (320.0, 140.0),
                    "file": (320.0, 160.0),
                }[node.note_kind]
        # 文本与空白卡片不要求附件；其余类型必须已经有附件
        if node.note_kind not in ("text", "blank"):
            try:
                items = json.loads(node.attachments or "[]")
            except ValueError:
                items = []
            if not items:
                raise HTTPException(status_code=400, detail="附件卡片必须包含一个附件")
        if payload.width is not None:
            node.width = max(NOTE_MIN_WIDTH, payload.width)
        if payload.height is not None:
            node.height = max(NOTE_MIN_HEIGHT, payload.height)
    db.commit()
    db.refresh(node)
    return node_to_dto(node)


def _oldest_chat_root_id(db: Session, project_id: str) -> str | None:
    """画布中最早的 chat 起始卡片 id；用于画布自动命名，避免多根互相覆盖。"""
    return db.scalar(
        select(ConversationNode.id)
        .where(
            ConversationNode.project_id == project_id,
            ConversationNode.parent_id.is_(None),
            ConversationNode.node_type == "chat",
        )
        .order_by(ConversationNode.created_at, ConversationNode.id)
        .limit(1)
    )


@router.delete("/{node_id}")
def delete_node(
    node_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """删除节点与相关边；保留仍有其它父节点的后代，级联删除孤立后代。"""
    node = get_owned_node(db, node_id, user)
    project_id = node.project_id

    to_delete: set[str] = set()
    queue = [node.id]
    while queue:
        current_id = queue.pop()
        if current_id in to_delete:
            continue
        to_delete.add(current_id)
        outgoing = db.scalars(
            select(NodeEdge.target_id).where(NodeEdge.source_id == current_id)
        ).all()
        # 先删当前节点的全部关联边，再判断下游是否还有其它父节点
        db.execute(
            delete(NodeEdge).where(
                or_(
                    NodeEdge.source_id == current_id,
                    NodeEdge.target_id == current_id,
                )
            )
        )
        db.flush()
        for target_id in outgoing:
            if target_id in to_delete:
                continue
            remaining = db.scalar(
                select(func.count())
                .select_from(NodeEdge)
                .where(NodeEdge.target_id == target_id)
            ) or 0
            if remaining == 0:
                target = db.get(ConversationNode, target_id)
                # 笔记是用户内容，不因失去父边而自动删除
                if target is not None and target.node_type == "note":
                    continue
                queue.append(target_id)

    if to_delete:
        db.execute(
            delete(NoteLink).where(
                or_(
                    NoteLink.answer_node_id.in_(to_delete),
                    NoteLink.note_node_id.in_(to_delete),
                )
            )
        )
        db.execute(
            delete(ConversationNode).where(ConversationNode.id.in_(to_delete))
        )

    # 剩余节点可能原本以被删节点为主父，重新选一条最早入边
    remaining_nodes = db.scalars(
        select(ConversationNode).where(ConversationNode.project_id == project_id)
    ).all()
    for remaining in remaining_nodes:
        sync_primary_parent(db, remaining)

    db.commit()
    return {"ok": True, "deleted": len(to_delete), "deletedIds": list(to_delete)}


@router.post("/{node_id}/branch")
def create_branch(
    node_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """新增空分支卡片：仅已完成回答的卡片可以派生，坐标与普通子节点一致。"""
    parent = get_owned_node(db, node_id, user)
    if parent.status != "done":
        raise HTTPException(status_code=400, detail="当前卡片还没有完成回答，无法新增分支")

    x, y = next_child_position(db, parent, user)
    node = ConversationNode(
        project_id=parent.project_id,
        parent_id=parent.id,
        question="",
        prompt="",
        answer="",
        reasoning="",
        origin="user",
        status="input",
        suggestions="[]",
        x=x,
        y=y,
    )
    db.add(node)
    db.flush()
    create_edge(db, parent.project_id, parent, node)
    db.commit()
    db.refresh(node)
    return node_to_dto(node)


@router.post("/{node_id}/question")
def set_question(
    node_id: str,
    payload: NodeQuestion,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """写入节点问题（用于根卡片首次输入或错误重试），并置为待回答。"""
    node = get_owned_node(db, node_id, user)
    if node.status not in ("input", "error"):
        raise HTTPException(status_code=400, detail="该节点已有回答，不能重复写入问题")

    node.question = payload.question.strip()
    # 首次提交时原始提问与标题相同；之后标题可单独改名
    node.prompt = node.question
    # 附件按本次提交整体覆盖；空数组表示该节点不附附件
    metas = attachments.resolve_ids(payload.attachments, user)
    node.attachments = json.dumps(metas, ensure_ascii=False)
    node.status = "pending"
    db.commit()
    db.refresh(node)
    return node_to_dto(node)


@router.post("/{node_id}/stop")
def stop_generation(
    node_id: str,
    payload: NodeStopRequest | None = None,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """停止生成：已产生输出 → 暂停（保留内容，可继续生成）。

    前端流式期间内容只在前端累积，因此允许通过 body 回传 answer/reasoning/sources；
    没有输出时：根卡片回退到输入态并清空本次内容；
    非根卡片保持原样返回，由前端自行删除。
    """
    node = get_owned_node(db, node_id, user)

    merged_answer = payload.answer if payload else ""
    if not merged_answer:
        merged_answer = node.answer or ""
    merged_reasoning = payload.reasoning if payload else ""
    if not merged_reasoning:
        merged_reasoning = node.reasoning or ""

    if merged_answer.strip():
        node.answer = merged_answer
        node.reasoning = merged_reasoning
        if payload is not None and payload.sources is not None:
            node.sources = json.dumps(payload.sources, ensure_ascii=False)
        node.status = "paused"
        node.error = None
        db.commit()
        db.refresh(node)
        return node_to_dto(node)

    if node.parent_id is None and node.node_type == "chat":
        node.status = "input"
        node.answer = ""
        node.reasoning = ""
        node.error = None
        node.sources = "[]"
        node.suggestions = "[]"
        db.commit()
        db.refresh(node)
    return node_to_dto(node)


@router.post("/{node_id}/continue")
async def continue_answer(
    node_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
):
    """继续生成：在已有回答后流式追加，不重新联网搜索，也不重新生成候选方向。"""
    node = get_owned_node(db, node_id, user)
    # 智能搜索用过的回答无法续写（服务端会返回 400），这里提前拦截给可读提示
    if node.web_tool_used:
        raise HTTPException(
            status_code=400, detail="智能搜索产生的回答不支持继续生成，请重新输入问题"
        )
    existing_answer = node.answer or ""
    if not existing_answer.strip():
        raise HTTPException(status_code=400, detail="当前卡片还没有回答，无法继续生成")

    node.status = "streaming"
    node.error = None
    db.commit()
    db.refresh(node)

    runtime = runtime_settings.effective(db, user)
    # 上下文快照：全部 chat 祖先与勾选进入上下文的附件，按 DAG 拓扑序
    # 附件按节点与当前服务商注入（文本追加，其余转内容块）
    ancestors = get_ancestor_chain(db, node)
    await attachments.ensure_parsed_for_nodes(db, [*ancestors, node], runtime)
    messages = build_messages_from_ancestors(
        ancestors,
        node,
        attachments_for=lambda item: attachments.build_message_parts(
            item, runtime["provider"]
        ),
    )
    # 已生成的内容作为 assistant 消息回传，再要求从中断处续写
    messages.append({"role": "assistant", "content": existing_answer})
    messages.append({"role": "user", "content": CONTINUE_PROMPT})
    # 生成器内不能复用请求级会话，先把已有思考过程取出来
    existing_reasoning = node.reasoning or ""

    if not runtime["api_key"]:
        message = _no_key_message(runtime["provider"])
        _persist_answer(node_id, existing_answer, existing_reasoning, "error", message)

        def _no_key_stream() -> Iterator[str]:
            yield _sse("error", {"message": message})

        return StreamingResponse(
            _no_key_stream(), media_type="text/event-stream", headers=SSE_HEADERS
        )

    async def _stream() -> AsyncIterator[str]:
        """在已有回答基础上累积增量；结束时一次性落库。"""
        answer = existing_answer
        reasoning = existing_reasoning
        error: str | None = None
        try:
            async for kind, text in llm.stream_chat(messages, runtime):
                if kind == "reasoning":
                    reasoning += text
                    yield _sse("reasoning", {"text": text})
                elif kind == "delta":
                    answer += text
                    yield _sse("delta", {"text": text})
        except llm.LLMError as exc:
            error = str(exc) or "模型调用失败"
        except Exception as exc:  # 兜底：未预期异常也转成可读中文提示
            error = f"回答过程中发生错误：{exc}"
        finally:
            # 保留原有来源与候选方向，只覆盖回答与思考过程
            _persist_answer(
                node_id, answer, reasoning, "error" if error else "done", error
            )

        if error:
            yield _sse("error", {"message": error})
        else:
            yield _sse("done", {"status": "done"})

    return StreamingResponse(
        _stream(), media_type="text/event-stream", headers=SSE_HEADERS
    )


@router.post("/{node_id}/answer")
async def answer_node(
    node_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
):
    """流式回答：以 SSE 推送 sources / reasoning / delta / done / error，并把结果落库。"""
    node = get_owned_node(db, node_id, user)
    # 重新提交时以「原始提问」为准，标题只影响画布显示
    question = (node.prompt or node.question or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="该节点还没有问题，请先输入问题后再请求回答")

    # 当前生效的模型设置（页面「设置」优先，其次 .env）；保存后立即生效
    runtime = runtime_settings.effective(db, user)

    # 会话标题：仅根卡片首次回答、画布仍是默认名时开启（连带自动命名画布）
    # 会话标题是 DeepSeek 专有能力，其它服务商不发送
    project = db.get(Project, node.project_id)
    project_id = node.project_id
    enable_title = (
        runtime["provider"] == "deepseek"
        and node.id == _oldest_chat_root_id(db, project_id)
        and node.node_type == "chat"
        and not (node.answer or "").strip()
        and project is not None
        and not project.name_is_custom
        and project.name == DEFAULT_PROJECT_NAME
    )

    # 开始前置为流式状态并清空旧内容，便于前端「重新生成」时复用同一节点
    node.status = "streaming"
    node.answer = ""
    node.reasoning = ""
    node.error = None
    # 重新生成时同样清空上一次的来源与联网工具标记
    node.sources = "[]"
    node.web_tool_used = False
    db.commit()
    db.refresh(node)

    # 上下文快照：全部 chat 祖先与勾选进入上下文的附件，按 DAG 拓扑序；
    # 之后生成器内不再使用请求级会话，附件在构建 messages 时按服务商注入
    ancestors = get_ancestor_chain(db, node)
    await attachments.ensure_parsed_for_nodes(db, [*ancestors, node], runtime)
    messages = build_messages_from_ancestors(
        ancestors,
        node,
        attachments_for=lambda item: attachments.build_message_parts(
            item, runtime["provider"]
        ),
    )
    # 最后一条用户消息中的链接：智能搜索时按编号交给模型阅读
    urls = extract_urls(question)

    if not runtime["api_key"]:
        # 未配置 Key 也返回 200 + SSE，先告知前端具体原因，并把错误态落库
        message = _no_key_message(runtime["provider"])
        _persist_answer(node_id, "", "", "error", message, sources=[])

        def _no_key_stream() -> Iterator[str]:
            yield _sse("error", {"message": message})

        return StreamingResponse(
            _no_key_stream(), media_type="text/event-stream", headers=SSE_HEADERS
        )

    async def _stream() -> AsyncIterator[str]:
        """只累积文本的异步生成器；结束时用新会话一次性落库。"""
        sources: list[dict] = []
        annotations: list = []
        answer = ""
        reasoning = ""
        error: str | None = None
        suggestion_items: list[dict] = []
        tool_used = False
        # 联网搜索：DeepSeek 支持 smart/forced；火山方舟统一走 Responses 智能搜索
        web_on = bool(runtime.get("web_search_enabled")) and bool(runtime["api_key"])
        search_enabled = web_on and runtime["provider"] == "deepseek"
        smart_search = search_enabled and runtime.get("web_search_mode") == "smart"
        # ark 下 forced 无预检索能力，与 smart 相同，由 llm 内部声明 web_search 工具
        ark_search = web_on and runtime["provider"] == "ark"
        try:
            if search_enabled and not smart_search:
                try:
                    sources = await search_service.search_web(question, runtime)
                except Exception:
                    logging.warning("联网搜索失败，跳过来源注入", exc_info=True)
                    sources = []

                if sources:
                    # 来源注入到最后一条 user 消息之前，保证模型看到资料再作答
                    messages.insert(len(messages) - 1, {"role": "system", "content": _sources_prompt(sources)})
                    yield _sse("sources", {"sources": sources})

            # 会话标题与智能搜索的额外参数可在同一次请求中共存
            extra: dict = {}
            if enable_title:
                extra["enable_title"] = True
            if smart_search:
                if urls:
                    # 用户消息含链接：只声明读取链接，确保模型阅读链接而不是另行搜索
                    messages.insert(
                        len(messages) - 1,
                        {"role": "system", "content": build_url_prompt(urls)},
                    )
                    extra["tools"] = READ_URL_TOOL
                else:
                    extra["tools"] = WEB_SEARCH_TOOL
            if ark_search:
                # 火山方舟联网：不声明 DeepSeek 工具，由 llm 内部走 Responses API
                extra["web_search"] = True

            async for kind, payload in llm.stream_chat(messages, runtime, **extra):
                if kind == "reasoning":
                    reasoning += str(payload)
                    yield _sse("reasoning", {"text": payload})
                elif kind == "delta":
                    answer += str(payload)
                    yield _sse("delta", {"text": payload})
                elif kind == "title":
                    title = str(payload).strip()
                    # 标题可能缺失；仅在成功写入画布名后推送，避免前端显示未保存的名字
                    if title and _apply_project_title(project_id, title):
                        yield _sse("title", {"title": title, "projectId": project_id})
                elif kind == "sources":
                    # 智能搜索：来源边生成边推送，发送当前累积全量
                    if search_service.merge_sources(sources, payload):
                        yield _sse("sources", {"sources": sources})
                elif kind == "annotations":
                    # 智能搜索：引用位置在最后一个 chunk 一次性给出
                    if isinstance(payload, list):
                        annotations.extend(payload)
                elif kind == "tool_use":
                    tool_used = True
            # 回答结束后生成候选方向；任何未预期异常都只记日志，不影响 done
            try:
                snapshot = SimpleNamespace(question=question, answer=answer)
                suggestion_items = await suggestions.generate_suggestions(
                    snapshot,
                    runtime["suggestion_count"],
                    runtime=runtime,
                )
            except Exception:
                logging.warning("生成候选方向时发生未预期异常，跳过 suggestions 事件", exc_info=True)
                suggestion_items = []
        except llm.LLMError as exc:
            error = str(exc) or "模型调用失败"
        except Exception as exc:  # 兜底：未预期异常也转成可读中文提示
            error = f"回答过程中发生错误：{exc}"
        finally:
            # 智能搜索：把 annotations 的引用位置转成正文 [n]，保证重开画布仍有角标
            final_answer = answer
            final_sources = sources
            if smart_search and annotations:
                final_answer, final_sources = apply_citations(
                    answer, annotations, sources
                )
            # 成功、失败或中断都落库已有内容；中断时保留已收到的部分回答
            _persist_answer(
                node_id,
                final_answer,
                reasoning,
                "error" if error else "done",
                error,
                # 失败时保留旧建议，成功时用本次生成的建议覆盖
                None if error else suggestion_items,
                # 失败也保留本次已拿到的来源
                final_sources,
                # 智能搜索用过工具后禁止继续生成
                web_tool_used=tool_used,
            )

        if error:
            yield _sse("error", {"message": error})
        else:
            if suggestion_items:
                yield _sse("suggestions", {"suggestions": suggestion_items})
            # 带引用时用最终正文覆盖流式文本，前端立即显示角标
            if annotations:
                yield _sse("done", {"status": "done", "answer": final_answer})
            else:
                yield _sse("done", {"status": "done"})

    return StreamingResponse(
        _stream(), media_type="text/event-stream", headers=SSE_HEADERS
    )


@router.post("/{node_id}/suggestions")
async def regenerate_suggestions(
    node_id: str,
    payload: SuggestionRequest | None = None,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> list[dict]:
    """重新生成候选方向：保留已产生子卡片的建议（顺序在前），替换其余建议。"""
    node = get_owned_node(db, node_id, user)
    if node.status != "done":
        raise HTTPException(status_code=400, detail="该节点尚未完成回答，无法生成候选方向")

    # 已使用的建议 id：由子节点的 suggestion_id 反推
    used_ids = used_suggestion_ids(db, node)
    try:
        existing = json.loads(node.suggestions or "[]")
    except ValueError:
        existing = []
    if not isinstance(existing, list):
        existing = []

    kept = [
        item
        for item in existing
        if isinstance(item, dict) and item.get("id") in used_ids
    ]
    kept_texts = [str(item.get("text") or "") for item in kept]

    # 生成数量：显式传入优先，否则用设置里的默认值
    runtime = runtime_settings.effective(db, user)
    count = payload.count if payload and payload.count else runtime["suggestion_count"]
    fresh = await suggestions.generate_suggestions(
        node,
        count,
        used_texts=kept_texts,
        runtime=runtime,
    )
    result = kept + fresh

    node.suggestions = json.dumps(result, ensure_ascii=False)
    # 换一批方向即开启新一轮，解除「已选」隐藏状态
    node.suggestions_consumed = False
    db.commit()
    # 与前端既有契约一致：直接返回建议数组，已用项在前
    return result
