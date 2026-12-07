# Server Mode

> 中文说明：[readme_cn.md](readme_cn.md)

Tree Thinking server mode runs the same FastAPI backend and React frontend as the desktop app, but with multi-user accounts, per-account data isolation, and HTTPS deployment.

Server mode is **manually deployed**. There is no one-click installer for servers.

## What is in this folder

- `deploy.md` / `deploy_en.md`: full deployment guide.
- `.env.example`: server environment variables.
- `systemd/tree-thinking.service`: systemd unit template.
- `nginx/tree-thinking.conf`: Nginx reverse proxy template.

## Runtime code

Deployment assets live here; runtime code stays in the shared project:

- `../backend`: FastAPI backend (shared by local and server modes).
- `../frontend`: React frontend (shared).
- Server-only backend code: `../backend/app/server`.
- Server-only frontend login page: `../frontend/src/server`.

## Quick start

1. Clone the repository and create the Python virtualenv.
2. Copy `.env.example` to `backend/.env` and set `APP_MODE=server`, `AUTH_SECRET`, `DB_PATH`, `UPLOAD_DIR`, and `ALLOWED_ORIGINS`.
3. Install the systemd unit from `systemd/tree-thinking.service`.
4. Build the frontend and serve it with Nginx using `nginx/tree-thinking.conf`.
5. Enable HTTPS and keep `AUTH_COOKIE_SECURE=true`.

See [deploy_en.md](deploy_en.md) for the complete steps.
