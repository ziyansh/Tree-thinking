"""FastAPI 应用入口：健康检查 + 认证/画布/节点 API。"""

from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app import config
from app.api import attachments, edges, links, models, nodes, projects, search, settings
from app.db import init_db
from app.server import auth_api


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """启动时校验 server 模式密钥，并建表保证数据库结构就绪。"""
    if config.APP_MODE == "server" and not config.AUTH_SECRET:
        raise RuntimeError("server 模式必须配置 AUTH_SECRET（用于会话签名与 Key 加密）")
    init_db()
    yield


def create_app() -> FastAPI:
    """构建 FastAPI 应用：桌面模式与服务器模式共用，仅托管方式不同。"""
    # 桌面模式同源托管前端：关闭文档接口，也不需要跨域
    serve_frontend = config.SERVE_FRONTEND
    app = FastAPI(
        title="树状对话后端",
        lifespan=lifespan,
        docs_url=None if serve_frontend else "/docs",
        redoc_url=None if serve_frontend else "/redoc",
        openapi_url=None if serve_frontend else "/openapi.json",
    )

    # 跨域：服务器模式允许前端地址携带 Cookie 访问（地址由 ALLOWED_ORIGINS 配置）
    if not serve_frontend:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=config.ALLOWED_ORIGINS,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
            allow_headers=["*"],
        )

    app.include_router(auth_api.router)
    app.include_router(projects.router)
    app.include_router(edges.router)
    app.include_router(links.router)
    app.include_router(nodes.router)
    app.include_router(settings.router)
    app.include_router(search.router)
    app.include_router(attachments.router)
    app.include_router(models.router)

    @app.get("/health")
    def health() -> dict[str, str]:
        """健康检查，用于确认服务已启动。"""
        return {"status": "ok"}

    # 静态挂载必须放在业务路由与 /health 之后，否则 "/" 会抢先匹配掉所有请求
    if serve_frontend:
        static_dir = Path(config.STATIC_DIR)
        if not static_dir.is_dir():
            raise RuntimeError(
                f"SERVE_FRONTEND 已开启，但静态目录不存在：{static_dir}"
            )
        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="static")

    return app


app = create_app()
