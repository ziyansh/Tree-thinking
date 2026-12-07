"""server 模式会话：密码哈希、签名 Cookie 与当前用户解析。

local 模式不会进入本模块的会话逻辑；API Key 加解密仍在
app/services/auth.py，由两种模式共用。
"""

import re

import bcrypt
from fastapi import HTTPException, Request, Response
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy.orm import Session

from app import config
from app.models import User

# 服务器模式会话 Cookie 名称：与本地实例隔离，避免同域不同端口互相覆盖
COOKIE_NAME = "tt_session_server"
SESSION_MAX_AGE = 24 * 60 * 60

# 用户名 3–32 位字母数字下划线；密码 4–12 位
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_]{3,32}$")
MIN_PASSWORD_LENGTH = 4
MAX_PASSWORD_LENGTH = 12


def normalize_username(username: str) -> str:
    """用户名统一小写，保证查询与唯一性大小写不敏感。"""
    return (username or "").strip().lower()


def username_error(username: str) -> str | None:
    """返回用户名格式错误文案；合法时返回 None。"""
    if not USERNAME_PATTERN.match((username or "").strip()):
        return "用户名需为 3–32 位字母、数字或下划线"
    return None


def validate_credentials(username: str, password: str) -> None:
    """校验注册/登录的格式；不合法时抛 400 可读错误。"""
    error = username_error(username)
    if error:
        raise HTTPException(status_code=400, detail=error)
    password = password or ""
    # 密码按字符数限制 4–12 位
    if len(password) < MIN_PASSWORD_LENGTH or len(password) > MAX_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail="密码长度需在 4–12 位之间")


def hash_password(password: str) -> str:
    """生成 bcrypt 哈希（字符串形式，便于直接入库）。"""
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("ascii")


def verify_password(password: str, password_hash: str) -> bool:
    """校验密码；哈希损坏等异常按校验失败处理。"""
    try:
        return bcrypt.checkpw(
            (password or "").encode("utf-8"), (password_hash or "").encode("ascii")
        )
    except ValueError:
        return False


def _serializer() -> URLSafeTimedSerializer:
    """会话签名器；密钥取自 AUTH_SECRET（server 模式启动时已校验非空）。"""
    return URLSafeTimedSerializer(config.AUTH_SECRET, salt="tt-session")


def create_session_token(user_id: str) -> str:
    """把用户 id 签名为 Cookie 值。"""
    return _serializer().dumps({"uid": user_id})


def read_session_token(token: str | None) -> str | None:
    """解析会话 Cookie，返回用户 id；签名无效或过期返回 None。"""
    if not token:
        return None
    try:
        data = _serializer().loads(token, max_age=SESSION_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None
    uid = data.get("uid") if isinstance(data, dict) else None
    return uid if isinstance(uid, str) else None


def get_session_user(request: Request, db: Session) -> User | None:
    """按 Cookie 取当前用户；未登录返回 None。"""
    uid = read_session_token(request.cookies.get(COOKIE_NAME))
    return db.get(User, uid) if uid else None


def set_session_cookie(response: Response, user_id: str) -> None:
    """写入会话 Cookie：HttpOnly + SameSite=Lax。"""
    response.set_cookie(
        key=COOKIE_NAME,
        value=create_session_token(user_id),
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=bool(config.AUTH_COOKIE_SECURE),
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    """清除会话 Cookie。"""
    response.delete_cookie(COOKIE_NAME, path="/")
