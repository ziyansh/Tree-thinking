"""server 模式独有请求模型。"""

from app.schemas import CamelModel


class AuthCredentials(CamelModel):
    """注册 / 登录请求：用户名与密码。"""

    username: str
    password: str
