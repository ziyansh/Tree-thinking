// 预加载脚本：只向页面暴露最小能力，不开放任意 Node 调用。
const { contextBridge, webUtils } = require('electron');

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
});
