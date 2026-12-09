/** 作为纯文本读取的扩展名白名单（与后端 attachments.TEXT_EXTENSIONS 保持一致） */
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.csv', '.log',
  '.py', '.js', '.ts', '.tsx', '.jsx', '.html', '.css', '.xml',
  '.yaml', '.yml', '.toml', '.ini', '.sql', '.java', '.c', '.cpp',
  '.h', '.go', '.rs', '.sh', '.bat', '.ps1',
])

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot).toLowerCase()
}

/** 是否为纯文本文件：MIME 为 text/* 或命中扩展名白名单 */
export function isPlainTextFile(file: File): boolean {
  return file.type.startsWith('text/') || TEXT_EXTENSIONS.has(extensionOf(file.name))
}

/**
 * 读取纯文本文件内容，供附件卡片直接展示正文而不是上传成通用附件。
 * 非纯文本文件返回 null；Markdown 文件返回 markdown=true，用于自动开启渲染。
 */
export async function readPlainTextFile(
  file: File,
): Promise<{ content: string; markdown: boolean } | null> {
  if (!isPlainTextFile(file)) return null
  const content = await file.text()
  const extension = extensionOf(file.name)
  return { content, markdown: extension === '.md' || extension === '.markdown' }
}
