/** 桌面端桥接：preload 只暴露最小能力，不在浏览器环境存在 */

interface TreeThinkingBridge {
  isDesktop?: boolean
  /** 把浏览器 File 解析为真实磁盘路径；失败返回空字符串 */
  getPathForFile?: (file: File) => string
  /** 应用版本号 */
  getVersion?: () => Promise<string>
  /** 手动检查更新；弹窗由主进程处理 */
  checkUpdate?: () => Promise<UpdateCheckResult>
}

/** 手动检查更新的结果 */
export interface UpdateCheckResult {
  ok: boolean
  status: 'latest' | 'available' | 'failed' | 'busy'
  version?: string
  message: string
}

declare global {
  interface Window {
    treeThinking?: TreeThinkingBridge
  }
}

/** 是否运行在桌面 App 中 */
export function isDesktopApp(): boolean {
  return window.treeThinking?.isDesktop === true
}

/** 取得桌面端本地文件的真实路径；浏览器环境或失败时返回 null */
export function desktopFilePath(file: File): string | null {
  const bridge = window.treeThinking
  if (!bridge?.isDesktop || !bridge.getPathForFile) return null
  try {
    const path = bridge.getPathForFile(file)
    return path || null
  } catch {
    return null
  }
}

/** 取得桌面端应用版本号；浏览器环境或失败时返回 null */
export async function desktopAppVersion(): Promise<string | null> {
  const bridge = window.treeThinking
  if (!bridge?.isDesktop || !bridge.getVersion) return null
  try {
    return (await bridge.getVersion()) || null
  } catch {
    return null
  }
}

/** 手动检查更新；浏览器环境或失败时返回 null */
export async function checkDesktopUpdate(): Promise<UpdateCheckResult | null> {
  const bridge = window.treeThinking
  if (!bridge?.isDesktop || !bridge.checkUpdate) return null
  try {
    return await bridge.checkUpdate()
  } catch {
    return null
  }
}
