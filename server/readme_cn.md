# 服务器模式

> English：[readme.md](readme.md)

树状对话画布的服务器模式与桌面 App 共用同一套 FastAPI 后端与 React 前端，但开启多账号、按账号隔离数据，并通过 HTTPS 对外提供服务。

服务器模式**需要手动部署**，没有一键安装包。

## 本目录内容

- `deploy.md` / `deploy_en.md`：完整部署指南。
- `.env.example`：服务器环境变量模板。
- `systemd/tree-thinking.service`：systemd 服务模板。
- `nginx/tree-thinking.conf`：Nginx 反向代理模板。

## 运行时代码

本目录只放部署资产，运行时代码仍在共享目录：

- `../backend`：FastAPI 后端（本地与服务器模式共用）。
- `../frontend`：React 前端（共用）。
- 服务器独有后端代码：`../backend/app/server`。
- 服务器独有前端登录页：`../frontend/src/server`。

## 快速开始

1. 克隆仓库并创建 Python 虚拟环境。
2. 把 `.env.example` 复制为 `backend/.env`，设置 `APP_MODE=server`、`AUTH_SECRET`、`DB_PATH`、`UPLOAD_DIR`、`ALLOWED_ORIGINS`。
3. 安装 `systemd/tree-thinking.service`。
4. 构建前端，并用 `nginx/tree-thinking.conf` 交给 Nginx 托管。
5. 启用 HTTPS，保持 `AUTH_COOKIE_SECURE=true`。

完整步骤见 [deploy.md](deploy.md)。
