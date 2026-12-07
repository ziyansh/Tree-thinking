// 预加载脚本：只向页面暴露最小标记，不开放任何 Node 能力。
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('treeThinking', { isDesktop: true });
