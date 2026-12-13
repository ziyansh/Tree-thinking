'use strict';

/*
 * Electron 主进程（CommonJS）。
 * 职责：解析数据目录与日志、拉起后端并等待就绪、创建窗口、接管外链与下载、优雅退出。
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const updater = require('./updater.cjs');

// 必须在 ready 前设置，决定 userData 目录为 %APPDATA%\TreeThinking
app.setName('TreeThinking');

// 仓库根目录（desktop 的上一级）
const PROJECT_ROOT = path.resolve(__dirname, '..');
// Electron 45.6.1 中 `electron .` 启动时 app.isPackaged 仍为 true，
// 因此结合 process.defaultApp（以默认 Electron 可执行文件启动时为 true）判断开发态。
const IS_PACKAGED = app.isPackaged && !process.defaultApp;
// 日志单文件上限：5MB，超过后轮转为 <file>.1
const MAX_LOG_BYTES = 5 * 1024 * 1024;

let mainWindow = null;
let splashWindow = null;
let backendProcess = null;
let backendPort = 0;
let shutdownToken = '';
let dataDir = '';
let appLogPath = '';
let backendLogPath = '';
let backendRecent = '';
let isStopping = false;
let stoppingPromise = null;
let quitAfterStop = false;

/* ------------------------------ 日志 ------------------------------ */

/** 递归创建目录，失败时抛出异常。 */
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 尝试创建并验证目录可写。 */
function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 日志文件超过上限时轮转为 .1（只保留一份）。 */
function rotateIfNeeded(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size <= MAX_LOG_BYTES) return;
    const backup = `${file}.1`;
    try {
      fs.rmSync(backup, { force: true });
    } catch {
      // 旧备份删除失败不影响后续写入
    }
    fs.renameSync(file, backup);
  } catch {
    // 文件不存在时无需轮转
  }
}

/** 原文追加写日志，写入失败时静默忽略。 */
function appendRawLog(file, text) {
  if (!file) return;
  try {
    rotateIfNeeded(file);
    fs.appendFileSync(file, text, 'utf8');
  } catch {
    // 日志写入失败不影响主流程
  }
}

/** 带时间戳追加壳日志。 */
function appendAppLog(message) {
  if (!appLogPath) return;
  appendRawLog(appLogPath, `[${new Date().toISOString()}] ${message}\n`);
}

/* ---------------------------- 数据目录 ---------------------------- */

/**
 * 解析数据目录：
 * 1. 显式环境变量 TREE_THINKING_DATA_DIR；
 * 2. 便携版可执行文件所在目录下的 data（必须可写）；
 * 3. 回落 userData（%APPDATA%\TreeThinking）。
 */
function resolveDataDir() {
  const envDir = (process.env.TREE_THINKING_DATA_DIR || '').trim();
  if (envDir) {
    return path.resolve(envDir);
  }

  const portableRoot = (process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
  if (portableRoot) {
    const candidate = path.join(portableRoot, 'data');
    if (isWritableDir(candidate)) {
      return candidate;
    }
    console.warn(`[TreeThinking] 便携数据目录不可写，回退用户数据目录：${candidate}`);
  }

  return app.getPath('userData');
}

/** 初始化数据目录与日志路径。 */
function initLogging() {
  dataDir = resolveDataDir();
  for (const name of ['logs', 'uploads', 'saves']) {
    ensureDir(path.join(dataDir, name));
  }
  appLogPath = path.join(dataDir, 'logs', 'app.log');
  backendLogPath = path.join(dataDir, 'logs', 'backend.log');
  appendAppLog(`应用启动，数据目录=${dataDir}`);
}

/* ---------------------------- 后端启动 ---------------------------- */

/** 打包态取 extraResources 下的后端，开发态取 venv 里的 Python。 */
function resolveBackendCommand() {
  if (IS_PACKAGED) {
    const executable = path.join(
      process.resourcesPath,
      'backend',
      process.platform === 'win32' ? 'tree-thinking-backend.exe' : 'tree-thinking-backend',
    );
    return { command: executable, args: [], cwd: path.dirname(executable) };
  }

  const python = path.join(
    PROJECT_ROOT,
    'backend',
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  return {
    command: python,
    args: ['-m', 'app.desktop'],
    cwd: path.join(PROJECT_ROOT, 'backend'),
  };
}

/** 前端静态目录：打包态在 resources/frontend/dist，开发态用仓库内构建产物。 */
function resolveStaticDir() {
  return IS_PACKAGED
    ? path.join(process.resourcesPath, 'frontend', 'dist')
    : path.join(PROJECT_ROOT, 'frontend', 'dist');
}

/**
 * 启动后端并等待 stdout 输出 TT_PORT。
 * @returns {Promise<number>} 后端监听端口
 */
function startBackend() {
  return new Promise((resolve, reject) => {
    const staticDir = resolveStaticDir();
    if (!fs.existsSync(staticDir)) {
      reject(
        new Error(
          `前端构建产物不存在：${staticDir}\n请先在 frontend 目录执行 npm run build。`,
        ),
      );
      return;
    }

    const { command, args, cwd } = resolveBackendCommand();
    if (!fs.existsSync(command)) {
      reject(new Error(`后端可执行文件不存在：${command}`));
      return;
    }

    shutdownToken = crypto.randomBytes(32).toString('hex');
    const env = {
      ...process.env,
      APP_MODE: 'local',
      SERVE_FRONTEND: '1',
      STATIC_DIR: staticDir,
      TREE_THINKING_DATA_DIR: dataDir,
      TT_SHUTDOWN_TOKEN: shutdownToken,
      PYTHONUNBUFFERED: '1',
    };

    appendAppLog(`启动后端：${command} ${args.join(' ')} (cwd=${cwd})`);
    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    backendProcess = child;

    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('等待后端输出 TT_PORT 超时（30 秒）'));
    }, 30000);

    const handleChunk = (chunk) => {
      const text = chunk.toString();
      appendRawLog(backendLogPath, text);
      backendRecent = (backendRecent + text).slice(-4000);

      if (settled) return;
      const match = /TT_PORT=(\d+)/.exec(text);
      if (!match) return;
      settled = true;
      clearTimeout(timeout);
      backendPort = Number(match[1]);
      appendAppLog(`后端已监听端口 ${backendPort}`);
      resolve(backendPort);
    };

    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);

    child.on('error', (error) => {
      appendAppLog(`后端进程错误：${error.message}`);
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });

    child.on('exit', (code, signal) => {
      appendAppLog(`后端进程退出：code=${code} signal=${signal}`);
      backendProcess = null;
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`后端进程提前退出（code=${code}）`));
        return;
      }
      if (!isStopping) {
        handleBackendCrash(code, signal);
      }
    });
  });
}

/** 请求 /health，返回是否 200。 */
function requestHealth(port) {
  return new Promise((resolve) => {
    const request = http.get(
      { host: '127.0.0.1', port, path: '/health', timeout: 2000 },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.on('error', () => resolve(false));
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
  });
}

/** 轮询 /health，直到成功或超时。 */
async function waitForHealth(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await requestHealth(port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/* ------------------------------ 窗口 ------------------------------ */

/** 启动加载窗：无边框、置顶，先于后端与主窗口显示。 */
const SPLASH_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    background: #08090c; color: #e6e8eb;
    font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
    user-select: none; -webkit-app-region: drag;
  }
  .logo { font-size: 20px; font-weight: 600; color: #5eead4; }
  .subtitle { margin-top: 6px; font-size: 12px; color: #8b9099; }
  .spinner {
    width: 26px; height: 26px; margin-top: 22px;
    border: 2px solid rgba(94, 234, 212, 0.2);
    border-top-color: #5eead4;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  .status { margin-top: 14px; font-size: 13px; color: #c7cbd1; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
  <div class="logo">Tree Thinking</div>
  <div class="subtitle">树状对话画布</div>
  <div class="spinner"></div>
  <div class="status">正在启动，请稍候…</div>
</body>
</html>`;

/** 创建并立即显示启动加载窗。 */
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 360,
    height: 240,
    center: true,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    closable: false,
    alwaysOnTop: true,
    show: true,
    backgroundColor: '#08090c',
    title: 'Tree Thinking',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SPLASH_HTML)}`);
  splashWindow.on('closed', () => {
    splashWindow = null;
  });
}

/** 主窗口就绪或启动失败时关闭加载窗。 */
function closeSplashWindow() {
  if (!splashWindow) return;
  splashWindow.destroy();
  splashWindow = null;
}

/** 创建主窗口并绑定导航/外链/下载/崩溃处理。 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#08090c',
    show: false,
    title: '树状对话',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      devTools: !IS_PACKAGED,
    },
  });

  mainWindow.once('ready-to-show', () => {
    // 主界面已经可以显示，先关闭加载窗再显示主窗口
    closeSplashWindow();
    if (mainWindow) mainWindow.show();
    // 主窗口可见后再检查更新，避免弹窗盖住启动画面
    updater.checkOnStartup().catch((error) => {
      appendAppLog(`检查更新异常：${error.message}`);
    });
  });

  // 新窗口请求：外链交给系统浏览器，其余一律拒绝
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) {
      shell.openExternal(url).catch((error) => {
        appendAppLog(`打开外部链接失败：${url} ${error.message}`);
      });
    }
    return { action: 'deny' };
  });

  // 页面内跳转：只允许本机后端地址，其它 http/https 用系统浏览器打开
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      return;
    }
    const sameOrigin =
      target.hostname === '127.0.0.1' && target.port === String(backendPort);
    if (sameOrigin) return;
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      event.preventDefault();
      shell.openExternal(url).catch((error) => {
        appendAppLog(`打开外部链接失败：${url} ${error.message}`);
      });
    }
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    appendAppLog(
      `渲染进程退出：reason=${details.reason} exitCode=${details.exitCode}`,
    );
    dialog.showErrorBox(
      '界面进程已退出',
      `原因：${details.reason}（exitCode=${details.exitCode}）\n日志目录：${path.join(dataDir, 'logs')}`,
    );
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(`http://127.0.0.1:${backendPort}/`);
}

/** 下载统一走系统保存对话框，取消则中止。 */
function setupDownloads() {
  session.defaultSession.on('will-download', (event, item) => {
    const options = { defaultPath: item.getFilename() };
    const savePath = mainWindow
      ? dialog.showSaveDialogSync(mainWindow, options)
      : dialog.showSaveDialogSync(options);
    if (!savePath) {
      item.cancel();
      return;
    }
    item.setSavePath(savePath);
  });
}

/* ------------------------------ 菜单 ------------------------------ */

/** 构建最小菜单：File / Edit / View（macOS 额外加应用菜单）。 */
function createMenu() {
  const isMac = process.platform === 'darwin';
  const template = [];

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }],
    });
  }

  template.push({
    label: 'File',
    submenu: [
      {
        label: 'Open Data Folder',
        click: () => {
          shell.openPath(dataDir);
        },
      },
      { type: 'separator' },
      isMac ? { role: 'close' } : { label: 'Exit', click: () => app.quit() },
    ],
  });

  template.push({
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  });

  const viewSubmenu = [{ role: 'reload' }];
  if (!IS_PACKAGED) {
    viewSubmenu.push({ role: 'toggleDevTools' });
  }
  template.push({ label: 'View', submenu: viewSubmenu });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------ 退出 ------------------------------ */

/** 调用后端关闭接口；失败时抛出。 */
function requestShutdown(port, token) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/desktop/shutdown',
        method: 'POST',
        headers: { 'X-Shutdown-Token': token, 'Content-Length': 0 },
        timeout: 2000,
      },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('关闭接口超时')));
    request.end();
  });
}

/** 在给定时间内等待 Promise 完成，超时返回 false。 */
function waitForExit(promise, timeoutMs) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}

/**
 * 停止后端：先请求关闭接口，再 kill，最后 Windows 下 taskkill 兜底。
 * 调用后置空进程引用。
 */
async function stopBackend() {
  const child = backendProcess;
  if (!child) return;

  isStopping = true;
  appendAppLog('正在停止后端…');

  const exited = new Promise((resolve) => {
    child.once('exit', () => resolve(true));
  });

  if (backendPort > 0) {
    try {
      await requestShutdown(backendPort, shutdownToken);
    } catch (error) {
      appendAppLog(`关闭接口调用失败：${error.message}`);
    }
  }

  if (await waitForExit(exited, 3000)) {
    appendAppLog('后端已通过关闭接口退出');
    backendProcess = null;
    return;
  }

  try {
    child.kill();
  } catch (error) {
    appendAppLog(`kill 后端失败：${error.message}`);
  }
  if (await waitForExit(exited, 2000)) {
    appendAppLog('后端已被 kill 终止');
    backendProcess = null;
    return;
  }

  if (process.platform === 'win32') {
    appendAppLog('后端未退出，使用 taskkill 强制结束');
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
      });
    } catch (error) {
      appendAppLog(`taskkill 失败：${error.message}`);
    }
  }

  backendProcess = null;
}

/** 自动更新前：停掉后端并解除 before-quit 拦截，允许进程退出以便替换文件。 */
async function prepareForInstall() {
  quitAfterStop = true;
  if (!stoppingPromise) {
    stoppingPromise = stopBackend();
  }
  await stoppingPromise;
}

/** 后端意外退出：提示用户并关闭应用。 */
function handleBackendCrash(code, signal) {
  const message = `后端进程意外退出（code=${code}, signal=${signal}）`;
  appendAppLog(message);
  dialog.showErrorBox(
    '后端已退出',
    `${message}\n\n日志：${backendLogPath}\n\n最近输出：\n${backendRecent || '(无)'}\n\n应用即将关闭。`,
  );
  app.quit();
}

/** before-quit：先停后端，完成后再真正退出。 */
function onBeforeQuit(event) {
  if (quitAfterStop) return;
  event.preventDefault();
  if (stoppingPromise) return;

  stoppingPromise = stopBackend().finally(() => {
    quitAfterStop = true;
    app.quit();
  });
}

/* ------------------------------ 启动 ------------------------------ */

/** 应用入口：先显示加载窗，再初始化日志、启动后端、等待健康检查、创建窗口。 */
async function start() {
  // 先让用户看到「正在启动」，再开始初始化与拉起后端
  createSplashWindow();

  try {
    initLogging();
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    closeSplashWindow();
    dialog.showErrorBox('数据目录不可用', message);
    app.exit(1);
    return;
  }

  updater.init({
    dataDir,
    log: appendAppLog,
    getMainWindow: () => mainWindow,
    prepareForInstall,
  });

  ipcMain.handle('tt:app-version', () => app.getVersion());
  ipcMain.handle('tt:update-check', () => updater.checkManually());

  try {
    const port = await startBackend();
    if (!(await waitForHealth(port))) {
      throw new Error('后端健康检查失败：/health 未在 30 秒内返回 200');
    }

    setupDownloads();
    createMenu();
    createWindow();
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    appendAppLog(`启动失败：${message}`);
    closeSplashWindow();
    dialog.showErrorBox(
      'Tree Thinking 启动失败',
      `${message}\n\n日志目录：${path.join(dataDir, 'logs')}\n\n最近输出：\n${backendRecent || '(无)'}`,
    );
    await stopBackend();
    app.exit(1);
  }
}

/* --------------------------- 单实例与事件 --------------------------- */

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', onBeforeQuit);

  process.on('uncaughtException', (error) => {
    const message = error && error.stack ? error.stack : String(error);
    appendAppLog(`未捕获异常：${message}`);
    try {
      dialog.showErrorBox('Tree Thinking 发生异常', message);
    } catch {
      // 弹窗失败时至少已写入日志
    }
  });

  app.whenReady().then(start);
}
