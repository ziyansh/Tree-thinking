'use strict';

/*
 * 自动更新：请求 GitHub 最新 Release，安装版下载并校验 MSI 后交给 msiexec 升级，便携版跳转发布页。
 * 仅在打包态启用；启动检查按 24 小时节流，同一版本被用户跳过后不再提示。
 */

const { app, BrowserWindow, dialog, net, shell } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = 'ziyansh/Tree-thinking';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
// 启动检查的最小间隔：24 小时
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;
const UPDATE_TEMP_DIR = path.join(os.tmpdir(), 'TreeThinking-update');
const RESULT_FILE_NAME = 'result.txt';

let ctx = null;
let updating = false;

/* ------------------------------ 基础工具 ------------------------------ */

/** 是否为便携版：便携启动器会设置 PORTABLE_EXECUTABLE_DIR */
function isPortable() {
  return Boolean((process.env.PORTABLE_EXECUTABLE_DIR || '').trim());
}

/** 解析版本号，支持 v 前缀与 prerelease 后缀；无法解析时返回 null */
function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(value || '').trim());
  if (!match) return null;
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] || '',
  };
}

/** 比较两个版本号：a > b 返回 1，相等返回 0，a < b 返回 -1 */
function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (left.parts[i] !== right.parts[i]) {
      return left.parts[i] > right.parts[i] ? 1 : -1;
    }
  }
  // 正式版高于同号预发布版
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease > right.prerelease ? 1 : -1;
}

/** 读取更新状态文件（最后检查时间、被跳过的版本） */
function readState() {
  try {
    const raw = fs.readFileSync(path.join(ctx.dataDir, 'updates.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      lastCheckAt: Number(parsed.lastCheckAt) || 0,
      skippedVersion: typeof parsed.skippedVersion === 'string' ? parsed.skippedVersion : '',
    };
  } catch {
    return { lastCheckAt: 0, skippedVersion: '' };
  }
}

/** 写入更新状态文件，失败时忽略 */
function writeState(state) {
  try {
    fs.mkdirSync(ctx.dataDir, { recursive: true });
    fs.writeFileSync(path.join(ctx.dataDir, 'updates.json'), JSON.stringify(state), 'utf8');
  } catch (error) {
    ctx.log(`写入更新状态失败：${error.message}`);
  }
}

/** 带超时的 GET，返回响应体字符串 */
function httpGetText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (handler, value) => {
      if (settled) return;
      settled = true;
      handler(value);
    };

    const request = net.request({ method: 'GET', url, redirect: 'follow' });
    request.setHeader('Accept', 'application/vnd.github+json');
    request.setHeader('User-Agent', `TreeThinking/${app.getVersion()}`);

    const timer = setTimeout(() => {
      request.abort();
      finish(reject, new Error('请求超时'));
    }, timeoutMs);

    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        clearTimeout(timer);
        finish(reject, new Error(`HTTP ${response.statusCode}`));
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        clearTimeout(timer);
        finish(resolve, Buffer.concat(chunks).toString('utf8'));
      });
      response.on('error', (error) => {
        clearTimeout(timer);
        finish(reject, error);
      });
    });

    request.on('error', (error) => {
      clearTimeout(timer);
      finish(reject, error);
    });

    request.end();
  });
}

/** 下载文件到本地并回调进度 */
function downloadFile(url, targetPath, onProgress) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (handler, value) => {
      if (settled) return;
      settled = true;
      handler(value);
    };

    const request = net.request({ method: 'GET', url, redirect: 'follow' });
    request.setHeader('User-Agent', `TreeThinking/${app.getVersion()}`);

    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        finish(reject, new Error(`下载失败：HTTP ${response.statusCode}`));
        return;
      }
      const total = Number(response.headers['content-length'] || 0);
      let received = 0;
      const file = fs.createWriteStream(targetPath);
      response.on('data', (chunk) => {
        received += chunk.length;
        if (onProgress) onProgress(received, total);
      });
      response.pipe(file);
      file.on('finish', () => file.close(() => finish(resolve, received)));
      file.on('error', (error) => finish(reject, error));
      response.on('error', (error) => {
        file.destroy();
        finish(reject, error);
      });
    });

    request.on('error', (error) => finish(reject, error));
    request.end();
  });
}

/** 计算文件 SHA256 */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

/** 从 SHA256SUMS.txt 中取出指定文件名的哈希 */
function pickSum(sumsText, fileName) {
  for (const line of String(sumsText || '').split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match && match[2].trim() === fileName) return match[1].toLowerCase();
  }
  return '';
}

/* ---------------------------- 版本检查 ---------------------------- */

/**
 * 拉取最新 Release 信息。
 * 版本号取 tag 与资产文件名中的最大版本：发布流程偶尔会出现 tag 落后于资产名的情况。
 * @returns {Promise<{version:string, pageUrl:string, assets:Array<{name:string,url:string,digest:string}>}|null>}
 */
async function fetchLatestRelease() {
  const text = await httpGetText(RELEASES_API, REQUEST_TIMEOUT_MS);
  const data = JSON.parse(text);
  const tag = typeof data.tag_name === 'string' ? data.tag_name : '';
  const parsed = parseVersion(tag);
  // 只认正式版：跳过 GitHub 标记的 prerelease 与带后缀的 tag
  if (!parsed || parsed.prerelease || data.prerelease === true) return null;

  const assets = Array.isArray(data.assets)
    ? data.assets
        .filter((item) => item && typeof item.name === 'string' && typeof item.browser_download_url === 'string')
        .map((item) => ({
          name: item.name,
          url: item.browser_download_url,
          digest: typeof item.digest === 'string' ? item.digest : '',
        }))
    : [];

  let version = tag.replace(/^v/i, '');
  for (const asset of assets) {
    const match = /^TreeThinking-(\d+\.\d+\.\d+)-x64\.(?:msi|exe|zip)$/i.exec(asset.name);
    if (match && compareVersions(match[1], version) > 0) version = match[1];
  }

  return {
    version,
    pageUrl: typeof data.html_url === 'string' ? data.html_url : RELEASES_PAGE,
    assets,
  };
}

/* ---------------------------- 升级窗口 ---------------------------- */

const PROGRESS_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    background: #08090c; color: #e6e8eb; padding: 0 32px;
    font-family: "Segoe UI", "Microsoft YaHei", sans-serif; user-select: none;
    -webkit-app-region: drag;
  }
  .logo { font-size: 20px; font-weight: 600; color: #5eead4; }
  .subtitle { margin-top: 6px; font-size: 12px; color: #8b9099; }
  .track { width: 100%; height: 6px; margin-top: 24px; border-radius: 3px; background: rgba(94, 234, 212, 0.16); overflow: hidden; }
  .bar { width: 0%; height: 100%; border-radius: 3px; background: #5eead4; transition: width 0.2s ease; }
  .status { margin-top: 14px; font-size: 13px; color: #c7cbd1; text-align: center; min-height: 18px; }
</style>
</head>
<body>
  <div class="logo">Tree Thinking</div>
  <div class="subtitle" id="subtitle">正在更新</div>
  <div class="track"><div class="bar" id="bar"></div></div>
  <div class="status" id="status">准备中…</div>
<script>
  window.ttSetState = function (percent, text) {
    var bar = document.getElementById('bar');
    var status = document.getElementById('status');
    if (typeof percent === 'number' && percent >= 0) {
      bar.style.width = Math.max(0, Math.min(1, percent)) * 100 + '%';
    } else {
      bar.style.width = '100%';
    }
    if (typeof text === 'string' && text) status.textContent = text;
  };
</script>
</body>
</html>`;

/** 创建升级进度窗口 */
function createProgressWindow() {
  const win = new BrowserWindow({
    width: 420,
    height: 236,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    center: true,
    show: false,
    backgroundColor: '#08090c',
    title: 'Tree Thinking 更新',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PROGRESS_HTML)}`);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  return win;
}

/** 更新进度窗口内容 */
function setProgress(win, percent, text) {
  if (!win || win.isDestroyed()) return;
  const payload = `${Number(percent) || 0},${JSON.stringify(text || '')}`;
  win.webContents.executeJavaScript(`window.ttSetState(${payload})`).catch(() => {});
}

/* ---------------------------- 升级流程 ---------------------------- */

/** 便携版：交给浏览器打开发布页 */
function openReleasePage(pageUrl) {
  shell.openExternal(pageUrl || RELEASES_PAGE).catch((error) => {
    ctx.log(`打开发布页失败：${error.message}`);
  });
}

/**
 * 安装版：下载 MSI、校验 SHA256、交给 msiexec 完成升级并在结束后自动启动新版本。
 */
async function runInstalledUpdate(release, win) {
  const msiName = `TreeThinking-${release.version}-x64.msi`;
  const msiAsset = release.assets.find((item) => item.name === msiName);
  if (!msiAsset) {
    ctx.log(`发布资产缺少 ${msiName}，改为打开发布页`);
    if (win && !win.isDestroyed()) win.destroy();
    openReleasePage(release.pageUrl);
    return false;
  }

  fs.mkdirSync(UPDATE_TEMP_DIR, { recursive: true });
  const msiPath = path.join(UPDATE_TEMP_DIR, msiName);
  const resultPath = path.join(UPDATE_TEMP_DIR, RESULT_FILE_NAME);
  try {
    fs.rmSync(resultPath, { force: true });
  } catch {
    // 旧的升级结果文件删除失败不影响本次流程
  }

  setProgress(win, 0, '正在下载安装包…');
  await downloadFile(msiAsset.url, msiPath, (received, total) => {
    const percent = total > 0 ? received / total : -1;
    const size = total > 0 ? `${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB` : `${(received / 1048576).toFixed(1)} MB`;
    setProgress(win, percent, `正在下载安装包 ${size}`);
  });

  setProgress(win, 1, '正在校验安装包…');
  const expected = await resolveExpectedDigest(release, msiName, msiAsset);
  if (expected) {
    const actual = await sha256File(msiPath);
    if (actual !== expected) throw new Error('安装包 SHA256 校验不通过');
  } else {
    ctx.log('发布资产未提供 SHA256 摘要，跳过安装包校验');
  }

  setProgress(win, 1, '正在安装，应用将自动重启…');
  // 停止后端并关闭窗口，随后交给 Windows 安装程序接管（文件占用会失败）
  await ctx.prepareForInstall();
  startInstaller(msiPath, resultPath);
  app.quit();
  return true;
}

/**
 * 取安装包的期望 SHA256：优先用 GitHub 资产摘要，其次用发布里的 SHA256SUMS.txt。
 * @returns {Promise<string>} 无可用摘要时返回空字符串
 */
async function resolveExpectedDigest(release, msiName, msiAsset) {
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(msiAsset.digest || '');
  if (digest) return digest[1].toLowerCase();

  const sumsAsset = release.assets.find((item) => item.name === 'SHA256SUMS.txt');
  if (!sumsAsset) return '';
  try {
    const sumsText = await httpGetText(sumsAsset.url, REQUEST_TIMEOUT_MS);
    return pickSum(sumsText, msiName);
  } catch (error) {
    ctx.log(`读取 SHA256SUMS.txt 失败：${error.message}`);
    return '';
  }
}

/** 用分离的 cmd 脚本串起「等待安装完成 -> 清理安装包 -> 启动新版本」 */
function startInstaller(msiPath, resultPath) {
  const installDir = path.dirname(process.execPath);
  const exePath = process.execPath;
  const scriptPath = path.join(UPDATE_TEMP_DIR, 'install.cmd');
  const logPath = path.join(UPDATE_TEMP_DIR, 'install.log');
  const script = [
    '@echo off',
    `start /wait "" msiexec.exe /i "${msiPath}" /qb! /norestart /l*v "${logPath}" APPLICATIONFOLDER="${installDir}"`,
    `> "${resultPath}" echo %ERRORLEVEL%`,
    `del /q "${msiPath}"`,
    `start "" "${exePath}"`,
    'del /q "%~f0"',
    '',
  ].join('\r\n');
  fs.writeFileSync(scriptPath, script, 'utf8');
  ctx.log(`启动安装程序：${msiPath}（安装目录 ${installDir}）`);
  spawn('cmd.exe', ['/c', scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

/** 上一次静默升级的失败结果：启动时读一次并提示 */
function reportPreviousInstallResult() {
  const resultPath = path.join(UPDATE_TEMP_DIR, RESULT_FILE_NAME);
  let code = '';
  try {
    code = fs.readFileSync(resultPath, 'utf8').trim();
  } catch {
    return;
  }
  try {
    fs.rmSync(resultPath, { force: true });
  } catch {
    // 结果文件清理失败忽略
  }
  if (!code || code === '0' || code === '3010') return;
  ctx.log(`上次自动更新未完成，msiexec 返回 ${code}`);
  dialog
    .showMessageBox({
      type: 'warning',
      buttons: ['打开下载页', '关闭'],
      defaultId: 0,
      cancelId: 1,
      title: '更新未完成',
      message: '上次自动更新没有完成',
      detail: `安装程序返回代码 ${code}。可手动下载最新版本覆盖安装，用户数据不会丢失。`,
    })
    .then(({ response }) => {
      if (response === 0) openReleasePage(RELEASES_PAGE);
    })
    .catch(() => {});
}

/* ---------------------------- 用户交互 ---------------------------- */

/**
 * 询问用户是否升级。
 * @param {object} release
 * @param {boolean} manual 手动检查时不提供「跳过此版本」
 */
async function promptUpdate(release, manual) {
  const portable = isPortable();
  // 手动检查不提供「跳过此版本」；自动提示时两种形态都可以跳过
  const buttons = manual ? ['立即更新', '稍后'] : ['立即更新', '稍后', '跳过此版本'];
  const detail = portable
    ? '将用浏览器打开 GitHub 发布页，下载新的便携版覆盖当前文件即可；用户数据保存在 exe 同级的 data 目录，不受影响。'
    : '将下载并安装新版本，安装完成后应用会自动重启；用户数据与画布不受影响。';
  const options = {
    type: 'info',
    buttons,
    defaultId: 0,
    cancelId: 1,
    title: '发现新版本',
    message: `发现新版本 ${release.version}`,
    detail: `当前版本 ${app.getVersion()}。${detail}`,
  };
  const parent = ctx.getMainWindow();
  const { response } =
    parent && !parent.isDestroyed()
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);

  if (response !== 0) {
    if (response === 2) {
      writeState({ ...readState(), skippedVersion: release.version });
    }
    return { started: false, skipped: response === 2 };
  }

  if (portable) {
    openReleasePage(release.pageUrl);
    return { started: false, opened: true };
  }

  updating = true;
  const win = createProgressWindow();
  try {
    const installing = await runInstalledUpdate(release, win);
    if (!installing) {
      // 发布资产不完整：已经改为打开发布页，不需要继续占用更新状态
      updating = false;
      return { started: false, opened: true };
    }
    return { started: true };
  } catch (error) {
    ctx.log(`更新失败：${error.message}`);
    if (win && !win.isDestroyed()) win.destroy();
    updating = false;
    dialog.showErrorBox('更新失败', `${error.message}\n\n可手动下载最新版本：${RELEASES_PAGE}`);
    return { started: false, error: error.message };
  }
}

/* ---------------------------- 对外接口 ---------------------------- */

/**
 * 初始化更新模块。
 * @param {object} options
 * @param {string} options.dataDir 数据目录
 * @param {(message: string) => void} options.log 日志写入
 * @param {() => import('electron').BrowserWindow|null} options.getMainWindow 主窗口
 * @param {() => Promise<void>} options.prepareForInstall 停后端并允许退出
 */
function init(options) {
  ctx = options;
}

/** 启动时检查：24 小时节流、失败静默、跳过该版本后不再提示 */
async function checkOnStartup() {
  if (!ctx || !app.isPackaged) return;
  // 先补报上一次静默升级的结果，再决定是否检查新版本
  reportPreviousInstallResult();
  const state = readState();
  if (Date.now() - state.lastCheckAt < CHECK_INTERVAL_MS) return;

  let release = null;
  try {
    release = await fetchLatestRelease();
  } catch (error) {
    ctx.log(`检查更新失败：${error.message}`);
    return;
  }
  if (!release) return;

  writeState({ ...state, lastCheckAt: Date.now() });
  ctx.log(`检查更新：最新 ${release.version}，本地 ${app.getVersion()}`);
  if (compareVersions(release.version, app.getVersion()) <= 0) return;
  if (state.skippedVersion === release.version) return;
  await promptUpdate(release, false);
}

/**
 * 手动检查：忽略节流与跳过记录，结果直接反馈给调用方。
 * @returns {Promise<{ok:boolean, status:'latest'|'available'|'failed'|'busy', version?:string, message:string}>}
 */
async function checkManually() {
  if (!ctx || !app.isPackaged) {
    return { ok: false, status: 'failed', message: '开发态不支持检查更新' };
  }
  if (updating) {
    return { ok: false, status: 'busy', message: '正在更新中' };
  }

  let release = null;
  try {
    release = await fetchLatestRelease();
  } catch (error) {
    ctx.log(`手动检查更新失败：${error.message}`);
    return { ok: false, status: 'failed', message: '检查失败，请检查网络后重试' };
  }
  if (!release) {
    return { ok: false, status: 'failed', message: '未找到可用的正式版本' };
  }

  writeState({ ...readState(), lastCheckAt: Date.now() });
  if (compareVersions(release.version, app.getVersion()) <= 0) {
    return { ok: true, status: 'latest', version: app.getVersion(), message: `已是最新版本 ${app.getVersion()}` };
  }

  const result = await promptUpdate(release, true);
  return {
    ok: true,
    status: 'available',
    version: release.version,
    message: result.started ? `正在更新到 ${release.version}` : `发现新版本 ${release.version}`,
  };
}

module.exports = { init, checkOnStartup, checkManually };
