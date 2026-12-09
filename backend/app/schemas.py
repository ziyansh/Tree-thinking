"""Pydantic 模型：请求体与响应 DTO。

Python 侧字段用下划线命名，输出 JSON 时统一转 camelCase。
"""

import json
import re
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, field_validator

# 连线颜色格式：#rrggbb（大小写均可，入库统一转小写）
EDGE_COLOR_PATTERN = re.compile(r"^#[0-9a-fA-F]{6}$")


def to_camel(name: str) -> str:
    """下划线命名转小驼峰，用于输出 JSON 字段名。"""
    head, *tail = name.split("_")
    return head + "".join(part.capitalize() for part in tail)


def _to_iso(value: datetime) -> str:
    """datetime 转 ISO 字符串；无时区信息时按 UTC 补齐，保证前后端解析一致。"""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat()


class CamelModel(BaseModel):
    """统一配置：camelCase 别名、允许按字段名填充、可直接从 ORM 对象校验。"""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
    )


class Suggestion(CamelModel):
    """一条候选方向。"""

    id: str
    text: str


class AttachmentDTO(CamelModel):
    """附件元数据 DTO：上传接口返回，字段输出为 camelCase。"""

    id: str
    name: str
    mime: str = ""
    size: int = 0
    # 附件类型：image / text / pdf / video / audio / other
    kind: str
    ext: str = ""
    url: str = ""
    # PDF 页数：非 PDF 或解析失败为 null
    page_count: int | None = None
    # 解析该附件的服务商：ark / deepseek；未解析为 null
    provider: Literal["ark", "deepseek"] | None = None
    # 服务商侧的 fileId（解析成功时返回）
    file_id: str | None = None
    # 是否已解析出 fileId
    parsed: bool = False
    # 桌面端链接附件的原始绝对路径；服务器模式为空
    local_path: str | None = None


class ProjectOut(CamelModel):
    """画布详情（含创建/更新时间）。"""

    id: str
    name: str
    viewport: dict[str, Any] | None = None
    created_at: str
    updated_at: str

    @field_validator("viewport", mode="before")
    @classmethod
    def _parse_viewport(cls, value: Any) -> Any:
        """数据库里是 JSON 字符串，转成对象输出；非法内容按空视口处理。"""
        if isinstance(value, str):
            try:
                return json.loads(value)
            except ValueError:
                return None
        return value

    @field_validator("created_at", "updated_at", mode="before")
    @classmethod
    def _parse_time(cls, value: Any) -> Any:
        """ORM 的 datetime 统一转 ISO 字符串。"""
        return _to_iso(value) if isinstance(value, datetime) else value


class ProjectListItem(CamelModel):
    """侧边栏列表项：名称、根问题摘要、节点数、更新时间。"""

    id: str
    name: str
    viewport: dict[str, Any] | None = None
    root_question: str
    node_count: int
    updated_at: str

    @field_validator("viewport", mode="before")
    @classmethod
    def _parse_viewport(cls, value: Any) -> Any:
        """同 ProjectOut，把 JSON 字符串转成对象。"""
        if isinstance(value, str):
            try:
                return json.loads(value)
            except ValueError:
                return None
        return value

    @field_validator("updated_at", mode="before")
    @classmethod
    def _parse_time(cls, value: Any) -> Any:
        """ORM 的 datetime 统一转 ISO 字符串。"""
        return _to_iso(value) if isinstance(value, datetime) else value


class NodeOut(CamelModel):
    """节点 DTO，字段顺序与 spec「接口一览」一致。"""

    id: str
    project_id: str
    parent_id: str | None = None
    question: str
    # 用户原始提问；旧数据为空时由 DTO 回落到 question
    prompt: str = ""

    @field_validator("prompt", mode="before")
    @classmethod
    def _null_prompt(cls, value: Any) -> Any:
        """旧库补列后历史行 prompt 为 NULL，先归一成空串再由 DTO 回落到标题。"""
        return value if isinstance(value, str) else ""
    # 标题是否被用户手动改过；未改过时重新提交会自动更新标题
    title_custom: bool = False

    @field_validator("title_custom", mode="before")
    @classmethod
    def _null_title_custom(cls, value: Any) -> Any:
        """旧库补列后历史行 title_custom 为 NULL，按 False 处理。"""
        return bool(value) if value is not None else False

    answer: str
    reasoning: str
    origin: str
    suggestion_id: str | None = None
    status: str
    error: str | None = None
    suggestions: list[Suggestion] = []
    # 联网搜索来源（camelCase 的 title/url/snippet/summary/siteName/date）
    sources: list[dict] = []
    # 本次回答是否使用过服务端联网工具（用过之后不能继续生成）
    web_tool_used: bool = False

    @field_validator("web_tool_used", mode="before")
    @classmethod
    def _null_web_tool_used(cls, value: Any) -> Any:
        """旧库补列后历史行 web_tool_used 为 NULL，按 False 处理。"""
        return bool(value) if value is not None else False
    # 节点附件元数据（上传接口返回的结构，pageCount / provider 按 camelCase 输出）
    attachments: list[AttachmentDTO] = []
    suggestions_consumed: bool = False
    # 是否固定（元问题根节点默认固定）
    pinned: bool = False
    # 是否折叠：折叠后卡片只显示标题
    collapsed: bool = False
    # 自动整理时是否把该分支排到父卡片所在分支的上方
    branch_above: bool = False
    # 文字附件卡片是否按 Markdown 渲染（支持 LaTeX 公式）
    note_markdown: bool = False
    # 附件卡片内容是否进入模型上下文
    note_in_context: bool = False

    @field_validator("collapsed", "branch_above", "note_markdown", "note_in_context", mode="before")
    @classmethod
    def _null_flag(cls, value: Any) -> Any:
        """旧库补列后历史行为 NULL，按 False 处理。"""
        return bool(value) if value is not None else False
    # 节点类型：chat（问答卡片）/ note（笔记卡片）
    node_type: str = "chat"
    # 笔记子类型：text / image / video / audio / file；chat 节点忽略
    note_kind: str = "text"

    @field_validator("note_kind", mode="before")
    @classmethod
    def _null_note_kind(cls, value: Any) -> Any:
        """旧库/旧对象没有 note_kind 时按 text 处理。"""
        return value if isinstance(value, str) and value else "text"
    # 笔记卡片的独立宽高；聊天卡片为空
    width: float | None = None
    height: float | None = None
    x: float
    y: float
    created_at: str
    updated_at: str

    @field_validator("suggestions", mode="before")
    @classmethod
    def _parse_suggestions(cls, value: Any) -> Any:
        """数据库里是 JSON 数组字符串，解析后输出数组；非法内容返回空数组。"""
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except ValueError:
                return []
            return parsed if isinstance(parsed, list) else []
        return value

    @field_validator("sources", "attachments", mode="before")
    @classmethod
    def _parse_json_list(cls, value: Any) -> Any:
        """数据库里是 JSON 数组字符串，解析后输出数组；非法内容返回空数组。"""
        # 旧库补列后历史行为 NULL，按空数组处理
        if value is None:
            return []
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except ValueError:
                return []
            return parsed if isinstance(parsed, list) else []
        return value

    @field_validator("created_at", "updated_at", mode="before")
    @classmethod
    def _parse_time(cls, value: Any) -> Any:
        """ORM 的 datetime 统一转 ISO 字符串。"""
        return _to_iso(value) if isinstance(value, datetime) else value


class ProjectCreate(CamelModel):
    """新建画布请求，名称可选。"""

    name: str | None = None


class ProjectPatch(CamelModel):
    """更新画布请求，仅重命名或保存视口。"""

    name: str | None = None
    viewport: dict[str, Any] | None = None


class NodeCreate(CamelModel):
    """创建子节点请求。"""

    parent_id: str
    question: str
    origin: Literal["user", "suggestion"] = "user"
    suggestion_id: str | None = None
    # 附件 id 列表（先上传取得 id，创建节点时绑定）
    attachments: list[str] = []


class NodePatch(CamelModel):
    """更新节点请求：坐标、固定状态、标题、正文、笔记尺寸与候选方向。

    标题写入 question，正文仅对笔记生效（写入 answer），
    宽高仅对笔记生效；候选方向整组覆盖（用于撤销「换一个方向」），
    非法字段在接口层忽略或夹取。
    """

    x: float | None = None
    y: float | None = None
    pinned: bool | None = None
    # 折叠卡片（只保留标题）与「整理分支到上方」开关
    collapsed: bool | None = None
    branch_above: bool | None = None
    # 文字附件卡片是否按 Markdown 渲染
    note_markdown: bool | None = None
    # 附件卡片内容是否进入模型上下文
    note_in_context: bool | None = None
    title: str | None = None
    # 用户原始提问（卡片顶部抽屉编辑后重新提交）
    prompt: str | None = None
    # 重新提交时整体覆盖附件 id 列表
    attachments: list[str] | None = None
    content: str | None = None
    # 附件卡片子类型：blank / text / image / video / audio / file
    note_kind: str | None = None
    width: float | None = None
    height: float | None = None
    suggestions: list[Suggestion] | None = None
    # 候选方向是否已消费（撤销新增卡片时回写）
    suggestions_consumed: bool | None = None


class NoteCreate(CamelModel):
    """新建附件卡片请求：画布坐标、子类型与可选附件。"""

    x: float
    y: float
    note_kind: str = "text"
    # 附件 id 列表；附件笔记最多 1 个
    attachments: list[str] = []
    # 文本笔记正文
    content: str = ""
    # 文本卡片标题（导入纯文本文件时默认使用文件名）
    title: str | None = None
    # 文本卡片是否按 Markdown 渲染（.md 文件导入时自动开启）
    note_markdown: bool = False


class AttachmentLinkCreate(CamelModel):
    """桌面端链接附件：登记本地文件路径，不复制文件本体。"""

    path: str
    name: str = ""
    mime: str = ""
    # true 时保持「粘贴即解析」；false 时提交提问后再解析
    parse: bool = True


class StartCardCreate(CamelModel):
    """新建起始对话卡片请求：画布坐标。"""

    x: float
    y: float


class EdgeOut(CamelModel):
    """通用卡片连接 DTO：source -> target。"""

    id: str
    project_id: str
    source_id: str
    target_id: str


class EdgeCreate(CamelModel):
    """新建一条通用连接：source -> target。"""

    source_id: str
    target_id: str


class EdgesSync(CamelModel):
    """全量覆盖连接（撤销用）。"""

    edges: list[EdgeCreate] = []


class NoteLinkOut(CamelModel):
    """笔记连接 DTO：回答卡片 → 笔记卡片。"""

    id: str
    project_id: str
    answer_node_id: str
    note_node_id: str


class NoteLinkCreate(CamelModel):
    """新建 / 导入单条笔记连接：answerNodeId 必须是回答卡片，noteNodeId 必须是笔记卡片。"""

    answer_node_id: str
    note_node_id: str


class NoteLinksSync(CamelModel):
    """全量覆盖笔记连接（撤销用）：提交的列表即最终状态。"""

    links: list[NoteLinkCreate] = []


class NodeRestoreItem(CamelModel):
    """批量恢复的单个节点：前端此前拿到的完整节点结构（camelCase）。

    projectId 由路径决定、createdAt/updatedAt 由服务端重建，
    这里不声明它们，多余字段会被忽略。
    """

    id: str
    parent_id: str | None = None
    question: str = ""
    # 原始提问：撤销删除时一并恢复
    prompt: str = ""
    # 标题是否被手动改过
    title_custom: bool = False
    answer: str = ""
    reasoning: str = ""
    origin: str = "user"
    suggestion_id: str | None = None
    status: str = "done"
    error: str | None = None
    suggestions: list[Suggestion] = []
    # 来源与附件元数据：撤销删除时一并恢复
    sources: list[dict] = []
    attachments: list[dict] = []
    suggestions_consumed: bool = False
    pinned: bool = False
    collapsed: bool = False
    branch_above: bool = False
    note_markdown: bool = False
    note_in_context: bool = False
    node_type: str = "chat"
    note_kind: str = "text"
    width: float | None = None
    height: float | None = None
    x: float = 0
    y: float = 0


class RestoreRequest(CamelModel):
    """批量恢复节点请求，用于前端撤销「删除」。"""

    nodes: list[NodeRestoreItem] = []
    # 随节点一起恢复的连接
    edges: list[EdgeCreate] = []


class NodeQuestion(CamelModel):
    """写入节点问题请求。"""

    question: str
    # 附件 id 列表；空数组表示该节点不附带附件
    attachments: list[str] = []


class SuggestionRequest(CamelModel):
    """重新生成候选方向请求，数量可选（后端会夹到 2–6）。"""

    count: int | None = None


class NodeStopRequest(CamelModel):
    """停止生成请求：前端把流式期间已累积的内容回传，避免中断时丢失。"""

    answer: str = ""
    reasoning: str = ""
    # 为 None 表示本次不更新来源
    sources: list[dict] | None = None


class SettingsPatch(CamelModel):
    """更新应用设置：字段均可选，只提交需要修改的项。

    apiKey 留空或不传表示保持原 Key，避免只改模型时误清空。
    """

    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    thinking_enabled: bool | None = None
    # 服务商：deepseek / openai；非法值在服务层回落默认，不在这里拦截
    provider: str | None = None
    # OpenAI 独立配置：Key 留空表示保持原值
    openai_api_key: str | None = None
    openai_base_url: str | None = None
    openai_model: str | None = None
    openai_organization: str | None = None
    openai_project: str | None = None
    openai_temperature_enabled: bool | None = None
    # 火山方舟独立配置：Key 留空表示保持原值
    ark_api_key: str | None = None
    ark_base_url: str | None = None
    ark_model: str | None = None
    # 以下数值在服务层夹取到合法范围，不返回 422
    openai_temperature: float | None = None
    openai_max_tokens: int | None = None
    openai_reasoning_effort: str | None = None
    openai_timeout_seconds: int | None = None
    suggestion_count: int | None = None
    card_width: int | None = None
    card_height: int | None = None
    # 卡片间距（px）：新建卡片与自动整理共用；服务层夹到 16–1200
    card_gap: int | None = None
    # 画布：分支连线方式
    connection_style: Literal["direct", "bus"] | None = None
    # 指针手势：双击间隔、拖动漂移延迟与漂移距离（服务层夹取范围）
    double_click_ms: int | None = None
    drag_drift_delay_ms: int | None = None
    drag_drift_distance: int | None = None
    # 指针设备：mouse（标准滚轮）/ trackpad（实验性双指手势，默认 mouse）
    pointer_mode: Literal["mouse", "trackpad"] | None = None
    # 外观：卡片正文字号（12–24，非法值返回 422）
    card_font_size: int | None = None
    # 保存：自动保存间隔（分钟，0=关闭）与撤销栈深度（最小 1）
    autosave_minutes: int | None = None
    undo_steps: int | None = None
    # 外观：主题色相（0–360，超出夹取）、连线粗细与颜色、主题模式、时间制式
    theme_hue: float | None = None
    edge_width: float | None = None
    edge_color: str | None = None
    # 笔记连接线：样式（curved / orthogonal）、粗细、颜色、拖放释放动作
    note_link_style: Literal["curved", "orthogonal"] | None = None
    note_link_width: float | None = None
    note_link_color: str | None = None
    note_link_release_action: Literal["none", "shift-note", "note"] | None = None
    theme_mode: Literal["system", "light", "dark"] | None = None
    time_format: Literal["24h", "12h"] | None = None
    # 联网搜索开关
    web_search_enabled: bool | None = None
    # 联网搜索模式：smart（模型自主搜索）/ forced（预检索注入）
    web_search_mode: Literal["smart", "forced"] | None = None
    # 来源抽屉高度比例（服务层夹到 0.15–0.7）
    sources_panel_ratio: float | None = None
    # 画布拖动惯性：开关与系数（服务层夹到 0.1–1.0）
    pan_inertia_enabled: bool | None = None
    pan_inertia_coefficient: float | None = None
    # 画布背景样式：none / dots
    canvas_style: Literal["none", "dots"] | None = None
    # 模型搜索上限：注入模型的资料条数，0 表示不设限（服务层夹到 0–50）
    search_limit: int | None = None
    # 粘贴/选择文件时是否立即调用外部 Files API 解析附件；默认关闭
    auto_parse_attachments: bool | None = None

    @field_validator("edge_color", "note_link_color")
    @classmethod
    def _check_edge_color(cls, value: str | None) -> str | None:
        """连线颜色只接受 #rrggbb，统一转小写；其它写法按非法处理。"""
        if value is None:
            return value
        text = value.strip().lower()
        if not EDGE_COLOR_PATTERN.match(text):
            raise ValueError("连线颜色需为 #rrggbb 形式")
        return text

    @field_validator("base_url", "openai_base_url", "ark_base_url")
    @classmethod
    def _check_base_url(cls, value: str | None) -> str | None:
        """接口地址必须是 http/https，空串表示恢复环境变量默认值。"""
        if value is None:
            return value
        text = value.strip()
        if text and not text.startswith(("http://", "https://")):
            raise ValueError("接口地址需以 http:// 或 https:// 开头")
        return text

    @field_validator("model", "openai_model", "ark_model")
    @classmethod
    def _check_model(cls, value: str | None) -> str | None:
        """去掉首尾空白；空串表示恢复环境变量默认值。"""
        return value.strip() if value is not None else value

    @field_validator("openai_organization", "openai_project")
    @classmethod
    def _check_optional_text(cls, value: str | None) -> str | None:
        """组织 / 项目 ID 去空白；空串表示不发送。"""
        return value.strip() if value is not None else value

    @field_validator("suggestion_count")
    @classmethod
    def _check_count(cls, value: int | None) -> int | None:
        """候选方向数量限定在 2–6，与前端输入框范围一致。"""
        if value is not None and not 2 <= value <= 6:
            raise ValueError("候选方向数量需在 2–6 之间")
        return value


class ImportProject(CamelModel):
    """导入文件里的画布信息。"""

    name: str = ""
    viewport: dict[str, Any] | None = None


class ImportNode(CamelModel):
    """导入文件里的单个节点：字段与导出时的 NodeOut 对齐。"""

    id: str | None = None
    parent_id: str | None = None
    question: str = ""
    prompt: str = ""
    title_custom: bool = False
    answer: str = ""
    reasoning: str = ""
    origin: str = "user"
    suggestion_id: str | None = None
    status: str = "done"
    error: str | None = None
    suggestions: list[Suggestion] = []
    sources: list[dict] = []
    attachments: list[dict] = []
    suggestions_consumed: bool = False
    pinned: bool = False
    collapsed: bool = False
    branch_above: bool = False
    note_markdown: bool = False
    note_in_context: bool = False
    node_type: str = "chat"
    note_kind: str = "text"
    width: float | None = None
    height: float | None = None
    x: float = 0
    y: float = 0


class ImportPayload(CamelModel):
    """导入请求体：与 GET /api/projects/{id}/export 的输出结构一致。

    app/version 给默认值，缺失时由接口返回 400 可读错误而不是 422。
    v1 使用 parentId + links；v2 使用 edges。
    """

    app: str = ""
    version: int = 0
    exported_at: str | None = None
    project: ImportProject = ImportProject()
    nodes: list[ImportNode] = []
    # v1 兼容字段
    links: list[NoteLinkCreate] = []
    # v2 通用连接
    edges: list[EdgeCreate] = []
