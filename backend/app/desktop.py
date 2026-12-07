"""桌面壳后端入口：随机端口启动、输出实际端口、支持令牌关闭。

仅由 Electron 主进程以子进程方式调用；导入本模块不会启动服务器。
"""

import hmac
import os
from multiprocessing import freeze_support

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from starlette.routing import Mount

from app.main import create_app


class DesktopServer(uvicorn.Server):
    """启动完成后从实际监听 socket 读取端口并打印，供桌面壳解析。"""

    async def startup(self, sockets=None) -> None:
        await super().startup(sockets=sockets)
        for server in self.servers:
            for sock in server.sockets or ():
                # 端口传 0 时由系统分配，这里回读真实端口
                print(f"TT_PORT={sock.getsockname()[1]}", flush=True)
                return


def _register_shutdown_route(app: FastAPI, server: uvicorn.Server, token: str) -> None:
    """注册桌面壳专用关闭接口：令牌一致时置位退出标志。"""

    @app.post("/api/desktop/shutdown")
    def shutdown(request: Request) -> dict[str, bool]:
        supplied = request.headers.get("X-Shutdown-Token", "")
        if not hmac.compare_digest(supplied, token):
            raise HTTPException(status_code=403, detail="关闭令牌无效")
        server.should_exit = True
        return {"ok": True}

    # create_app 把静态目录挂载在最后；关闭接口必须排在它前面，
    # 否则 StaticFiles 会先匹配到该路径并返回 405。
    shutdown_route = app.routes.pop()
    mount_index = next(
        (index for index, route in enumerate(app.routes) if isinstance(route, Mount)),
        len(app.routes),
    )
    app.routes.insert(mount_index, shutdown_route)


def main() -> None:
    """桌面进程入口：阻塞运行，直到收到关闭请求或 SIGINT/SIGTERM。"""
    freeze_support()

    app = create_app()
    server = DesktopServer(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=0,
            log_level="info",
            access_log=False,
            proxy_headers=False,
        )
    )

    # 未配置令牌时不暴露关闭接口，避免被任意本地请求关停
    token = (os.getenv("TT_SHUTDOWN_TOKEN", "") or "").strip()
    if token:
        _register_shutdown_route(app, server, token)

    server.run()


if __name__ == "__main__":
    # 支持 python -m app.desktop 直接启动；被导入时不会启动服务器
    main()
