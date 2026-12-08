"""运行时配置：从环境变量或 backend/.env 读取，均带默认值。"""

from pathlib import Path

from dotenv import load_dotenv
import os

# backend 目录（本文件位于 backend/app/config.py）
BACKEND_DIR = Path(__file__).resolve().parent.parent
# 仓库根目录
REPO_DIR = BACKEND_DIR.parent

# 加载 backend/.env；文件不存在时静默跳过，不报错
load_dotenv(BACKEND_DIR / ".env")


def _read_bool(name: str, default: bool) -> bool:
    """把环境变量里的 true/false 文本解析为布尔值。"""
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _read_int(name: str, default: int) -> int:
    """把环境变量里的整数文本解析为 int，非法值回退默认值。"""
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


# DeepSeek 相关配置（Key 只保存在后端，禁止出现在前端）
DEEPSEEK_API_KEY: str = os.getenv("DEEPSEEK_API_KEY", "")
DEEPSEEK_BASE_URL: str = os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com")
DEEPSEEK_MODEL: str = os.getenv("DEEPSEEK_MODEL", "deepseek-flash")

# OpenAI 相关配置：作为数据库设置的兜底，未配置时回落空 Key
OPENAI_API_KEY: str = os.getenv("OPENAI_API_KEY", "")
OPENAI_BASE_URL: str = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1")
OPENAI_MODEL: str = os.getenv("OPENAI_MODEL", "gpt-4o-mini")

# 火山方舟（ark）相关配置：作为数据库设置的兜底，未配置时回落空 Key
ARK_API_KEY: str = os.getenv("ARK_API_KEY", "")
ARK_BASE_URL: str = os.getenv("ARK_BASE_URL", "https://ark.cn-beijing.volces.com/api/v3")
ARK_MODEL: str = os.getenv("ARK_MODEL", "doubao-seed-2-1-pro-260915")

# 桌面模式：同源托管前端静态文件（打包后的 frontend/dist）
SERVE_FRONTEND: bool = _read_bool("SERVE_FRONTEND", False)
# 是否开启思考模式；关闭时不向模型发送 thinking 参数
THINKING_ENABLED: bool = _read_bool("THINKING_ENABLED", True)
# 每个节点生成的候选方向数量
SUGGESTION_COUNT: int = _read_int("SUGGESTION_COUNT", 3)
# 是否默认开启联网搜索；页面「设置」里的开关优先
WEB_SEARCH_ENABLED: bool = _read_bool("WEB_SEARCH_ENABLED", False)

# 运行模式：local（单用户本地）/ server（多用户服务器）
APP_MODE: str = (os.getenv("APP_MODE", "local") or "local").strip().lower()
# 会话签名与加密密钥；server 模式必填
AUTH_SECRET: str = os.getenv("AUTH_SECRET", "")
# 会话 Cookie 是否只走 HTTPS（本地 http 调试时可设为 false）
AUTH_COOKIE_SECURE: bool = _read_bool("AUTH_COOKIE_SECURE", True)
# 允许跨域访问的前端地址，逗号分隔
ALLOWED_ORIGINS: list[str] = [
    item.strip()
    for item in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173").split(",")
    if item.strip()
]


def _resolve_path(raw: str, base_dir: Path) -> Path:
    """把路径文本解析为绝对路径：相对路径按 base_dir 解析，兼容 Windows 路径。"""
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = base_dir / path
    return path


# 桌面运行时数据目录；为空时沿用仓库内的 backend/data（开发与服务器模式）
_raw_data_dir = (os.getenv("TREE_THINKING_DATA_DIR", "") or "").strip()
DATA_DIR: Path | None = (
    _resolve_path(_raw_data_dir, REPO_DIR) if _raw_data_dir else None
)


def _resolve_data_path(raw: str, default_name: str) -> Path:
    """解析数据文件路径：显式值优先；未配置时落在 data 目录里。

    有 DATA_DIR 时默认值放在 DATA_DIR 下，相对显式路径也按 DATA_DIR 解析；
    没有 DATA_DIR 时保持原有行为，默认值位于 backend/data，相对路径按仓库根解析。
    """
    raw = (raw or "").strip()
    if raw:
        base = DATA_DIR if DATA_DIR is not None else REPO_DIR
        return _resolve_path(raw, base)
    if DATA_DIR is not None:
        return DATA_DIR / default_name
    return REPO_DIR / "backend" / "data" / default_name


# 静态前端目录；默认仓库内 frontend/dist，相对路径按仓库根解析
STATIC_DIR: Path = _resolve_path(
    (os.getenv("STATIC_DIR", "") or "").strip() or "frontend/dist", REPO_DIR
)

# 附件上传大小上限（MB，1024 进制）；server 端可用环境变量调整
MAX_UPLOAD_MB: int = max(1, _read_int("MAX_UPLOAD_MB", 20))

# 桌面端（设置了 TREE_THINKING_DATA_DIR）允许把本地文件登记为「链接附件」，
# 不复制文件本体，只保存原始绝对路径；浏览器/服务器模式保持关闭。
ALLOW_LOCAL_FILE_LINKS: bool = _read_bool(
    "ALLOW_LOCAL_FILE_LINKS", DATA_DIR is not None
)

# SQLite 数据库文件路径；默认 backend/data/app.db（桌面模式下默认 <data_dir>/app.db）
DB_PATH: Path = _resolve_data_path(os.getenv("DB_PATH", ""), "app.db")
# 数据目录必须存在，否则 SQLite 无法创建数据库
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

# 附件存放目录；默认 backend/data/uploads（桌面模式下默认 <data_dir>/uploads）
UPLOAD_DIR: Path = _resolve_data_path(os.getenv("UPLOAD_DIR", ""), "uploads")
# 上传目录必须存在，否则保存附件时会失败
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
