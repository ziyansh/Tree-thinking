# 服务器部署指南

本文说明如何把「树状对话画布」部署到一台 Linux 服务器，供多人在线使用。文中以 Ubuntu 22.04 / Debian 12 为例，示例路径假定仓库位于 `/opt/tree-thinking`、服务运行用户为 `tree`、域名为 `tree.example.com`，请按实际情况替换。

> 本文件位于仓库的 `server/` 目录，主要描述服务器部署，并在第 11 节说明 Windows 桌面端（MSI / 便携版）的打包步骤；运行时代码仍在 `backend/` 与 `frontend/`（server 独有代码分别在 `backend/app/server/` 与 `frontend/src/server/`）。systemd 与 Nginx 模板分别见 `systemd/tree-thinking.service` 与 `nginx/tree-thinking.conf`。

## 1. 部署形态：本地与服务器

| 模式 | 配置 | 适用场景 | 账号 |
| --- | --- | --- | --- |
| 本地模式 | `APP_MODE=local` | 个人在本机使用，一条命令启动前后端 | 无需登录，不区分用户 |
| 服务器模式 | `APP_MODE=server` | 部署在服务器上，多人同时在线使用 | 需要注册 / 登录，数据按账号隔离 |

- 本地模式默认只监听 `127.0.0.1`，不应对公网开放。
- 服务器模式必须配合 HTTPS（见第 6 节），否则登录 Cookie 无法安全下发。
- 两种模式共用同一套数据库结构；切换模式不迁移数据，本地数据仍属于原来的匿名空间。

## 2. 服务器要求

- 操作系统：Ubuntu 22.04+ 或 Debian 12+
- Python 3.10+
- Node.js 20.19+（仅构建前端时需要，构建完成后服务器可不保留 Node）
- Nginx 1.18+
- 建议 2 vCPU / 2 GB 内存以上；附件与数据库占用的磁盘按实际使用量预留

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip nginx git sqlite3
# 安装 Node.js 20（NodeSource）
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

创建运行用户与数据目录（数据库与上传文件不放在代码仓库里）：

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin tree
sudo mkdir -p /var/lib/tree-thinking/uploads
sudo chown -R tree:tree /var/lib/tree-thinking
```

## 3. 后端部署

### 3.1 拉取代码与虚拟环境

```bash
sudo mkdir -p /opt/tree-thinking
sudo chown tree:tree /opt/tree-thinking
sudo -u tree git clone https://github.com/ziyansh/Tree-thinking.git /opt/tree-thinking

sudo -u tree python3 -m venv /opt/tree-thinking/backend/.venv
sudo -u tree /opt/tree-thinking/backend/.venv/bin/pip install --upgrade pip
sudo -u tree /opt/tree-thinking/backend/.venv/bin/pip install -r /opt/tree-thinking/backend/requirements.txt
```

### 3.2 环境变量

配置文件为 `backend/.env`，权限建议 `600` 且属主为 `tree`。启动时由 systemd 通过 `EnvironmentFile` 读取，不要在这里写 `export` 或引号。也可以直接复制本目录的 `.env.example` 作为起点。

```bash
# 生成强随机密钥（AUTH_SECRET 必填）
openssl rand -hex 32
```

`/opt/tree-thinking/backend/.env` 示例：

```bash
APP_MODE=server
# 用于签发登录凭证的强随机密钥，必填；变更后所有已登录会话失效
AUTH_SECRET=把上面命令输出的随机串粘贴到这里
# 服务器模式必须为 true（站点已启用 HTTPS）
AUTH_COOKIE_SECURE=true
# SQLite 数据库文件（绝对路径）
DB_PATH=/var/lib/tree-thinking/app.db
# 附件上传目录（绝对路径）
UPLOAD_DIR=/var/lib/tree-thinking/uploads
# 单文件上传上限（MB，1024 进制）；默认 20
MAX_UPLOAD_MB=20
# 允许直接跨域访问后端的来源；同域经 Nginx 反代时可不配置
ALLOWED_ORIGINS=https://tree.example.com

# 模型服务 Key 不在此配置：服务器模式下每个账号在页面「设置」中填写自己的 Key
# backend/.env 中的 DEEPSEEK_API_KEY / OPENAI_API_KEY / ARK_API_KEY
# 以及 THINKING_ENABLED / SUGGESTION_COUNT 只在 local 模式生效
```

变量说明：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `APP_MODE` | 是 | `local`（默认）或 `server`；`server` 开启多用户与登录 |
| `AUTH_SECRET` | `server` 必填 | 登录凭证签名与模型 Key 加密密钥，使用强随机串；缺失时服务启动失败。变更后所有会话失效，且已保存的模型 API Key 无法解密，需要在页面「设置」中重新填写 |
| `AUTH_COOKIE_SECURE` | 默认 `true` | 仅通过 HTTPS 下发登录 Cookie；本地 HTTP 调试时可设为 `false` |
| `DB_PATH` | 否 | SQLite 文件路径，默认 `backend/data/app.db`；相对路径按仓库根目录解析 |
| `UPLOAD_DIR` | 否 | 附件目录，默认 `backend/data/uploads` |
| `MAX_UPLOAD_MB` | 否 | 单文件上传上限（MB，1024 进制），默认 `20` |
| `ALLOWED_ORIGINS` | 否 | 额外允许的跨域来源，多个用逗号分隔 |
| `DEEPSEEK_*` / `OPENAI_*` / `ARK_*` / `THINKING_ENABLED` / `SUGGESTION_COUNT` | 否 | **仅 local 模式生效**；服务器模式忽略这些值，模型 Key 与参数由每个账号在页面「设置」中独立配置 |

```bash
sudo chown tree:tree /opt/tree-thinking/backend/.env
sudo chmod 600 /opt/tree-thinking/backend/.env
```

### 3.3 systemd 服务

使用 `systemd/tree-thinking.service` 模板（参数与本文一致）：

```bash
sudo cp /opt/tree-thinking/server/systemd/tree-thinking.service /etc/systemd/system/tree-thinking.service
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now tree-thinking
sudo systemctl status tree-thinking
curl http://127.0.0.1:8000/health   # 期望返回 {"status":"ok"}
```

> 后端只监听 `127.0.0.1`，由 Nginx 对外提供访问。SQLite 在多个 worker 同时写入时可能出现短暂的锁等待，如果日志中出现 `database is locked`，把 `--workers` 改为 1。

## 4. 前端构建

```bash
cd /opt/tree-thinking/frontend
sudo -u tree npm ci
sudo -u tree npm run build
```

产物为 `frontend/dist`（静态文件，由 Nginx 直接托管）。构建只需在发布或升级时执行一次，服务器不必常驻 Node 进程。

## 5. Nginx 反向代理

使用 `nginx/tree-thinking.conf` 模板：

```bash
sudo cp /opt/tree-thinking/server/nginx/tree-thinking.conf /etc/nginx/sites-available/tree-thinking
```

启用站点并重载：

```bash
sudo ln -s /etc/nginx/sites-available/tree-thinking /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

前端与后端对外是同一个域名同源访问（`/api` 走反代），因此浏览器不会产生跨域问题。

## 6. HTTPS

服务器模式必须使用 HTTPS：`AUTH_COOKIE_SECURE=true` 时登录 Cookie 只在 HTTPS 下发送，纯 HTTP 会导致登录后立刻变回未登录。

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d tree.example.com
```

certbot 会自动改写 Nginx 配置并启用 HTTP → HTTPS 跳转。确认自动续期：

```bash
sudo systemctl status certbot.timer
sudo certbot renew --dry-run
```

## 7. 多用户说明

- 服务器模式下首次访问需要注册账号，之后登录使用；本地模式没有账号概念。
- 用户名需为 3–32 位字母、数字或下划线且不可重复；密码长度 4–12 位。注册页在输入框失焦后即时校验，并在输入框下方提示原因；提交时服务端仍会最终校验。
- 忘记密码暂不支持自助找回，需要通过服务管理员处理。
- 每个账号只能看到自己的画布、附件与设置，数据按账号隔离。
- 每个新账号的设置独立初始化：全部为默认值且**不包含任何 API Key**；服务器模式不会继承 `backend/.env` 中的模型 Key。
- 模型 API Key 加密存储在后端数据库中，接口只返回脱敏值（如 `sk-••••7890`），不会下发到浏览器，也不会写入浏览器缓存。
- 登录 Cookie 名为 `tt_session_server`（HttpOnly、SameSite=Lax）；本地模式不读取该 Cookie，同一台机器同时运行本地与在线实例时不会串用登录态。
- 设置弹窗左下角「恢复默认设置」可恢复全部设置并保留已保存的 Key，只影响当前账号。

### 7.1 出站网络与数据外发

- 服务器需要允许访问 `https://api.deepseek.com` 与 `https://ark.cn-beijing.volces.com`（HTTPS 出站），否则对应服务商的回答、文件解析与联网搜索都会失败。
- 使用 OpenAI 兼容服务时，还需允许访问页面「设置」中填写的接口地址（如 `https://api.openai.com`）。
- 文件解析（DeepSeek）：使用 DeepSeek 时，上传 PDF、DOC/DOCX、PPT/PPTX 会把文件上传到 DeepSeek Files API 进行解析。`fileId` 与当前 API Key / DeepSeek 账号绑定，更换 Key 或迁移账号后旧文档可能失效，需要重新上传。
- 火山方舟文件：使用方舟时，图片 / 视频 / 音频 / PDF 会上传到方舟 Files API（`purpose=user_data`），文件默认在方舟侧存储 7 天（1–30 天可配）；`fileId` 与 API Key / 账号绑定，更换 Key 或迁移账号后旧文件可能失效，需要重新上传。
- 成本提示：视频、音频与 PDF 会按附件内容计入模型 token，页数或时长越大成本越高；PDF 超过 30 页时界面会提示「pdf页数过多，费用可能失控」。
- 智能搜索与读取链接：问题文本与搜索结果由所选服务商处理（DeepSeek / 火山方舟）；DeepSeek 读取链接时只识别最后一条用户消息中的 URL。
- 不会外发：其他账号的画布、附件、设置与 API Key；未选中服务商的 Key 与配置（例如用 DeepSeek 回答时不会发送 OpenAI / 方舟 Key）；浏览器缓存不保存明文 Key 或设置。
- 如果部署环境不允许数据外发，请在页面设置中关闭联网搜索，并避免上传需要解析的文档；普通文本/图片附件与本地画布数据仍可正常使用。
- 文件解析失败只会让该文档不进入模型上下文，附件本身仍会保存，可在后端日志中查看原因。

## 8. 数据备份与恢复

需要备份的内容：SQLite 数据库文件、`uploads` 上传目录，以及 `backend/.env`（至少保管其中的 `AUTH_SECRET`；丢失或更换后，已保存的模型 API Key 将无法解密）。

### 8.1 手动备份

```bash
sudo mkdir -p /var/backups/tree-thinking
# 在线安全备份（不需要停服，避免直接 cp 正在写入的数据库）
sudo sqlite3 /var/lib/tree-thinking/app.db ".backup '/var/backups/tree-thinking/app.db'"
# 打包上传目录
sudo tar czf /var/backups/tree-thinking/uploads-$(date +%F).tar.gz -C /var/lib/tree-thinking uploads
# 备份环境变量（含 AUTH_SECRET，重装服务器时用于解密已保存的 Key）
sudo cp /opt/tree-thinking/backend/.env /var/backups/tree-thinking/env-$(date +%F).bak
```

### 8.2 定时备份

新建 `/usr/local/bin/tree-thinking-backup.sh`：

```bash
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date +%F)
DEST=/var/backups/tree-thinking
mkdir -p "$DEST"
sqlite3 /var/lib/tree-thinking/app.db ".backup '$DEST/app-$STAMP.db'"
tar czf "$DEST/uploads-$STAMP.tar.gz" -C /var/lib/tree-thinking uploads
cp /opt/tree-thinking/backend/.env "$DEST/env-$STAMP.bak"
# 只保留最近 14 天
find "$DEST" -type f -mtime +14 -delete
```

```bash
sudo chmod +x /usr/local/bin/tree-thinking-backup.sh
# 每天 03:30 执行
echo '30 3 * * * root /usr/local/bin/tree-thinking-backup.sh >> /var/log/tree-thinking-backup.log 2>&1' | sudo tee /etc/cron.d/tree-thinking-backup
```

### 8.3 恢复

```bash
sudo systemctl stop tree-thinking
# 重装服务器时先恢复 .env（AUTH_SECRET 必须与备份时一致，否则旧 API Key 无法解密）
sudo cp /var/backups/tree-thinking/env-2026-11-15.bak /opt/tree-thinking/backend/.env
sudo chown tree:tree /opt/tree-thinking/backend/.env
sudo chmod 600 /opt/tree-thinking/backend/.env
sudo cp /var/backups/tree-thinking/app-2026-11-15.db /var/lib/tree-thinking/app.db
sudo tar xzf /var/backups/tree-thinking/uploads-2026-11-15.tar.gz -C /var/lib/tree-thinking
sudo chown -R tree:tree /var/lib/tree-thinking
sudo systemctl start tree-thinking
```

## 9. 升级流程

升级前先做一次备份，然后：

```bash
sudo systemctl stop tree-thinking

sudo -u tree git -C /opt/tree-thinking pull
sudo -u tree /opt/tree-thinking/backend/.venv/bin/pip install -r /opt/tree-thinking/backend/requirements.txt

cd /opt/tree-thinking/frontend
sudo -u tree npm ci
sudo -u tree npm run build

sudo systemctl start tree-thinking
sudo systemctl status tree-thinking
```

- `backend/.env` 不在版本库中，`git pull` 不会覆盖，新增变量请手动补充。
- 静态文件由 Nginx 直接读取，重新构建后浏览器刷新即可生效，无需重载 Nginx。
- 从 0.3.11 及更早版本升级到 0.3.12+：会话 Cookie 已更名为 `tt_session_server`，旧登录态失效，所有用户需要重新登录一次。
- 数据结构变更由后端启动时自动处理（含 v0.3.x 新增的 `note_links` 表与相关列、v0.3.8 新增的 `ark_api_key` / `ark_base_url` / `ark_model` 设置列），升级前务必备份数据库。
- 如使用文件解析，旧文档的 `fileId` 仍有效的前提是 API Key / DeepSeek 账号未变；更换 Key 后请重新上传需要解析的文档。

## 10. 常见问题

**接口返回 401**

- 未登录或登录已过期：重新登录。
- 修改过 `AUTH_SECRET`：旧登录凭证一律失效，需要重新登录。
- 从 0.3.11 及更早版本升级：会话 Cookie 已更名为 `tt_session_server`，旧 Cookie 不再识别，重新登录即可。
- 浏览器未携带 Cookie：检查是否通过 HTTPS 访问、域名是否与 `server_name` 一致。

**登录成功但刷新后又变成未登录（Cookie 不生效）**

- 服务器模式必须 HTTPS，且 `AUTH_COOKIE_SECURE=true`；用 HTTP 访问会丢失 Cookie。
- 检查 Nginx 是否传递了 `X-Forwarded-Proto`。
- 确认前端与 API 同域（都走同一个域名，`/api` 由反代转发）。

**浏览器报跨域（CORS）错误**

- 推荐同域部署（静态文件 + `/api` 反代），通常无需额外配置。
- 如果前后端分属不同域名，在 `ALLOWED_ORIGINS` 中填写完整来源（含 `https://`，不要写路径），并让前端请求携带凭证。

**端口被占用（8000）**

```bash
sudo ss -lntp | grep :8000
```

修改 systemd 中的 `--port` 后同步修改 Nginx 的 `proxy_pass`。

**启动失败并提示缺少 `AUTH_SECRET`**

服务器模式必须在 `backend/.env` 中提供强随机 `AUTH_SECRET`：

```bash
openssl rand -hex 32
sudo systemctl restart tree-thinking
```

**上传附件返回 413**

调大 Nginx 的 `client_max_body_size` 后 `sudo systemctl reload nginx`。

**PDF / Office 文档内容没有被模型读取**

- 确认服务器可访问 `api.deepseek.com` 与 `ark.cn-beijing.volces.com`，且所选服务商（DeepSeek 或火山方舟）已配置 Key。
- 文件解析失败时附件仍会保存，但不会进入上下文；请查看后端日志中的解析错误。
- 更换 API Key / 账号后，旧附件需要重新上传解析（火山方舟文件默认保留 7 天）。

**更换 AUTH_SECRET 后模型调用提示 Key 无效或需要重新填写**

- `AUTH_SECRET` 同时用于加密保存的模型 API Key；更换后旧密文无法解密，请在页面「设置」中重新填写 API Key。

<a id="desktop-packaging"></a>
## 11. 桌面端打包（Windows MSI / 便携版）

本节与服务器部署无关，只用于在 Windows 开发机上重新生成桌面安装包。普通用户不需要阅读，直接下载现成安装包即可。

### 11.1 产物

| 路径 | 说明 |
| --- | --- |
| `frontend/dist/` | 前端静态文件，打包时会复制到 `resources/frontend/dist` |
| `backend/dist/tree-thinking-backend/tree-thinking-backend.exe` | Python sidecar（onedir），旁边的 `_internal/` 必须一起打包 |
| `desktop/release/win-unpacked/` | Electron 解包目录，仅作中间产物，不要直接分发 |
| `desktop/release/TreeThinking-<版本>-x64.msi` | MSI 安装版 |
| `desktop/release/TreeThinking-<版本>-x64-portable.exe` | 便携版，双击即用 |
| `desktop/release/SHA256SUMS.txt` | 检查脚本生成的 SHA256 清单 |

架构固定为 Windows x64。

### 11.2 前置条件

- Windows 10/11 x64。
- Python 3.10+ 64 位（PyInstaller 产物架构与 Python 一致）。
- Node.js 20.19+，随附 npm。
- PowerShell 5.1+。
- 首次构建需要网络下载 Electron、NSIS / winCodeSign；构建 MSI 时还要下载 WiX 4。

在仓库根目录准备后端隔离环境：

```powershell
py -3.10 -m venv backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install --upgrade pip
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements-build.txt
```

`requirements-build.txt` 只包含 PyInstaller 等构建依赖；`scripts\build-backend.ps1` 会在缺少 PyInstaller 时自动安装。

安装前端与桌面端依赖：

```powershell
cd frontend
npm install
cd ..\desktop
npm install
cd ..
```

PowerShell 默认禁止执行本地脚本时，可只对当前窗口放开：

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

### 11.3 同步版本号

桌面产物文件名取 `desktop/package.json` 的 `version`，前后端版本号也要保持一致。下面以 0.4.3 为例，实际请替换为本次要发布的版本号：

```powershell
cd frontend
npm version 0.4.3 --no-git-tag-version
cd ..\desktop
npm version 0.4.3 --no-git-tag-version
cd ..
```

该命令会同时更新 `package.json` 与 `package-lock.json` 中的根版本号，不会创建 Git 提交或标签。随后手动更新 `readme.md` / `readme_en.md` 顶部的当前版本与 changelog。

### 11.4 一键构建（MSI + 便携版）

```powershell
.\scripts\build-desktop.ps1
```

脚本按顺序执行：

1. `frontend` → `npm run build`；
2. `backend` → PyInstaller，生成 `backend/dist/tree-thinking-backend`；
3. `desktop` → `npm run dist`，先 `electron-builder --win msi` 生成 MSI，再调用 `scripts\build-portable.ps1` 生成便携版。

已有的前端或后端产物可以跳过：

```powershell
.\scripts\build-desktop.ps1 -SkipFrontend
.\scripts\build-desktop.ps1 -SkipBackend
```

### 11.5 只构建便携版（覆盖旧文件）

只想更新便携版时，先确认前端与后端产物已是最新：

```powershell
cd frontend
npm run build
cd ..
.\scripts\build-backend.ps1
cd desktop
npm run pack:dir     # 重新生成 release\win-unpacked（含最新前端与 sidecar）
npm run portable     # 打包便携版
cd ..
```

产物为 `desktop\release\TreeThinking-<版本>-x64-portable.exe`，同名文件会被覆盖。

便携版由 `scripts\build-portable.ps1` 生成，不再是 electron-builder 的 `portable` 目标：

- 工作流程：`csc` 编译启动画面 → `7za` 把 `win-unpacked` 打成 `app.7z` → `makensis` 用 `desktop\build\portable\portable.nsi` 封装成单文件。
- 双击后的行为：首次运行立即显示启动画面，把内置包解压到 `%LOCALAPPDATA%\TreeThinking\portable\app-<版本>-<包哈希>`；之后直接启动缓存中的应用，不再解压。
- 缓存键包含 `app.7z` 的 SHA256 前 8 位，同版本重新打包后旧缓存自动失效；解压时会清理其它版本的缓存目录。
- 需要 `csc.exe`（.NET Framework 4.x）以及 electron-builder 缓存中的 NSIS 与 `7za`；后者在首次 `npm run dist` 时随 MSI 一起下载。

注意事项：

- 先完全退出正在运行的 Tree Thinking，否则 exe 被占用会导致写入失败。
- 若解包目录残留导致异常，可删除 `desktop\release\win-unpacked` 后重试；它只是构建中间产物。
- `scripts\build-portable.ps1` 需要 `release\win-unpacked` 已存在；直接运行会提示先构建。

### 11.6 只构建 MSI

```powershell
cd desktop
npx electron-builder --win msi --publish never
```

MSI 首次构建会下载 WiX 4，耗时与网络相关。`npm run dist` 会同时生成 MSI 与便携版。

### 11.7 构建后检查与 SHA256

```powershell
.\scripts\check-desktop-release.ps1
```

脚本会检查 `desktop\release\win-unpacked\resources`：

- 不允许出现 `.env`、`app.db`；
- 不允许出现 `uploads/`、`tests/`、`.venv/`、`node_modules/`；
- 必须存在后端 sidecar 与前端 `index.html`；
- 为当前版本的 MSI / 便携版生成 `SHA256SUMS.txt`（只构建了便携版时，清单中只有便携版）。

发布到 GitHub Release 时注意（桌面端自动更新依赖这些约定）：

- MSI 资产名必须是 `TreeThinking-<版本>-x64.msi`，安装版才能找到并静默升级；
- tag 建议与 `desktop\package.json` 的版本一致；程序取 tag 与资产名中的较大版本，tag 落后不会漏更新；
- `SHA256SUMS.txt` 建议一并上传：GitHub 资产的 `digest` 优先用于校验，缺失时回退到该文件。

### 11.8 常见问题

**electron-builder 下载超时或证书错误**

首次构建会下载 Electron、NSIS、winCodeSign、WiX 等依赖，需要能访问 GitHub 与 Electron 发布地址。国内网络可改用镜像：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
```

Node.js 报 `unable to verify the first certificate`（常见于代理 / 抓包环境）时，可让 Node 使用 Windows 系统证书（需要 Node.js 22.15+ / 24+；更早版本请先升级 Node，或把代理根证书导入系统信任区，不建议关闭 TLS 校验）：

```powershell
$env:NODE_OPTIONS = "--use-system-ca"
```

**打包长时间停在 `downloaded` / `packaging`，没有进度**

通常是上次中断留下的 electron-builder 锁文件。先确认没有残留的 `node.exe` 在跑 electron-builder，然后删除临时锁文件并重试：

```powershell
Get-ChildItem $env:TEMP -Filter "eb-dl-*.lock*" | Remove-Item -Force -Recurse
Remove-Item "$env:TEMP\.electron-builder-toolset.lock" -Force -ErrorAction SilentlyContinue
```

**`TreeThinking-...-portable.exe` 无法写入 / Access denied**

应用仍在运行，或 `desktop\release\win-unpacked` 中有进程占用。退出应用、关闭资源管理器预览后重试；必要时删除 `desktop\release\win-unpacked`。

**便携版数据保存在哪里**

优先 `<exe 所在目录>\data`；该目录不可写时回落到 `%APPDATA%\TreeThinking`。删除 exe 不会自动删除数据。

**Windows 提示未知发布者**

当前构建未做代码签名，SmartScreen 会提示；这不会影响运行，正式分发前建议进行签名。

**打包后看不到启动加载窗**

加载窗由 `desktop/main.cjs` 内联生成，不需要额外资源；如果仍是旧界面，确认 `desktop/main.cjs` 已更新并重新执行打包，而不是只替换了 `frontend/dist`。
