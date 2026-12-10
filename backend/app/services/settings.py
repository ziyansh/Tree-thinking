"""运行时可修改的模型设置。

优先级：数据库中的 app_settings（页面「设置」里保存）> backend/.env 环境变量。
保存后下一次请求立即生效，无需重启服务。
"""

from sqlalchemy.orm import Session

from app import config
from app.models import AppSetting, User, UserSetting
from app.schemas import EDGE_COLOR_PATTERN
from app.services import auth

# 单行设置的固定主键
SETTINGS_ID = 1
# 候选方向数量的合法范围
MIN_SUGGESTION_COUNT = 2
MAX_SUGGESTION_COUNT = 6
# 全局卡片尺寸：默认值，仅限制最小值（不设上限）
DEFAULT_CARD_WIDTH = 400
DEFAULT_CARD_HEIGHT = 560
MIN_CARD_WIDTH = 280
MIN_CARD_HEIGHT = 240
# 卡片间距（px）：新建卡片与自动整理共用，默认 80，允许较大自由度
DEFAULT_CARD_GAP = 80
MIN_CARD_GAP = 16
MAX_CARD_GAP = 1200

# 画布 / 移动 / 保存 / 外观类设置的默认值与取值范围
DEFAULT_CONNECTION_STYLE = "direct"
CONNECTION_STYLES = ("direct", "bus")
# 指针手势：双击间隔、拖动漂移延迟与漂移距离
DEFAULT_DOUBLE_CLICK_MS = 300
MIN_DOUBLE_CLICK_MS = 100
MAX_DOUBLE_CLICK_MS = 1000
DEFAULT_DRAG_DRIFT_DELAY_MS = 0
MIN_DRAG_DRIFT_DELAY_MS = 0
MAX_DRAG_DRIFT_DELAY_MS = 500
DEFAULT_DRAG_DRIFT_DISTANCE = 10
MIN_DRAG_DRIFT_DISTANCE = 0
MAX_DRAG_DRIFT_DISTANCE = 50
# 指针设备：鼠标（标准滚轮）/ 触摸板（实验性双指手势）
DEFAULT_POINTER_MODE = "mouse"
POINTER_MODES = ("mouse", "trackpad")
# 卡片正文字号（px）：默认 14，范围 12–24
DEFAULT_CARD_FONT_SIZE = 14
MIN_CARD_FONT_SIZE = 12
MAX_CARD_FONT_SIZE = 24
DEFAULT_AUTOSAVE_MINUTES = 5
MIN_AUTOSAVE_MINUTES = 0
DEFAULT_UNDO_STEPS = 10
MIN_UNDO_STEPS = 1
DEFAULT_THEME_HUE = 173
MIN_THEME_HUE = 0
MAX_THEME_HUE = 360
DEFAULT_EDGE_WIDTH = 2.0
MIN_EDGE_WIDTH = 0.5
MAX_EDGE_WIDTH = 12
DEFAULT_EDGE_COLOR = "#454549"
# 笔记连接线：样式默认直角线，粗细沿用普通连线范围，颜色默认同连线色
DEFAULT_NOTE_LINK_STYLE = "orthogonal"
NOTE_LINK_STYLES = ("curved", "orthogonal")
DEFAULT_NOTE_LINK_WIDTH = 1.5
DEFAULT_NOTE_LINK_COLOR = "#454549"
DEFAULT_NOTE_LINK_RELEASE_ACTION = "none"
NOTE_LINK_RELEASE_ACTIONS = ("none", "shift-note", "note")
DEFAULT_THEME_MODE = "system"
THEME_MODES = ("system", "light", "dark")
DEFAULT_TIME_FORMAT = "24h"
TIME_FORMATS = ("24h", "12h")
# 来源抽屉高度占卡片高度的比例：默认 0.25，范围 0.15–0.7
DEFAULT_SOURCES_PANEL_RATIO = 0.25
MIN_SOURCES_PANEL_RATIO = 0.15
MAX_SOURCES_PANEL_RATIO = 0.7
# 画布拖动惯性：默认关闭，系数默认 0.5，范围 0.1–1.0
DEFAULT_PAN_INERTIA_ENABLED = False
DEFAULT_PAN_INERTIA_COEFFICIENT = 0.5
MIN_PAN_INERTIA_COEFFICIENT = 0.1
MAX_PAN_INERTIA_COEFFICIENT = 1.0
# 画布背景样式：none（无）/ dots（点状）
DEFAULT_CANVAS_STYLE = "none"
CANVAS_STYLES = ("none", "dots")
# 模型搜索上限：注入模型的资料条数，默认 50，范围 1–50
DEFAULT_SEARCH_LIMIT = 50
MIN_SEARCH_LIMIT = 1
MAX_SEARCH_LIMIT = 50
# 粘贴/选择文件时是否立即调用外部 Files API 解析附件；默认关闭
DEFAULT_AUTO_PARSE_ATTACHMENTS = False
# 联网搜索模式：smart（模型自主搜索）/ forced（预检索注入）
DEFAULT_WEB_SEARCH_MODE = "smart"
WEB_SEARCH_MODES = ("smart", "forced")

# 服务商：DeepSeek（默认）/ 火山方舟 / OpenAI
DEFAULT_PROVIDER = "deepseek"
PROVIDERS = ("deepseek", "ark", "openai")
# 服务商默认地址与模型：服务器模式的新用户一律从这些硬编码默认值开始
DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com"
DEFAULT_DEEPSEEK_MODEL = "deepseek-flash"
DEFAULT_ARK_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3"
DEFAULT_ARK_MODEL = "doubao-seed-2-1-pro-260915"
DEFAULT_THINKING_ENABLED = True
DEFAULT_WEB_SEARCH_ENABLED = False
DEFAULT_SUGGESTION_COUNT = 3
# OpenAI 默认地址、模型与可选参数
DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
DEFAULT_OPENAI_TEMPERATURE = 1.0
MIN_OPENAI_TEMPERATURE = 0.0
MAX_OPENAI_TEMPERATURE = 2.0
DEFAULT_OPENAI_MAX_TOKENS = 0
DEFAULT_OPENAI_REASONING_EFFORT = "default"
OPENAI_REASONING_EFFORTS = ("default", "low", "medium", "high")
DEFAULT_OPENAI_TIMEOUT_SECONDS = 60
MIN_OPENAI_TIMEOUT_SECONDS = 10
MAX_OPENAI_TIMEOUT_SECONDS = 300


def _effective_size(db_value: int | None, default: int, minimum: int) -> int:
    """尺寸取值：数据库值优先，否则用默认值；非法值回落默认，再夹到最小值。"""
    try:
        value = int(db_value) if db_value is not None else default
    except (TypeError, ValueError):
        value = default
    return max(minimum, value)


def _effective_int(
    db_value: int | None, default: int, minimum: int, maximum: int | None = None
) -> int:
    """整数设置：数据库值优先，非法回落默认，再夹到 [minimum, maximum]。"""
    try:
        value = int(db_value) if db_value is not None else int(default)
    except (TypeError, ValueError):
        value = int(default)
    value = max(minimum, value)
    return value if maximum is None else min(maximum, value)


def _effective_float(
    db_value: float | None, default: float, minimum: float, maximum: float
) -> float:
    """浮点设置：数据库值优先，非法回落默认，再夹到 [minimum, maximum]。"""
    try:
        value = float(db_value) if db_value is not None else float(default)
    except (TypeError, ValueError):
        value = float(default)
    return max(minimum, min(maximum, value))


def _effective_choice(db_value: str | None, allowed: tuple[str, ...], default: str) -> str:
    """枚举设置：只接受白名单内的取值，其它一律回落到默认值。"""
    return db_value if db_value in allowed else default


def _effective_color(db_value: str | None, default: str) -> str:
    """连线颜色：必须是 #rrggbb，非法值回落到默认色。"""
    text = (db_value or "").strip().lower()
    return text if EDGE_COLOR_PATTERN.match(text) else default


def _effective_text(db_value: str | None, fallback: str) -> str:
    """数据库里有非空值就用数据库的，否则回落到环境变量默认值。"""
    if db_value and db_value.strip():
        return db_value.strip()
    return (fallback or "").strip()


def _mask(api_key: str) -> str:
    """给前端展示的脱敏 Key：保留前缀与末 4 位，中间打码。"""
    if not api_key:
        return ""
    if len(api_key) <= 8:
        return "••••"
    return f"{api_key[:3]}••••{api_key[-4:]}"


def _settings_row(
    db: Session, user: User | None
) -> AppSetting | UserSetting | None:
    """取当前生效的设置行：local 用 app_settings，server 用该用户的 user_settings。"""
    if auth.is_server_mode():
        # 服务器模式没有「全局设置」：未登录或后台任务不读取任何人的配置
        return db.get(UserSetting, user.id) if user is not None else None
    return db.get(AppSetting, SETTINGS_ID)


def _writable_row(db: Session, user: User | None) -> AppSetting | UserSetting:
    """取可写的设置行，不存在时新建一行。"""
    row = _settings_row(db, user)
    if row is not None:
        return row
    if auth.is_server_mode() and user is not None:
        row = UserSetting(user_id=user.id)
    else:
        row = AppSetting(id=SETTINGS_ID)
    db.add(row)
    return row


def _row_secret(row: AppSetting | UserSetting | None, name: str) -> str:
    """读取并解密数据库里的 Key；无 enc: 前缀的旧明文直接返回。"""
    return auth.decrypt_secret(getattr(row, name) if row is not None else None)


def effective(db: Session, user: User | None = None) -> dict:
    """取得当前生效的设置，供模型调用链路使用（包含明文 Key，禁止返回前端）。"""
    row = _settings_row(db, user)
    # 服务器模式只使用该用户自己保存的值 + 硬编码默认值，绝不继承服务端 .env 密钥
    server = auth.is_server_mode()

    provider = _effective_choice(
        row.provider if row else None, PROVIDERS, DEFAULT_PROVIDER
    )

    # DeepSeek：本地模式数据库优先、其次 .env；服务器模式不读取 .env
    deepseek_api_key = (
        _row_secret(row, "api_key")
        if server
        else (_row_secret(row, "api_key") or config.DEEPSEEK_API_KEY or "")
    ).strip()
    deepseek_base_url = _effective_text(
        row.base_url if row else None,
        DEFAULT_DEEPSEEK_BASE_URL if server else config.DEEPSEEK_BASE_URL,
    )
    deepseek_model = _effective_text(
        row.model if row else None,
        DEFAULT_DEEPSEEK_MODEL if server else config.DEEPSEEK_MODEL,
    )

    if row and row.thinking_enabled is not None:
        thinking_enabled = bool(row.thinking_enabled)
    else:
        thinking_enabled = (
            DEFAULT_THINKING_ENABLED if server else bool(config.THINKING_ENABLED)
        )

    # 联网搜索：数据库开关优先；本地模式回落到环境变量，服务器模式默认关闭
    if row and row.web_search_enabled is not None:
        web_search_enabled = bool(row.web_search_enabled)
    else:
        web_search_enabled = (
            DEFAULT_WEB_SEARCH_ENABLED if server else bool(config.WEB_SEARCH_ENABLED)
        )

    # OpenAI：服务器模式只使用用户自己的 Key，地址与模型从硬编码默认值开始
    openai_api_key = (
        _row_secret(row, "openai_api_key")
        if server
        else (_row_secret(row, "openai_api_key") or config.OPENAI_API_KEY or "")
    ).strip()
    openai_base_url = _effective_text(
        row.openai_base_url if row else None,
        DEFAULT_OPENAI_BASE_URL
        if server
        else (config.OPENAI_BASE_URL or DEFAULT_OPENAI_BASE_URL),
    )
    openai_model = _effective_text(
        row.openai_model if row else None,
        DEFAULT_OPENAI_MODEL
        if server
        else (config.OPENAI_MODEL or DEFAULT_OPENAI_MODEL),
    )
    openai_organization = (
        (row.openai_organization or "").strip() if row else ""
    )
    openai_project = (row.openai_project or "").strip() if row else ""
    if row and row.openai_temperature_enabled is not None:
        temperature_enabled = bool(row.openai_temperature_enabled)
    else:
        temperature_enabled = False

    # 火山方舟：服务器模式同样只使用用户自己的 Key
    ark_api_key = (
        _row_secret(row, "ark_api_key")
        if server
        else (_row_secret(row, "ark_api_key") or config.ARK_API_KEY or "")
    ).strip()
    ark_base_url = _effective_text(
        row.ark_base_url if row else None,
        DEFAULT_ARK_BASE_URL if server else config.ARK_BASE_URL,
    )
    ark_model = _effective_text(
        row.ark_model if row else None,
        DEFAULT_ARK_MODEL if server else config.ARK_MODEL,
    )

    # 当前生效的一套 Key / 地址 / 模型：由服务商决定
    if provider == "openai":
        api_key, base_url, model = openai_api_key, openai_base_url, openai_model
    elif provider == "ark":
        api_key, base_url, model = ark_api_key, ark_base_url, ark_model
    else:
        api_key, base_url, model = deepseek_api_key, deepseek_base_url, deepseek_model

    if row and row.suggestion_count is not None:
        count = int(row.suggestion_count)
    else:
        count = DEFAULT_SUGGESTION_COUNT if server else int(config.SUGGESTION_COUNT)
    count = max(MIN_SUGGESTION_COUNT, min(MAX_SUGGESTION_COUNT, count))

    # 旧配置的 0 表示「不设限」，新版本统一按默认 50 处理
    search_limit_db = row.search_limit if row else None
    if search_limit_db == 0:
        search_limit_db = DEFAULT_SEARCH_LIMIT

    return {
        "provider": provider,
        "api_key": api_key,
        "base_url": base_url,
        "model": model,
        "deepseek_api_key": deepseek_api_key,
        "deepseek_base_url": deepseek_base_url,
        "deepseek_model": deepseek_model,
        "thinking_enabled": thinking_enabled,
        "openai_api_key": openai_api_key,
        "openai_base_url": openai_base_url,
        "openai_model": openai_model,
        "openai_organization": openai_organization,
        "openai_project": openai_project,
        "ark_api_key": ark_api_key,
        "ark_base_url": ark_base_url,
        "ark_model": ark_model,
        "openai_temperature_enabled": temperature_enabled,
        "openai_temperature": _effective_float(
            row.openai_temperature if row else None,
            DEFAULT_OPENAI_TEMPERATURE,
            MIN_OPENAI_TEMPERATURE,
            MAX_OPENAI_TEMPERATURE,
        ),
        "openai_max_tokens": _effective_int(
            row.openai_max_tokens if row else None,
            DEFAULT_OPENAI_MAX_TOKENS,
            DEFAULT_OPENAI_MAX_TOKENS,
        ),
        "openai_reasoning_effort": _effective_choice(
            row.openai_reasoning_effort if row else None,
            OPENAI_REASONING_EFFORTS,
            DEFAULT_OPENAI_REASONING_EFFORT,
        ),
        "openai_timeout_seconds": _effective_int(
            row.openai_timeout_seconds if row else None,
            DEFAULT_OPENAI_TIMEOUT_SECONDS,
            MIN_OPENAI_TIMEOUT_SECONDS,
            MAX_OPENAI_TIMEOUT_SECONDS,
        ),
        "suggestion_count": count,
        "card_width": _effective_size(
            row.card_width if row else None, DEFAULT_CARD_WIDTH, MIN_CARD_WIDTH
        ),
        "card_height": _effective_size(
            row.card_height if row else None, DEFAULT_CARD_HEIGHT, MIN_CARD_HEIGHT
        ),
        "card_gap": _effective_int(
            row.card_gap if row else None,
            DEFAULT_CARD_GAP,
            MIN_CARD_GAP,
            MAX_CARD_GAP,
        ),
        "connection_style": _effective_choice(
            row.connection_style if row else None, CONNECTION_STYLES, DEFAULT_CONNECTION_STYLE
        ),
        "double_click_ms": _effective_int(
            row.double_click_ms if row else None,
            DEFAULT_DOUBLE_CLICK_MS,
            MIN_DOUBLE_CLICK_MS,
            MAX_DOUBLE_CLICK_MS,
        ),
        "drag_drift_delay_ms": _effective_int(
            row.drag_drift_delay_ms if row else None,
            DEFAULT_DRAG_DRIFT_DELAY_MS,
            MIN_DRAG_DRIFT_DELAY_MS,
            MAX_DRAG_DRIFT_DELAY_MS,
        ),
        "drag_drift_distance": _effective_int(
            row.drag_drift_distance if row else None,
            DEFAULT_DRAG_DRIFT_DISTANCE,
            MIN_DRAG_DRIFT_DISTANCE,
            MAX_DRAG_DRIFT_DISTANCE,
        ),
        "pointer_mode": _effective_choice(
            row.pointer_mode if row else None, POINTER_MODES, DEFAULT_POINTER_MODE
        ),
        "card_font_size": _effective_int(
            row.card_font_size if row else None,
            DEFAULT_CARD_FONT_SIZE,
            MIN_CARD_FONT_SIZE,
            MAX_CARD_FONT_SIZE,
        ),
        "autosave_minutes": _effective_int(
            row.autosave_minutes if row else None, DEFAULT_AUTOSAVE_MINUTES, MIN_AUTOSAVE_MINUTES
        ),
        "undo_steps": _effective_int(
            row.undo_steps if row else None, DEFAULT_UNDO_STEPS, MIN_UNDO_STEPS
        ),
        "theme_hue": _effective_float(
            row.theme_hue if row else None, DEFAULT_THEME_HUE, MIN_THEME_HUE, MAX_THEME_HUE
        ),
        "edge_width": _effective_float(
            row.edge_width if row else None, DEFAULT_EDGE_WIDTH, MIN_EDGE_WIDTH, MAX_EDGE_WIDTH
        ),
        "edge_color": _effective_color(
            row.edge_color if row else None, DEFAULT_EDGE_COLOR
        ),
        "note_link_style": _effective_choice(
            row.note_link_style if row else None,
            NOTE_LINK_STYLES,
            DEFAULT_NOTE_LINK_STYLE,
        ),
        "note_link_width": _effective_float(
            row.note_link_width if row else None,
            DEFAULT_NOTE_LINK_WIDTH,
            MIN_EDGE_WIDTH,
            MAX_EDGE_WIDTH,
        ),
        "note_link_color": _effective_color(
            row.note_link_color if row else None, DEFAULT_NOTE_LINK_COLOR
        ),
        "note_link_release_action": _effective_choice(
            row.note_link_release_action if row else None,
            NOTE_LINK_RELEASE_ACTIONS,
            DEFAULT_NOTE_LINK_RELEASE_ACTION,
        ),
        "theme_mode": _effective_choice(
            row.theme_mode if row else None, THEME_MODES, DEFAULT_THEME_MODE
        ),
        "time_format": _effective_choice(
            row.time_format if row else None, TIME_FORMATS, DEFAULT_TIME_FORMAT
        ),
        "web_search_enabled": web_search_enabled,
        "web_search_mode": _effective_choice(
            row.web_search_mode if row else None,
            WEB_SEARCH_MODES,
            DEFAULT_WEB_SEARCH_MODE,
        ),
        "sources_panel_ratio": _effective_float(
            row.sources_panel_ratio if row else None,
            DEFAULT_SOURCES_PANEL_RATIO,
            MIN_SOURCES_PANEL_RATIO,
            MAX_SOURCES_PANEL_RATIO,
        ),
        "pan_inertia_enabled": (
            bool(row.pan_inertia_enabled)
            if row and row.pan_inertia_enabled is not None
            else DEFAULT_PAN_INERTIA_ENABLED
        ),
        "pan_inertia_coefficient": _effective_float(
            row.pan_inertia_coefficient if row else None,
            DEFAULT_PAN_INERTIA_COEFFICIENT,
            MIN_PAN_INERTIA_COEFFICIENT,
            MAX_PAN_INERTIA_COEFFICIENT,
        ),
        "canvas_style": _effective_choice(
            row.canvas_style if row else None, CANVAS_STYLES, DEFAULT_CANVAS_STYLE
        ),
        "search_limit": _effective_int(
            search_limit_db,
            DEFAULT_SEARCH_LIMIT,
            MIN_SEARCH_LIMIT,
            MAX_SEARCH_LIMIT,
        ),
        "auto_parse_attachments": (
            bool(row.auto_parse_attachments)
            if row and row.auto_parse_attachments is not None
            else DEFAULT_AUTO_PARSE_ATTACHMENTS
        ),
    }


def dto(db: Session, user: User | None = None) -> dict:
    """给前端的设置视图：不包含明文 Key，只给出是否已配置与脱敏值。"""
    values = effective(db, user)
    return {
        "provider": values["provider"],
        # DeepSeek 沿用原有字段名
        "hasKey": bool(values["deepseek_api_key"]),
        "apiKeyMasked": _mask(values["deepseek_api_key"]),
        "baseUrl": values["deepseek_base_url"],
        "model": values["deepseek_model"],
        "thinkingEnabled": values["thinking_enabled"],
        # OpenAI 独立配置
        "openaiHasKey": bool(values["openai_api_key"]),
        "openaiApiKeyMasked": _mask(values["openai_api_key"]),
        "openaiBaseUrl": values["openai_base_url"],
        "openaiModel": values["openai_model"],
        "openaiOrganization": values["openai_organization"],
        "openaiProject": values["openai_project"],
        # 火山方舟独立配置
        "arkHasKey": bool(values["ark_api_key"]),
        "arkApiKeyMasked": _mask(values["ark_api_key"]),
        "arkBaseUrl": values["ark_base_url"],
        "arkModel": values["ark_model"],
        "openaiTemperatureEnabled": values["openai_temperature_enabled"],
        "openaiTemperature": values["openai_temperature"],
        "openaiMaxTokens": values["openai_max_tokens"],
        "openaiReasoningEffort": values["openai_reasoning_effort"],
        "openaiTimeoutSeconds": values["openai_timeout_seconds"],
        "suggestionCount": values["suggestion_count"],
        "cardWidth": values["card_width"],
        "cardHeight": values["card_height"],
        "cardGap": values["card_gap"],
        "connectionStyle": values["connection_style"],
        "doubleClickMs": values["double_click_ms"],
        "dragDriftDelayMs": values["drag_drift_delay_ms"],
        "dragDriftDistance": values["drag_drift_distance"],
        "pointerMode": values["pointer_mode"],
        "cardFontSize": values["card_font_size"],
        "autosaveMinutes": values["autosave_minutes"],
        "undoSteps": values["undo_steps"],
        "themeHue": values["theme_hue"],
        "edgeWidth": values["edge_width"],
        "edgeColor": values["edge_color"],
        # 笔记连接线：样式、粗细、颜色与拖放释放动作
        "noteLinkStyle": values["note_link_style"],
        "noteLinkWidth": values["note_link_width"],
        "noteLinkColor": values["note_link_color"],
        "noteLinkReleaseAction": values["note_link_release_action"],
        "themeMode": values["theme_mode"],
        "timeFormat": values["time_format"],
        # 联网搜索开关
        "webSearchEnabled": values["web_search_enabled"],
        # 联网搜索模式：smart / forced
        "webSearchMode": values["web_search_mode"],
        # 来源抽屉高度比例，前端用于所有卡片的抽屉高度
        "sourcesPanelRatio": values["sources_panel_ratio"],
        # 画布拖动惯性与背景样式
        "panInertiaEnabled": values["pan_inertia_enabled"],
        "panInertiaCoefficient": values["pan_inertia_coefficient"],
        "canvasStyle": values["canvas_style"],
        # 模型搜索上限（1–50，旧配置的 0 按 50 处理）
        "searchLimit": values["search_limit"],
        # 后端配置的附件上传上限（MB，只读；由 MAX_UPLOAD_MB 控制）
        "maxUploadMb": max(1, int(config.MAX_UPLOAD_MB)),
        # 粘贴/选择文件时是否立即调用外部 Files API
        "autoParseAttachments": values["auto_parse_attachments"],
    }


def update(db: Session, patch: dict, user: User | None = None) -> dict:
    """更新设置并返回最新视图。

    api_key 传空或不传表示「保持原样」，避免用户只改模型时把 Key 清掉。
    """
    row = _writable_row(db, user)

    if patch.get("provider") is not None:
        row.provider = _effective_choice(
            patch["provider"], PROVIDERS, DEFAULT_PROVIDER
        )

    api_key = (patch.get("api_key") or "").strip()
    if api_key:
        # 入库前加密；旧明文会在本次保存时自动转成密文
        row.api_key = auth.encrypt_secret(api_key)

    if patch.get("base_url") is not None:
        row.base_url = patch["base_url"].strip()
    if patch.get("model") is not None:
        row.model = patch["model"].strip()
    if patch.get("thinking_enabled") is not None:
        row.thinking_enabled = bool(patch["thinking_enabled"])

    # OpenAI 独立配置：Key 留空保持原值，其余字段按合法范围夹取
    openai_api_key = (patch.get("openai_api_key") or "").strip()
    if openai_api_key:
        row.openai_api_key = auth.encrypt_secret(openai_api_key)
    if patch.get("openai_base_url") is not None:
        row.openai_base_url = patch["openai_base_url"].strip()
    if patch.get("openai_model") is not None:
        row.openai_model = patch["openai_model"].strip()
    if patch.get("openai_organization") is not None:
        row.openai_organization = patch["openai_organization"].strip()
    if patch.get("openai_project") is not None:
        row.openai_project = patch["openai_project"].strip()

    # 火山方舟独立配置：Key 留空保持原值
    ark_api_key = (patch.get("ark_api_key") or "").strip()
    if ark_api_key:
        row.ark_api_key = auth.encrypt_secret(ark_api_key)
    if patch.get("ark_base_url") is not None:
        row.ark_base_url = patch["ark_base_url"].strip()
    if patch.get("ark_model") is not None:
        row.ark_model = patch["ark_model"].strip()
    if patch.get("openai_temperature_enabled") is not None:
        row.openai_temperature_enabled = bool(patch["openai_temperature_enabled"])
    if patch.get("openai_temperature") is not None:
        row.openai_temperature = _effective_float(
            patch["openai_temperature"],
            DEFAULT_OPENAI_TEMPERATURE,
            MIN_OPENAI_TEMPERATURE,
            MAX_OPENAI_TEMPERATURE,
        )
    if patch.get("openai_max_tokens") is not None:
        row.openai_max_tokens = _effective_int(
            patch["openai_max_tokens"], DEFAULT_OPENAI_MAX_TOKENS, DEFAULT_OPENAI_MAX_TOKENS
        )
    if patch.get("openai_reasoning_effort") is not None:
        row.openai_reasoning_effort = _effective_choice(
            patch["openai_reasoning_effort"],
            OPENAI_REASONING_EFFORTS,
            DEFAULT_OPENAI_REASONING_EFFORT,
        )
    if patch.get("openai_timeout_seconds") is not None:
        row.openai_timeout_seconds = _effective_int(
            patch["openai_timeout_seconds"],
            DEFAULT_OPENAI_TIMEOUT_SECONDS,
            MIN_OPENAI_TIMEOUT_SECONDS,
            MAX_OPENAI_TIMEOUT_SECONDS,
        )

    if patch.get("suggestion_count") is not None:
        row.suggestion_count = max(
            MIN_SUGGESTION_COUNT,
            min(MAX_SUGGESTION_COUNT, int(patch["suggestion_count"])),
        )
    # 尺寸只做最小值夹取，不设上限
    if patch.get("card_width") is not None:
        row.card_width = max(MIN_CARD_WIDTH, int(patch["card_width"]))
    if patch.get("card_height") is not None:
        row.card_height = max(MIN_CARD_HEIGHT, int(patch["card_height"]))
    if patch.get("card_gap") is not None:
        row.card_gap = _effective_int(
            patch["card_gap"], DEFAULT_CARD_GAP, MIN_CARD_GAP, MAX_CARD_GAP
        )

    # 以下设置一律夹取/校验后落库，非法值不抛异常，直接回落默认值
    if patch.get("connection_style") is not None:
        row.connection_style = _effective_choice(
            patch["connection_style"], CONNECTION_STYLES, DEFAULT_CONNECTION_STYLE
        )
    if patch.get("double_click_ms") is not None:
        row.double_click_ms = _effective_int(
            patch["double_click_ms"],
            DEFAULT_DOUBLE_CLICK_MS,
            MIN_DOUBLE_CLICK_MS,
            MAX_DOUBLE_CLICK_MS,
        )
    if patch.get("drag_drift_delay_ms") is not None:
        row.drag_drift_delay_ms = _effective_int(
            patch["drag_drift_delay_ms"],
            DEFAULT_DRAG_DRIFT_DELAY_MS,
            MIN_DRAG_DRIFT_DELAY_MS,
            MAX_DRAG_DRIFT_DELAY_MS,
        )
    if patch.get("drag_drift_distance") is not None:
        row.drag_drift_distance = _effective_int(
            patch["drag_drift_distance"],
            DEFAULT_DRAG_DRIFT_DISTANCE,
            MIN_DRAG_DRIFT_DISTANCE,
            MAX_DRAG_DRIFT_DISTANCE,
        )
    if patch.get("pointer_mode") is not None:
        row.pointer_mode = _effective_choice(
            patch["pointer_mode"], POINTER_MODES, DEFAULT_POINTER_MODE
        )
    if patch.get("card_font_size") is not None:
        row.card_font_size = _effective_int(
            patch["card_font_size"],
            DEFAULT_CARD_FONT_SIZE,
            MIN_CARD_FONT_SIZE,
            MAX_CARD_FONT_SIZE,
        )
    if patch.get("autosave_minutes") is not None:
        row.autosave_minutes = _effective_int(
            patch["autosave_minutes"], DEFAULT_AUTOSAVE_MINUTES, MIN_AUTOSAVE_MINUTES
        )
    if patch.get("undo_steps") is not None:
        row.undo_steps = _effective_int(
            patch["undo_steps"], DEFAULT_UNDO_STEPS, MIN_UNDO_STEPS
        )
    if patch.get("theme_hue") is not None:
        row.theme_hue = _effective_float(
            patch["theme_hue"], DEFAULT_THEME_HUE, MIN_THEME_HUE, MAX_THEME_HUE
        )
    if patch.get("edge_width") is not None:
        row.edge_width = _effective_float(
            patch["edge_width"], DEFAULT_EDGE_WIDTH, MIN_EDGE_WIDTH, MAX_EDGE_WIDTH
        )
    if patch.get("edge_color") is not None:
        row.edge_color = _effective_color(patch["edge_color"], DEFAULT_EDGE_COLOR)
    if patch.get("note_link_style") is not None:
        row.note_link_style = _effective_choice(
            patch["note_link_style"], NOTE_LINK_STYLES, DEFAULT_NOTE_LINK_STYLE
        )
    if patch.get("note_link_width") is not None:
        row.note_link_width = _effective_float(
            patch["note_link_width"],
            DEFAULT_NOTE_LINK_WIDTH,
            MIN_EDGE_WIDTH,
            MAX_EDGE_WIDTH,
        )
    if patch.get("note_link_color") is not None:
        row.note_link_color = _effective_color(
            patch["note_link_color"], DEFAULT_NOTE_LINK_COLOR
        )
    if patch.get("note_link_release_action") is not None:
        row.note_link_release_action = _effective_choice(
            patch["note_link_release_action"],
            NOTE_LINK_RELEASE_ACTIONS,
            DEFAULT_NOTE_LINK_RELEASE_ACTION,
        )
    if patch.get("theme_mode") is not None:
        row.theme_mode = _effective_choice(
            patch["theme_mode"], THEME_MODES, DEFAULT_THEME_MODE
        )
    if patch.get("time_format") is not None:
        row.time_format = _effective_choice(
            patch["time_format"], TIME_FORMATS, DEFAULT_TIME_FORMAT
        )
    if patch.get("web_search_enabled") is not None:
        row.web_search_enabled = bool(patch["web_search_enabled"])
    if patch.get("web_search_mode") is not None:
        row.web_search_mode = _effective_choice(
            patch["web_search_mode"], WEB_SEARCH_MODES, DEFAULT_WEB_SEARCH_MODE
        )
    if patch.get("sources_panel_ratio") is not None:
        row.sources_panel_ratio = _effective_float(
            patch["sources_panel_ratio"],
            DEFAULT_SOURCES_PANEL_RATIO,
            MIN_SOURCES_PANEL_RATIO,
            MAX_SOURCES_PANEL_RATIO,
        )
    if patch.get("pan_inertia_enabled") is not None:
        row.pan_inertia_enabled = bool(patch["pan_inertia_enabled"])
    if patch.get("pan_inertia_coefficient") is not None:
        row.pan_inertia_coefficient = _effective_float(
            patch["pan_inertia_coefficient"],
            DEFAULT_PAN_INERTIA_COEFFICIENT,
            MIN_PAN_INERTIA_COEFFICIENT,
            MAX_PAN_INERTIA_COEFFICIENT,
        )
    if patch.get("canvas_style") is not None:
        row.canvas_style = _effective_choice(
            patch["canvas_style"], CANVAS_STYLES, DEFAULT_CANVAS_STYLE
        )
    if patch.get("search_limit") is not None:
        # 旧客户端仍可能提交 0：按默认 50 处理；合法范围 1–50
        limit_value = DEFAULT_SEARCH_LIMIT if int(patch["search_limit"]) == 0 else patch["search_limit"]
        row.search_limit = _effective_int(
            limit_value,
            DEFAULT_SEARCH_LIMIT,
            MIN_SEARCH_LIMIT,
            MAX_SEARCH_LIMIT,
        )
    if patch.get("auto_parse_attachments") is not None:
        row.auto_parse_attachments = bool(patch["auto_parse_attachments"])

    # 旧明文 Key 在下一次保存时自动转成密文
    for name in ("api_key", "openai_api_key", "ark_api_key"):
        value = getattr(row, name)
        if value and not value.startswith(auth.ENC_PREFIX):
            setattr(row, name, auth.encrypt_secret(value))

    db.commit()
    return dto(db, user)


# 恢复默认时保留的敏感字段：只重置其它设置，密钥继续沿用
_SECRET_FIELDS = {"api_key", "openai_api_key", "ark_api_key"}


def reset(db: Session, user: User | None = None) -> dict:
    """恢复全部设置为默认值，保留已保存的 API Key。"""
    row = _writable_row(db, user)
    for column in row.__table__.columns:
        name = column.name
        # 主键、归属与时间戳不动；三个 Key 也不动
        if name in {"id", "user_id", "updated_at"} or name in _SECRET_FIELDS:
            continue
        setattr(row, name, None)
    db.commit()
    return dto(db, user)
