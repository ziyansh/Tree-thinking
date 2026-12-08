import { useCallback, useRef, useState } from 'react'
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { api } from '../api/client'
import type { ArkModelInfo, AttachmentDTO } from '../api/types'
import { useGraphStore } from '../store/graphStore'
import { markAttachmentView } from '../lib/attachmentView'

/** 单节点附件数量上限，与后端保持一致 */
const MAX_FILES = 10

export interface AttachmentUploads {
  /** 已上传成功的附件 */
  items: AttachmentDTO[]
  /** 是否仍有文件在上传 */
  uploading: boolean
  addFiles: (files: File[]) => Promise<void>
  remove: (id: string) => void
  clear: () => void
}

/** 本地维护待提交的附件列表：负责大小/数量校验、逐个上传与失败提示 */
export function useAttachmentUploads(initialItems: AttachmentDTO[] = []): AttachmentUploads {
  const [items, setItems] = useState<AttachmentDTO[]>(initialItems)
  const [uploading, setUploading] = useState(false)
  /** 与 items 同步的引用，保证连续调用 addFiles 时数量判断基于最新列表 */
  const itemsRef = useRef<AttachmentDTO[]>(initialItems)
  /** 进行中的上传数量，并发上传时用计数器避免提前解除上传态 */
  const pendingRef = useRef(0)

  const syncItems = useCallback((next: AttachmentDTO[]) => {
    itemsRef.current = next
    setItems(next)
  }, [])

  const addFiles = useCallback(
    async (files: File[]) => {
      // 设置关闭时只本地保存，提交提问时才调用 Files API 解析
      const autoParse = useGraphStore.getState().preferences.autoParseAttachments
      // 单文件上限由后端配置（MB，1024 进制）
      const maxMb = useGraphStore.getState().preferences.maxUploadMb || 20
      const maxBytes = maxMb * 1024 * 1024
      const room = MAX_FILES - itemsRef.current.length
      if (room <= 0) {
        window.alert(`最多只能添加 ${MAX_FILES} 个附件`)
        return
      }

      // 先按大小过滤，超限的文件直接跳过并提示
      const accepted: File[] = []
      for (const file of files) {
        if (file.size > maxBytes) {
          window.alert(`「${file.name}」超过 ${maxMb}MB，已跳过`)
          continue
        }
        accepted.push(file)
      }
      if (accepted.length === 0) return
      if (accepted.length > room) {
        window.alert(`最多只能添加 ${MAX_FILES} 个附件，已忽略多出的文件`)
        accepted.length = room
      }

      pendingRef.current += accepted.length
      setUploading(true)
      for (const file of accepted) {
        try {
          const attachment = await api.uploadAttachment(file, { parse: autoParse })
          syncItems([...itemsRef.current, attachment])
        } catch (err) {
          window.alert(
            `上传附件「${file.name}」失败：${err instanceof Error ? err.message : '未知错误'}`,
          )
        } finally {
          pendingRef.current -= 1
          if (pendingRef.current <= 0) setUploading(false)
        }
      }
    },
    [syncItems],
  )

  const remove = useCallback(
    (id: string) => syncItems(itemsRef.current.filter((item) => item.id !== id)),
    [syncItems],
  )

  const clear = useCallback(() => syncItems([]), [syncItems])

  return { items, uploading, addFiles, remove, clear }
}

/** 附件大小文案：小于 10 的值保留一位小数，其余取整，与官方 demo 一致 */
function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** 附件扩展名：优先取元数据，缺失时从文件名推导；统一大写且不带点 */
function attachmentExt(attachment: AttachmentDTO): string {
  const dot = attachment.name.lastIndexOf('.')
  const raw = attachment.ext || (dot > 0 ? attachment.name.slice(dot) : '')
  return raw.replace(/^\./, '').toUpperCase()
}

/** 文件图标底色：按扩展名区分表格 / 演示文稿，其余按附件类型 */
function fileIconTone(kind: AttachmentDTO['kind'], ext: string): string {
  if (kind === 'pdf') return '#EE5138'
  if (['XLS', 'XLSX', 'CSV'].includes(ext)) return '#3FB67F'
  if (['PPT', 'PPTX'].includes(ext)) return '#FB8E34'
  if (kind === 'image' || kind === 'video') return '#8B76F6'
  if (kind === 'audio') return '#16B8A6'
  return '#418CFF'
}

/** 彩色文件图标：折角页 + 类型标记，参考 DeepSeek 官方 demo 的文件图标 */
function AttachmentFileIcon({
  kind,
  ext,
  small,
}: {
  kind: AttachmentDTO['kind']
  ext: string
  small?: boolean
}) {
  // 只给最常见的文档类型画文字标记，其余用线条 / 图形区分
  const label =
    kind === 'pdf'
      ? 'PDF'
      : ['XLS', 'XLSX', 'CSV'].includes(ext)
        ? ext.slice(0, 3)
        : ['PPT', 'PPTX'].includes(ext)
          ? 'PPT'
          : ''
  return (
    <svg
      viewBox="0 0 28 28"
      aria-hidden="true"
      className={`${small ? 'h-5 w-5' : 'h-7 w-7'} shrink-0`}
    >
      <path
        d="M6 0h9l9 9v15a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z"
        fill={fileIconTone(kind, ext)}
      />
      <path d="M15 0l9 9h-5a4 4 0 0 1-4-4V0Z" fill="#fff" fillOpacity=".55" />
      {label ? (
        <text x="12.5" y="20" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="#fff">
          {label}
        </text>
      ) : kind === 'video' ? (
        <path d="M11.5 13.5v8l7-4-7-4Z" fill="#fff" />
      ) : kind === 'audio' ? (
        <g fill="#fff" stroke="#fff" strokeWidth="1.4" strokeLinecap="round">
          <path d="M12 20.4a2 2 0 1 1-1.4-1.9V12l6.4-1.6v6" fill="none" />
          <circle cx="10" cy="20.4" r="2" stroke="none" />
          <circle cx="16.4" cy="17.4" r="2" stroke="none" />
        </g>
      ) : kind === 'image' ? (
        <g fill="#fff">
          <path d="M8.6 21.4l3.3-5.2a1 1 0 0 1 1.7 0l1.9 3 1.2-1.7a1 1 0 0 1 1.7 0l2 3.9H8.6Z" />
          <circle cx="11.2" cy="13" r="1.8" />
        </g>
      ) : (
        <g stroke="#fff" strokeWidth="1.4" strokeLinecap="round">
          <path d="M8 15h11" />
          <path d="M8 19h11" />
          <path d="M8 23h7" />
        </g>
      )}
    </svg>
  )
}

/** 在新窗口打开附件原始文件：PDF / 图片由浏览器直接预览，其它类型交给系统下载或打开 */
export function openAttachment(attachment: AttachmentDTO) {
  if (!attachment.url) return
  window.open(attachment.url, '_blank', 'noopener,noreferrer')
}

/**
 * PDF 页数提示：任一 PDF 超过 30 页或合计超过 30 页时提示费用风险，
 * 只读取附件列表，不额外请求后端。
 */
export function PdfPageWarning({ items }: { items: AttachmentDTO[] }) {
  const pages = items
    .filter((item) => item.kind === 'pdf' && typeof item.pageCount === 'number')
    .map((item) => item.pageCount as number)
  if (pages.length === 0) return null

  const total = pages.reduce((sum, value) => sum + value, 0)
  if (!pages.some((value) => value > 30) && total <= 30) return null

  // 页数特别多时优先提示上下文超限风险（比费用提示更直接）
  const oversized = pages.some((value) => value > 100) || total > 100

  return (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] text-danger">
      <AlertTriangle size={12} className="shrink-0" />
      {oversized ? 'pdf页数过多，可能超出模型上下文' : 'pdf页数过多，费用可能失控'}
    </span>
  )
}

/** 附件类型 → 需要的输入模态与提示文案；PDF 依靠视觉理解，共用 image 能力 */
const ARK_CAPABILITY_CHECKS: {
  kind: AttachmentDTO['kind']
  modality: string
  label: string
}[] = [
  { kind: 'image', modality: 'image', label: '不支持图片理解' },
  { kind: 'video', modality: 'video', label: '不支持视频理解' },
  { kind: 'audio', modality: 'audio', label: '不支持音频理解' },
  { kind: 'pdf', modality: 'image', label: '可能不支持 PDF 文档理解' },
]

/**
 * 火山方舟能力提示：当前模型缺少附件所需的输入模态时，
 * 在输入框底部工具栏提示「该模型不支持…理解」；找不到模型信息时不提示。
 */
export function ArkCapabilityWarning({
  items,
  model,
  models,
}: {
  items: AttachmentDTO[]
  model: string
  models: ArkModelInfo[]
}) {
  const provider = useGraphStore((state) => state.preferences.provider)
  if (provider !== 'ark' || items.length === 0) return null
  const info = models.find((item) => item.id === model)
  if (!info) return null

  const modalities = new Set(info.inputModalities)
  // 同一类型只保留一条，多种类型合并成一句提示
  const missing = ARK_CAPABILITY_CHECKS.filter(
    (check) => !modalities.has(check.modality) && items.some((item) => item.kind === check.kind),
  ).map((check) => check.label)
  if (missing.length === 0) return null

  return (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] text-danger">
      <AlertTriangle size={12} className="shrink-0" />
      该模型{missing.join(' / ')}
    </span>
  )
}

interface AttachmentChipsProps {
  items: AttachmentDTO[]
  onRemove?: (id: string) => void
  /** 紧凑模式：用于卡片左上角的附件条，缩略图更小 */
  compact?: boolean
  /** 点击 chip 时回调（附件条中用于在新窗口打开原始文件） */
  onOpen?: (attachment: AttachmentDTO) => void
}

/** 附件右上角移除按钮：悬停或键盘聚焦时显示 */
function AttachmentRemoveButton({ small, onRemove }: { small?: boolean; onRemove: () => void }) {
  return (
    <button
      type="button"
      title="移除附件"
      aria-label="移除附件"
      onClick={(event) => {
        event.stopPropagation()
        onRemove()
      }}
      className={[
        'absolute right-1 top-1 z-10 flex items-center justify-center rounded-full bg-black/55 text-white opacity-0 transition-opacity duration-150 hover:bg-black/75 group-hover/attach:opacity-100 focus-visible:opacity-100',
        small
          ? 'h-[calc(16px*var(--card-font-scale))] w-[calc(16px*var(--card-font-scale))]'
          : 'h-[calc(18px*var(--card-font-scale))] w-[calc(18px*var(--card-font-scale))]',
      ].join(' ')}
    >
      <X size={10} className="card-scale-icon-sm" />
    </button>
  )
}

/** 附件未解析标记：图片贴在左下角，文件卡片放在副标题行 */
function UnparsedBadge({ className }: { className?: string }) {
  return (
    <span
      title="附件未解析，模型可能看不到内容"
      aria-label="附件未解析"
      className={`shrink-0 text-danger ${className ?? ''}`}
    >
      <AlertTriangle size={10} className="card-scale-icon-sm" />
    </span>
  )
}

/** 图片附件：显示缩略图，点击打开原图；缩略图加载失败时退回文件卡片 */
function ImageAttachmentChip({
  attachment,
  compact,
  onRemove,
  onOpen,
}: {
  attachment: AttachmentDTO
  compact?: boolean
  onRemove?: (id: string) => void
  onOpen?: (attachment: AttachmentDTO) => void
}) {
  const [failed, setFailed] = useState(false)
  const unparsed = attachment.parsed === false
  const boxClass = compact
    ? 'h-[calc(44px*var(--card-font-scale))] w-[calc(44px*var(--card-font-scale))] rounded-xl'
    : 'h-[calc(64px*var(--card-font-scale))] w-[calc(64px*var(--card-font-scale))] rounded-2xl'
  // 没有可访问地址或图片损坏时，按普通文件显示，避免出现空白缩略图
  if (!attachment.url || failed) {
    return (
      <FileAttachmentChip
        attachment={attachment}
        compact={compact}
        onRemove={onRemove}
        onOpen={onOpen}
      />
    )
  }
  const preview = (
    <img
      src={attachment.url}
      alt={attachment.name}
      onError={() => setFailed(true)}
      className="h-full w-full object-cover"
    />
  )
  return (
    <div
      title={attachment.name}
      className={`group/attach chip-in relative shrink-0 overflow-hidden border border-subtle bg-elevated ${boxClass}`}
    >
      {onOpen ? (
        <a
          href={attachment.url}
          target="_blank"
          rel="noopener noreferrer"
          title={attachment.name}
          onMouseDown={markAttachmentView}
          className="block h-full w-full cursor-zoom-in"
        >
          {preview}
        </a>
      ) : (
        preview
      )}
      {unparsed && <UnparsedBadge className="absolute bottom-1 left-1 rounded bg-black/55 p-0.5" />}
      {onRemove && <AttachmentRemoveButton small={compact} onRemove={() => onRemove(attachment.id)} />}
    </div>
  )
}

/** 普通文件附件：彩色类型图标 + 文件名 + 「扩展名 大小」 */
function FileAttachmentChip({
  attachment,
  compact,
  onRemove,
  onOpen,
}: {
  attachment: AttachmentDTO
  compact?: boolean
  onRemove?: (id: string) => void
  onOpen?: (attachment: AttachmentDTO) => void
}) {
  const ext = attachmentExt(attachment)
  const unparsed =
    attachment.parsed === false && ['pdf', 'video', 'audio'].includes(attachment.kind)
  return (
    <div
      title={attachment.name}
      className={[
        'group/attach chip-in relative flex max-w-full shrink-0 items-center gap-2 rounded-2xl border border-subtle bg-elevated transition-colors duration-150',
        compact
          ? 'h-[calc(44px*var(--card-font-scale))] w-[calc(200px*var(--card-font-scale))] pl-[calc(10px*var(--card-font-scale))] pr-[calc(22px*var(--card-font-scale))]'
          : 'h-[calc(64px*var(--card-font-scale))] w-[calc(240px*var(--card-font-scale))] pl-[calc(12px*var(--card-font-scale))] pr-[calc(24px*var(--card-font-scale))]',
        onOpen ? 'cursor-pointer hover:border-strong' : '',
      ].join(' ')}
    >
      <AttachmentFileIcon kind={attachment.kind} ext={ext} small={compact} />
      <div className="min-w-0 flex-1">
        <p
          className={[
            'truncate',
            compact ? 'card-scale-12 text-body' : 'card-scale-13 text-ink',
          ].join(' ')}
        >
          {attachment.name}
        </p>
        <div className="flex min-w-0 items-center gap-1">
          <span
            className={[
              'truncate text-muted',
              compact ? 'card-scale-10' : 'card-scale-11',
            ].join(' ')}
          >
            {[ext, formatFileSize(attachment.size)].filter(Boolean).join(' ')}
          </span>
          {unparsed && <UnparsedBadge />}
        </div>
      </div>
      {onOpen && attachment.url && (
        <a
          href={attachment.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={attachment.name}
          onMouseDown={markAttachmentView}
          className="absolute inset-0"
        />
      )}
      {onRemove && <AttachmentRemoveButton small={compact} onRemove={() => onRemove(attachment.id)} />}
    </div>
  )
}

/** 横向可换行的附件条：图片显示缩略图，其余显示文件卡片 */
export function AttachmentChips({ items, onRemove, compact, onOpen }: AttachmentChipsProps) {
  if (items.length === 0) return null
  return (
    <div
      className="nodrag flex flex-wrap items-center gap-2"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {items.map((attachment) =>
        attachment.kind === 'image' ? (
          <ImageAttachmentChip
            key={attachment.id}
            attachment={attachment}
            compact={compact}
            onRemove={onRemove}
            onOpen={onOpen}
          />
        ) : (
          <FileAttachmentChip
            key={attachment.id}
            attachment={attachment}
            compact={compact}
            onRemove={onRemove}
            onOpen={onOpen}
          />
        ),
      )}
    </div>
  )
}

export interface FileDropZoneHandlers {
  /** 是否有文件正拖入容器上方，用于父级高亮 */
  dragOver: boolean
  onDragOver: (event: ReactDragEvent<HTMLElement>) => void
  onDragLeave: (event: ReactDragEvent<HTMLElement>) => void
  onDrop: (event: ReactDragEvent<HTMLElement>) => void
}

/** 粘贴为附件的文本长度阈值：超过该长度转成 .txt 附件，避免撑爆输入框 */
const PASTE_TEXT_LIMIT = 2000

/**
 * 剪贴板粘贴：文件（含资源管理器 / Finder 复制的文件、截图）直接上传为附件；
 * 超长文本转成 .txt 附件；普通短文本不拦截，保持浏览器默认粘贴行为。
 * 返回 true 表示已经按附件处理（调用方可跳过链接识别）。
 */
export function usePasteAttachments(uploads: AttachmentUploads) {
  return (event: ReactClipboardEvent<HTMLElement>): boolean => {
    const clipboard = event.clipboardData
    if (!clipboard) return false

    // 从文件管理器复制的文件：clipboardData.files 里是完整的 File 对象
    const files = Array.from(clipboard.files ?? [])
    // 截图等场景只有 items 里有文件，补齐后按名称 + 大小 + 时间戳去重
    for (const item of clipboard.items) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (!file) continue
      const exists = files.some(
        (current) =>
          current.name === file.name &&
          current.size === file.size &&
          current.lastModified === file.lastModified,
      )
      if (!exists) files.push(file)
    }
    if (files.length > 0) {
      event.preventDefault()
      void uploads.addFiles(files)
      return true
    }

    const text = clipboard.getData('text/plain')
    if (text && text.length > PASTE_TEXT_LIMIT) {
      event.preventDefault()
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const file = new File([text], `pasted-${stamp}.txt`, { type: 'text/plain' })
      void uploads.addFiles([file])
      return true
    }
    return false
  }
}

/** 文件拖拽投放：返回高亮状态与事件处理器（仅处理拖入文件的情况） */
export function useFileDropZone(onFiles: (files: File[]) => void): FileDropZoneHandlers {
  const [dragOver, setDragOver] = useState(false)

  const onDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragOver(true)
  }

  const onDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    // 指针只是移动到容器内的子元素时不取消高亮
    const next = event.relatedTarget as Node | null
    if (next && event.currentTarget.contains(next)) return
    setDragOver(false)
  }

  const onDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setDragOver(false)
    const files = Array.from(event.dataTransfer.files)
    if (files.length > 0) onFiles(files)
  }

  return { dragOver, onDragOver, onDragLeave, onDrop }
}
