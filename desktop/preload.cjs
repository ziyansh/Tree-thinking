// 预加载脚本：只向页面暴露最小能力，不开放任意 Node 调用。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('treeThinking', {
  isDesktop: true,
  // 把浏览器 File 对象解析成真实文件路径；链接附件只保存该路径，不复制文件本体
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  // 应用版本号（取自安装包版本）
  getVersion: () => ipcRenderer.invoke('tt:app-version'),
  // 手动检查更新：结果由主进程弹窗处理，这里只返回状态文案
  checkUpdate: () => ipcRenderer.invoke('tt:update-check'),
});
