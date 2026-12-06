/**
 * 查看附件会打开新标签，浏览器随之让输入框失焦。
 * 这里记录最近一次「查看附件」的时间，输入框据此忽略这次失焦，
 * 避免自定义方向收起、分支输入条关闭或提问抽屉退出编辑。
 */
const SUPPRESS_MS = 1000
let lastViewAt = 0

/** 在按下附件链接时调用：焦点变化发生在 mousedown，早于 click */
export function markAttachmentView(): void {
  lastViewAt = Date.now()
}

/** 当前失焦是否由查看附件导致（时间窗内有效） */
export function isAttachmentViewBlur(): boolean {
  return Date.now() - lastViewAt < SUPPRESS_MS
}
