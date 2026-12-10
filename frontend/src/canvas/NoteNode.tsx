import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { NodeProps } from '@xyflow/react'
import { Download, FileText, Pin, Trash2, Upload, X } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import {
  NOTE_DEFAULT_HEIGHT,
  NOTE_DEFAULT_WIDTH,
  NOTE_MIN_HEIGHT,
  NOTE_MIN_WIDTH,
  useGraphStore,
} from '../store/graphStore'
import type { NoteFlowNode } from '../store/graphStore'
import type { AttachmentDTO } from '../api/types'
import { CORNER_ZONES, EDGE_ZONES, IconButton, MARKDOWN_CLASS } from './CardNode'
import type { ResizeEdge } from './CardNode'
import { formatModifiedTime } from '../lib/time'
import { useSpacePressed } from '../lib/spaceKey'
import { useEscapeHandler } from '../lib/escapeStack'
import { highlightText } from '../lib/highlight'
import { readPlainTextFile } from '../lib/plainText'
import { remarkSearchFlash } from '../lib/markdownHighlight'
import { collapsedCardHeight } from '../lib/cardLayout'
import { ConnectionDots } from './ConnectionDots'
import { api } from '../api/client'
import {
  ArkCapabilityWarning,
  PdfPageWarning,
  openAttachment,
} from './AttachmentComposer'

/** 右键「重新上传」事件：Canvas 分发节点 id，对应附件卡片点击隐藏的文件输入框 */
export const NOTE_REUPLOAD_EVENT = 'tt:note-reupload'

/** 附件大小文案：小于 10 的值保留一位小数，其余取整 */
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

/** 笔记卡片：文本 / 图片 / 视频 / 音频 / 文件五种类型，均可折叠与连接 */
function NoteNodeInner({ data, dragging }: NodeProps<NoteFlowNode>) {
  const { node } = data
  const updateNoteTitle = useGraphStore((state) => state.updateNoteTitle)
  const updateNoteContent = useGraphStore((state) => state.updateNoteContent)
  const updateNoteSize = useGraphStore((state) => state.updateNoteSize)
  const togglePin = useGraphStore((state) => state.togglePin)
  const removeNode = useGraphStore((state) => state.deleteNode)
  const updateNoteAttachment = useGraphStore((state) => state.updateNoteAttachment)
  const updateNoteTextCard = useGraphStore((state) => state.updateNoteTextCard)
  // 选中态与聊天卡片共用同一份多选集合
  const isSelected = useGraphStore((state) => state.selectedNodeIds.includes(node.id))
  // 修改时间跟随设置中的时间制式，设置变更后立即重新格式化
  const timeFormat = useGraphStore((state) => state.preferences.timeFormat)
  const cardFontSize = useGraphStore((state) => state.preferences.cardFontSize)
  // 双击进入编辑：沿用设置中的双击间隔与漂移距离
  const doubleClickMs = useGraphStore((state) => state.preferences.doubleClickMs)
  const dragDriftDistance = useGraphStore((state) => state.preferences.dragDriftDistance)
  const spacePressed = useSpacePressed()
  // 火山方舟能力提示：当前模型与账号可见模型列表
  const arkModel = useGraphStore((state) => state.arkModel)
  const arkModels = useGraphStore((state) => state.arkModels)
  // 串联判断：同时存在入边与出边时提示上下文状态
  const hasIncomingEdge = useGraphStore((state) =>
    state.edges.some((edge) => edge.targetId === node.id),
  )
  const hasOutgoingEdge = useGraphStore((state) =>
    state.edges.some((edge) => edge.sourceId === node.id),
  )
  const isLinkedInContext = hasIncomingEdge && hasOutgoingEdge
  // 勾选进入上下文且存在出边：下游对话回答时这张卡片的内容会进入上下文
  const entersContext = node.noteInContext && hasOutgoingEdge
  // 连线拖拽状态：所有卡片连接点互通，由 ConnectionDots 统一处理
  const modifiedTime = formatModifiedTime(node.updatedAt, timeFormat)
  /** 新建 1.2 秒内的笔记播放一次入场动画 */
  const createdAtMs = node.createdAt ? Date.parse(node.createdAt) : Number.NaN
  const entering = !dragging && Number.isFinite(createdAtMs) && Date.now() - createdAtMs < 1200

  const [title, setTitle] = useState(node.question)
  const [content, setContent] = useState(node.answer)
  // 标题与正文默认只读，双击才进入编辑，单击留给拖拽与选中
  const [editingTitle, setEditingTitle] = useState(false)
  const [editingContent, setEditingContent] = useState(false)
  // 图片大图预览：点击图片打开，Esc / 点击遮罩关闭
  const [previewOpen, setPreviewOpen] = useState(false)
  /** 空白附件卡片：选择文件后上传并写入附件 */
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  // Esc 取消标题编辑时置位，避免随后的失焦再次提交
  const escapedRef = useRef(false)
  // Esc 取消正文编辑时置位，避免随后的失焦提交
  const skipContentCommitRef = useRef(false)
  // 双击判定：记录按下坐标与上次点击时间
  const titlePointerRef = useRef<{ x: number; y: number } | null>(null)
  const contentPointerRef = useRef<{ x: number; y: number } | null>(null)
  const lastTitleClickRef = useRef(0)
  const lastContentClickRef = useRef(0)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const contentInputRef = useRef<HTMLTextAreaElement | null>(null)
  /** 正文只读容器：搜索命中时滚动到命中位置附近 */
  const contentBodyRef = useRef<HTMLDivElement | null>(null)
  /** 搜索跳转请求：命中正文时把笔记内部滚到命中位置 */
  const focusRequest = useGraphStore((state) => state.focusRequest)
  // 缩放中的实时尺寸预览，松手后写入 store 并持久化
  const [sizeDraft, setSizeDraft] = useState<{ width: number; height: number } | null>(null)

  // 外部变化（撤销、重新载入）时同步本地草稿
  useEffect(() => setTitle(node.question), [node.question])
  useEffect(() => setContent(node.answer), [node.answer])

  // 右键「重新上传」：只响应本卡片，点击隐藏的文件输入框
  useEffect(() => {
    const onReupload = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string }>).detail
      if (detail?.nodeId !== node.id) return
      fileInputRef.current?.click()
    }
    window.addEventListener(NOTE_REUPLOAD_EVENT, onReupload)
    return () => window.removeEventListener(NOTE_REUPLOAD_EVENT, onReupload)
  }, [node.id])

  // 图片预览打开时按 Esc 关闭
  useEscapeHandler(previewOpen, () => setPreviewOpen(false))

  // 命中正文时按字符位置估算滚动比例，把高亮内容滚到可视区中间
  useEffect(() => {
    const request = focusRequest
    if (!request || request.nodeId !== node.id || request.field !== 'answer') return
    const term = request.query.trim().toLowerCase()
    if (!term) return
    const text = node.answer || ''
    const index = text.toLowerCase().indexOf(term)
    if (index < 0) return
    const container = editingContent ? contentInputRef.current : contentBodyRef.current
    if (!container) return
    const ratio = index / Math.max(1, text.length)
    container.scrollTop = Math.max(0, ratio * container.scrollHeight - container.clientHeight / 2)
  }, [focusRequest, node.id, node.answer, editingContent])

  /** 搜索命中后的高亮：关键词与请求 nonce，用来重播闪烁动画 */
  const [flash, setFlash] = useState<{ term: string; nonce: number } | null>(null)
  /** 高亮渲染后的滚动帧句柄 */
  const flashScrollRef = useRef<number | null>(null)
  /** 只闪烁模式下的收尾定时器（闪烁 5 次共 3.5 秒，留一点余量） */
  const flashTimerRef = useRef<number | null>(null)

  // 一次只保留目标笔记的高亮：命中本笔记时闪烁并保持高亮，其它笔记清除
  useEffect(() => {
    const request = focusRequest
    if (!request) return
    const term = request.query.trim()
    if (!term) return
    if (request.nodeId !== node.id) {
      setFlash(null)
      return
    }
    setFlash({ term, nonce: request.nonce })
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = null
    // 侧边栏搜索只闪烁一次：结束后移除高亮，恢复普通文本
    if (request.flashOnly) {
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null
        setFlash(null)
      }, 3600)
    }

    // 只读正文的高亮渲染后，把命中内容滚到可视区中间
    let frames = 0
    const scrollToMark = () => {
      const container = contentBodyRef.current
      const mark = container?.querySelector<HTMLElement>('mark.search-flash')
      if (!container || !mark) {
        if (frames < 12) {
          frames += 1
          flashScrollRef.current = window.requestAnimationFrame(scrollToMark)
        }
        return
      }
      const containerRect = container.getBoundingClientRect()
      const markRect = mark.getBoundingClientRect()
      const scale = container.clientHeight / Math.max(1, containerRect.height)
      const offset = (markRect.top - containerRect.top) * scale
      container.scrollTop += offset - container.clientHeight / 2 + (markRect.height * scale) / 2
    }
    if (flashScrollRef.current !== null) window.cancelAnimationFrame(flashScrollRef.current)
    flashScrollRef.current = window.requestAnimationFrame(scrollToMark)
  }, [focusRequest, node.id])

  // 卸载时清理滚动帧与收尾定时器
  useEffect(
    () => () => {
      if (flashScrollRef.current !== null) window.cancelAnimationFrame(flashScrollRef.current)
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    },
    [],
  )

  const width = sizeDraft?.width ?? node.width ?? NOTE_DEFAULT_WIDTH
  const height = sizeDraft?.height ?? node.height ?? NOTE_DEFAULT_HEIGHT
  const attachment: AttachmentDTO | undefined = node.attachments[0]
  // 文本卡片与聊天卡片一致，正文只在 text 类型下渲染；blank 为待选择文件的附件卡片
  const isText = node.noteKind === 'text' || !node.noteKind
  const isBlank = node.noteKind === 'blank'
  /** Markdown 渲染插件：命中搜索关键词时追加高亮 */
  const markdownPlugins = useMemo(
    () =>
      flash
        ? [remarkGfm, remarkMath, remarkSearchFlash(flash.term)]
        : [remarkGfm, remarkMath],
    [flash],
  )

  /** 空白附件卡片选择文件：上传后写入附件并切换为对应类型 */
  const handleChooseFile = async (file: File | null) => {
    if (!file) return
    const maxMb = useGraphStore.getState().preferences.maxUploadMb || 20
    if (file.size > maxMb * 1024 * 1024) {
      window.alert(`「${file.name}」超过 ${maxMb}MB，已跳过`)
      return
    }
    setUploading(true)
    try {
      // 纯文本文件直接读取内容展示为文字卡片，.md 自动开启 Markdown 渲染
      const text = await readPlainTextFile(file)
      if (text) {
        await updateNoteTextCard(node.id, {
          title: node.question || file.name,
          content: text.content,
          markdown: text.markdown,
        })
        return
      }
      const attachment = await api.uploadAttachment(file, { parse: false })
      await updateNoteAttachment(node.id, attachment)
    } catch (err) {
      window.alert(
        `添加附件失败：${err instanceof Error ? err.message : '未知错误'}`,
      )
    } finally {
      setUploading(false)
    }
  }

  const commitTitle = () => {
    setEditingTitle(false)
    if (escapedRef.current) {
      escapedRef.current = false
      return
    }
    const next = title.trim()
    // 未改动时不发请求
    if (next === node.question) return
    void updateNoteTitle(node.id, next)
  }

  const commitContent = () => {
    setEditingContent(false)
    if (skipContentCommitRef.current) {
      skipContentCommitRef.current = false
      return
    }
    if (content === node.answer) return
    void updateNoteContent(node.id, content)
  }

  // 进入编辑后聚焦并把光标放到末尾，避免从开头插入；同时清理上一次 Esc 留下的标记
  useEffect(() => {
    if (!editingTitle) return
    escapedRef.current = false
    const element = titleInputRef.current
    element?.focus()
    element?.setSelectionRange(element.value.length, element.value.length)
  }, [editingTitle])

  useEffect(() => {
    if (!editingContent) return
    skipContentCommitRef.current = false
    const element = contentInputRef.current
    element?.focus()
    element?.setSelectionRange(element.value.length, element.value.length)
  }, [editingContent])

  /**
   * 双击判定：与聊天卡片标题一致，按下与松开的位移超过漂移距离视为拖动，
   * 不算点击；两次点击在设置的间隔内才进入编辑。
   */
  const handleTitlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    titlePointerRef.current = { x: event.clientX, y: event.clientY }
  }

  const handleTitlePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const down = titlePointerRef.current
    titlePointerRef.current = null
    if (!down) return
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y)
    if (moved > dragDriftDistance) {
      lastTitleClickRef.current = 0
      return
    }
    const now = performance.now()
    if (lastTitleClickRef.current && now - lastTitleClickRef.current <= doubleClickMs) {
      lastTitleClickRef.current = 0
      setEditingTitle(true)
    } else {
      lastTitleClickRef.current = now
    }
  }

  const handleContentPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    contentPointerRef.current = { x: event.clientX, y: event.clientY }
  }

  const handleContentPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const down = contentPointerRef.current
    contentPointerRef.current = null
    if (!down) return
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y)
    if (moved > dragDriftDistance) {
      lastContentClickRef.current = 0
      return
    }
    const now = performance.now()
    if (lastContentClickRef.current && now - lastContentClickRef.current <= doubleClickMs) {
      lastContentClickRef.current = 0
      setEditingContent(true)
    } else {
      lastContentClickRef.current = now
    }
  }

  /** 正文编辑：Tab 插入 4 个空格，Esc 放弃本次修改 */
  const handleContentKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Tab') {
      event.preventDefault()
      const target = event.currentTarget
      const start = target.selectionStart
      const end = target.selectionEnd
      const next = `${content.slice(0, start)}    ${content.slice(end)}`
      setContent(next)
      // 等 React 回写 value 后再恢复光标位置
      requestAnimationFrame(() => target.setSelectionRange(start + 4, start + 4))
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      skipContentCommitRef.current = true
      setContent(node.answer)
      setEditingContent(false)
    }
  }

  /** 四边/四角缩放：只改当前笔记的独立尺寸，最小 280×240，无上限 */
  const startResize =
    (edge: ResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      // 阻止冒泡，避免触发节点拖动与选中
      event.preventDefault()
      event.stopPropagation()

      // 左/上边反向计算：向负方向拖动才增大尺寸
      const dirX = edge.includes('left') ? -1 : edge.includes('right') ? 1 : 0
      const dirY = edge.includes('top') ? -1 : edge.includes('bottom') ? 1 : 0

      const target = event.currentTarget
      const pointerId = event.pointerId
      const startX = event.clientX
      const startY = event.clientY
      const startWidth = node.width ?? NOTE_DEFAULT_WIDTH
      const startHeight = node.height ?? NOTE_DEFAULT_HEIGHT
      let latest = { width: startWidth, height: startHeight }

      target.setPointerCapture(pointerId)

      const handleMove = (moveEvent: PointerEvent) => {
        // 只对实际拖动的方向做最小尺寸夹取，避免拖右边时把默认高度 220 抬到 240
        const width =
          dirX === 0
            ? startWidth
            : Math.max(NOTE_MIN_WIDTH, Math.round(startWidth + dirX * (moveEvent.clientX - startX)))
        const height =
          dirY === 0
            ? startHeight
            : Math.max(NOTE_MIN_HEIGHT, Math.round(startHeight + dirY * (moveEvent.clientY - startY)))
        latest = { width, height }
        setSizeDraft(latest)
      }

      const handleEnd = () => {
        target.removeEventListener('pointermove', handleMove)
        target.removeEventListener('pointerup', handleEnd)
        target.removeEventListener('pointercancel', handleEnd)
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
        setSizeDraft(null)
        // 尺寸未变化时不发请求
        if (latest.width === startWidth && latest.height === startHeight) return
        void updateNoteSize(node.id, latest.width, latest.height)
      }

      target.addEventListener('pointermove', handleMove)
      target.addEventListener('pointerup', handleEnd)
      target.addEventListener('pointercancel', handleEnd)
    }

  // 选中、悬停与错误态都由卡片外边框表达，缩放命中区本身保持透明
  const boxShadow = isSelected
    ? '0 0 0 1px var(--accent), 0 0 24px var(--accent-dim)'
    : dragging
      ? '0 12px 28px rgba(0, 0, 0, 0.28)'
      : '0 2px 10px color-mix(in srgb, var(--bg-canvas) 75%, transparent)'

  const borderClass = isSelected ? 'border-accent' : 'border-subtle hover:border-accent'

  /** 隐藏文件输入框：空白卡片「选择文件」与右键「重新上传」共用 */
  const fileInput = (    <input
      ref={fileInputRef}
      type="file"
      className="nodrag hidden"
      onChange={(event) => {
        const file = event.target.files?.[0] ?? null
        event.target.value = ''
        void handleChooseFile(file)
      }}
    />
  )

  /** 图片单击预览会被双击「换图」打断：延迟到双击间隔后再打开预览 */
  const imageClickTimerRef = useRef<number | null>(null)
  const lastImageClickRef = useRef(0)

  useEffect(
    () => () => {
      if (imageClickTimerRef.current !== null) window.clearTimeout(imageClickTimerRef.current)
    },
    [],
  )

  /** 图片卡片：单击延迟预览，双击打开文件选择替换图片；Ctrl / Cmd 点击交给画布多选 */
  const handleImageClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey) {
      // 取消可能已排队的单击预览，让浏览器把点击交给画布完成多选
      lastImageClickRef.current = 0
      if (imageClickTimerRef.current !== null) {
        window.clearTimeout(imageClickTimerRef.current)
        imageClickTimerRef.current = null
      }
      return
    }
    const now = performance.now()
    if (lastImageClickRef.current && now - lastImageClickRef.current <= doubleClickMs) {
      lastImageClickRef.current = 0
      if (imageClickTimerRef.current !== null) {
        window.clearTimeout(imageClickTimerRef.current)
        imageClickTimerRef.current = null
      }
      fileInputRef.current?.click()
      return
    }
    lastImageClickRef.current = now
    if (imageClickTimerRef.current !== null) window.clearTimeout(imageClickTimerRef.current)
    imageClickTimerRef.current = window.setTimeout(() => {
      imageClickTimerRef.current = null
      lastImageClickRef.current = 0
      setPreviewOpen(true)
    }, doubleClickMs)
  }

  /** 非文字附件卡片：双击内容区重新选择文件（按钮、链接等交互控件保持原行为） */
  const handleMediaDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target
    if (target instanceof Element && target.closest('a, button, input, textarea')) return
    event.preventDefault()
    event.stopPropagation()
    fileInputRef.current?.click()
  }

  // 折叠态：只保留标题行（最多两行），不渲染正文与媒体
  if (node.collapsed) {
    return (
      <div
        className={[
          'group card-drag-handle relative flex flex-col justify-center rounded-xl border bg-card px-3 py-3 transition-[border-color,box-shadow] duration-150 ease-out',
          entering ? 'card-enter' : '',
          node.pinned ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
          borderClass,
        ].join(' ')}
        style={{
          width,
          height: collapsedCardHeight(cardFontSize),
          boxShadow,
        }}
      >
        <ConnectionDots nodeId={node.id} />
        {fileInput}
        <div className="flex min-w-0 items-start gap-1 px-[calc(10px*var(--card-font-scale))]">
          <h3
            data-search-field="title"
            title={title || undefined}
            className="line-clamp-2 min-w-0 break-words font-semibold leading-snug text-accent"
            style={{ fontSize: 'calc(var(--card-font-size) + 1px)' }}
          >
            {title || <span className="text-muted">附件标题</span>}
          </h3>
        </div>
      </div>
    )
  }

  return (
    <div
      className={[
        'group card-drag-handle relative flex flex-col rounded-xl border bg-card p-3 transition-[border-color,box-shadow] duration-150 ease-out',
        entering ? 'card-enter' : '',
        node.pinned ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
        borderClass,
      ].join(' ')}
      style={{
        width,
        height,
        boxShadow,
        // 拖动中关闭阴影过渡，避免逐帧重绘
        transition: dragging ? 'none' : undefined,
      }}
    >
      {/* 修改时间放在卡片外部右下角：绝对定位不撑开节点尺寸，也不拦截画布操作 */}
      {modifiedTime && (
        <span className="pointer-events-none absolute top-full right-0 mt-1 select-none text-[11px] text-muted/80">
          {modifiedTime}
        </span>
      )}

      <ConnectionDots nodeId={node.id} />
      {fileInput}

      {/* 标题栏同时作为拖动手柄：空白处可拖动整张笔记 */}
      <div className="card-drag-handle flex shrink-0 items-start gap-1 pl-[calc(6px*var(--card-font-scale))] pr-[calc(10px*var(--card-font-scale))]">
        {editingTitle ? (
          <input
            ref={titleInputRef}
            value={title}
            placeholder="附件标题"
            data-search-field="title"
            onChange={(event) => setTitle(event.target.value)}
            onBlur={commitTitle}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                escapedRef.current = true
                setTitle(node.question)
                setEditingTitle(false)
              }
            }}
            className="nodrag nopan selectable-text min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 font-semibold leading-snug text-accent outline-none placeholder:text-muted focus:bg-elevated"
            style={{ fontSize: 'calc(var(--card-font-size) + 1px)' }}
          />
        ) : (
          <h3
            onPointerDown={handleTitlePointerDown}
            onPointerUp={handleTitlePointerUp}
            data-search-field="title"
            className="line-clamp-2 min-w-0 flex-1 select-none break-words rounded-md px-1 py-0.5 font-semibold leading-snug text-accent"
            style={{ fontSize: 'calc(var(--card-font-size) + 1px)' }}
          >
            {title ? (
              flash ? (
                <span key={flash.nonce}>{highlightText(title, flash.term, 'search-flash')}</span>
              ) : (
                title
              )
            ) : (
              <span className="text-muted">附件标题</span>
            )}
          </h3>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <IconButton title="删除附件卡片" danger onClick={() => void removeNode(node.id)}>
            <Trash2 size={14} />
          </IconButton>
          <IconButton
            title={node.pinned ? '取消固定' : '固定附件卡片'}
            active={node.pinned}
            onClick={() => void togglePin(node.id)}
          >
            <Pin size={14} />
          </IconButton>
        </div>
      </div>

      {/* 上下文提示：仅在未进入上下文的串联附件显示，位于卡片右上方并右对齐卡片右侧 */}
      {isLinkedInContext && !entersContext && (
        <span className="pointer-events-none absolute bottom-full right-0 mb-1 select-none whitespace-nowrap text-[10px] leading-snug text-accent-secondary">
          卡片内容不进入上下文
        </span>
      )}
      {entersContext && node.attachments.length > 0 && (
        <div className="mt-1 flex shrink-0 flex-wrap items-center gap-1.5 pl-[26px]">
          <PdfPageWarning items={node.attachments} />
          <ArkCapabilityWarning
            items={node.attachments}
            model={arkModel}
            models={arkModels}
          />
        </div>
      )}

      {isText ? (
        // 文本笔记：默认只读，双击进入编辑；编辑中 Tab 插入 4 个空格
        editingContent ? (
          <textarea
            ref={contentInputRef}
            value={content}
            placeholder="记录你的想法…"
            onChange={(event) => setContent(event.target.value)}
            onBlur={commitContent}
            onKeyDown={handleContentKeyDown}
            data-search-field="answer"
            className={[
              'nodrag nopan selectable-text mt-2 min-h-0 flex-1 resize-none rounded-lg border border-subtle bg-elevated px-2 py-1.5 leading-[1.65] text-body outline-none transition-colors duration-150 placeholder:text-muted focus:border-accent',
              spacePressed ? '' : 'nowheel',
            ].join(' ')}
            style={{ fontSize: 'var(--card-font-size)' }}
          />
        ) : (
          <div
            ref={contentBodyRef}
            onPointerDown={handleContentPointerDown}
            onPointerUp={handleContentPointerUp}
            data-search-field="answer"
            className={[
              'mt-2 min-h-0 flex-1 overflow-y-auto break-words rounded-lg border border-subtle px-2 py-1.5 leading-[1.65] text-body',
              node.noteMarkdown ? '' : 'select-none whitespace-pre-wrap',
              spacePressed ? '' : 'nowheel',
            ].join(' ')}
            style={{ fontSize: 'var(--card-font-size)' }}
          >
            {content ? (
              node.noteMarkdown ? (
                <div key={flash?.nonce} className={MARKDOWN_CLASS}>
                  <Markdown remarkPlugins={markdownPlugins} rehypePlugins={[rehypeKatex]}>
                    {content}
                  </Markdown>
                </div>
              ) : flash ? (
                <span key={flash.nonce}>{highlightText(content, flash.term, 'search-flash')}</span>
              ) : (
                content
              )
            ) : (
              <span className="text-muted">双击编辑正文</span>
            )}
          </div>
        )
      ) : (
        // 附件卡片：无边框媒体区域，卡片内自适应宽高比；双击内容区可重新选择文件
        <div
          className="mt-2 flex min-h-0 flex-1 flex-col"
          onDoubleClick={handleMediaDoubleClick}
        >
          {isBlank ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-subtle px-3 text-center">
              <p className="card-scale-11 text-muted">
                {uploading ? '正在添加附件…' : '空白附件卡片'}
              </p>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="nodrag flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 card-scale-12 font-medium text-canvas transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Upload size={12} className="card-scale-icon-sm" />
                选择文件
              </button>
            </div>
          ) : !attachment ? (
            <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-dashed border-subtle">
              <p className="text-[11px] text-muted">附件缺失</p>
            </div>
          ) : node.noteKind === 'image' ? (
            <button
              type="button"
              title="单击查看大图，双击更换图片"
              onClick={handleImageClick}
              className="nodrag nopan flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg outline-none"
            >
              <img
                src={attachment.url}
                alt={attachment.name}
                draggable={false}
                className="max-h-full max-w-full select-none object-contain"
              />
            </button>
          ) : node.noteKind === 'video' ? (
            <video
              src={attachment.url}
              controls
              preload="metadata"
              // 阻止双击视频时浏览器原生全屏，让双击改为重新选择文件
              onDoubleClick={(event) => event.preventDefault()}
              className={`nodrag nopan min-h-0 w-full flex-1 rounded-lg bg-black/40 object-contain ${spacePressed ? '' : 'nowheel'}`}
            />
          ) : node.noteKind === 'audio' ? (
            <div className="flex min-h-0 flex-1 flex-col justify-center gap-2">
              <p className="truncate text-[11px] text-muted" title={attachment.name}>
                {attachment.name}
              </p>
              <audio src={attachment.url} controls className="w-full" />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg bg-elevated/40 px-2 text-center">
              <FileText size={28} className="shrink-0 text-muted" />
              <p className="line-clamp-2 max-w-full break-all text-[11px] text-body" title={attachment.name}>
                {attachment.name}
              </p>
              <p className="text-[10px] text-muted">{formatFileSize(attachment.size)}</p>
              <div className="flex items-center gap-2">
                <a
                  href={attachment.url}
                  download={attachment.name}
                  className="nodrag flex items-center gap-1 rounded-md border border-subtle px-2 py-0.5 text-[11px] text-body transition-colors duration-150 hover:border-strong hover:text-ink"
                >
                  <Download size={11} />
                  下载
                </a>
                <button
                  type="button"
                  onClick={() => openAttachment(attachment)}
                  className="nodrag rounded-md border border-subtle px-2 py-0.5 text-[11px] text-body transition-colors duration-150 hover:border-strong hover:text-ink"
                >
                  打开
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 四边与四角缩放命中区：仅提供光标与命中，不绘制高亮 */}
      {EDGE_ZONES.map((zone) => (
        <div
          key={zone.edge}
          role="separator"
          aria-label="拖动调整附件尺寸"
          onPointerDown={startResize(zone.edge)}
          onClick={(event) => event.stopPropagation()}
          className={['nodrag nopan absolute', zone.position, zone.cursor].join(' ')}
        />
      ))}
      {CORNER_ZONES.map((zone) => (
        <div
          key={zone.edge}
          role="separator"
          aria-label="拖动调整附件尺寸"
          onPointerDown={startResize(zone.edge)}
          onClick={(event) => event.stopPropagation()}
          className={['nodrag nopan absolute h-3 w-3', zone.position, zone.cursor].join(' ')}
        />
      ))}

      {/* 图片大图预览：portal 到 body，避免被画布 transform 影响定位 */}
      {previewOpen &&
        attachment &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-8"
            onClick={() => setPreviewOpen(false)}
          >
            <button
              type="button"
              title="关闭预览"
              aria-label="关闭预览"
              onClick={() => setPreviewOpen(false)}
              className="absolute top-4 right-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition-colors duration-150 hover:bg-white/20"
            >
              <X size={18} />
            </button>
            <img
              src={attachment.url}
              alt={attachment.name}
              onClick={(event) => event.stopPropagation()}
              className="max-h-full max-w-full object-contain"
            />
          </div>,
          document.body,
        )}
    </div>
  )
}

export const NoteNode = memo(NoteNodeInner)
