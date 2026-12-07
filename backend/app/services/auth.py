"""共享认证门面：local 模式跳过认证；API Key 加解密两种模式共用。

server 模式的密码哈希、签名 Cookie 与会话用户解析在 app/server/session.py。
"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app import config
from app.db import get_db
from app.models import User

# local 模式下派生加密密钥的固定默认值，保证本地无需额外配置
_DEFAULT_SECRET = "tree-thinking-local-secret"
# 加密值前缀：带该前缀表示已加密，其余视为旧明文
ENC_PREFIX = "enc:"


def is_server_mode() -> bool:
    """当前是否服务器模式；每次读取 config，便于测试切换。"""
    return getattr(config, "APP_MODE", "local") == "server"


def require_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    """依赖函数：local 模式返回 None 且不校验；server 模式无效会话返回 401。"""
    if not is_server_mode():
        return None
    # 延迟导入：local 模式不加载 server 会话实现
    from app.server.session import get_session_user

    user = get_session_user(request, db)
    if user is None:
        raise HTTPException(status_code=401, detail="请先登录")
    return user


def _fernet() -> Fernet:
    """由 AUTH_SECRET 派生 Fernet 密钥；local 模式无密钥时用固定默认值。"""
    secret = (config.AUTH_SECRET or _DEFAULT_SECRET).encode("utf-8")
    key = base64.urlsafe_b64encode(hashlib.sha256(secret).digest())
    return Fernet(key)


def encrypt_secret(value: str | None) -> str | None:
    """加密 API Key；空值原样返回，非空值加 enc: 前缀。"""
    if not value:
        return value
    return ENC_PREFIX + _fernet().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_secret(value: str | None) -> str:
    """解密 API Key；无前缀视为旧明文直接返回，解密失败按空串处理。"""
    if not value:
        return ""
    if not value.startswith(ENC_PREFIX):
        return value
    try:
        return _fernet().decrypt(value[len(ENC_PREFIX):].encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""
