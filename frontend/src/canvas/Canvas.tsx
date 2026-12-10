import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type {
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react'
import {
  Background,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getBezierPath,
  getSmoothStepPath,
  useReactFlow,
  useViewport,
} from '@xyflow/react'
import type { Edge, Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Brain, Globe, LayoutGrid, Maximize, Minus, Plus } from 'lucide-react'
import { CardNode } from './CardNode'
import { CanvasContextMenu } from './CanvasContextMenu'
import { CanvasSearch } from './CanvasSearch'
import { NOTE_REUPLOAD_EVENT, NoteNode } from './NoteNode'
import { BranchInputNode } from './BranchInputNode'
import { GhostInputNode } from './GhostInputNode'
import { GhostNode } from './GhostNode'
import { buildBranchInputNodes, buildGhostNodes } from './ghosts'
import { computeDagLayout, newCardOverlapsGhost } from './layout'
import { ConnectionEdge, GhostEdge } from './edges'
import type { Rect } from './edges'
import {
  CONNECTION_START_EVENT,
  connectionAnchor,
  setConnectionDragSignal,
} from './connection'
import type {
  ConnectionSide,
  ConnectionStartPayload,
} from './connection'
import { NOTE_DEFAULT_HEIGHT, NOTE_DEFAULT_WIDTH, useGraphStore } from '../store/graphStore'
import type { GraphFlowNode } from '../store/graphStore'
import { api } from '../api/client'
import { DOT_COLORS, resolveTheme, cardFontScale } from '../lib/theme'
import { readPlainTextFile } from '../lib/plainText'
import { collapsedCardHeight } from '../lib/cardLayout'
import { useSpacePressed } from '../lib/spaceKey'
import {
  bumpUiLayer,
  dropUiLayer,
  getFocusedInput,
  getUiLayerVersion,
  resolveLayerZ,
  subscribeUiLayer,
} from '../lib/uiLayers'

const nodeTypes = {
  card: CardNode,
  note: NoteNode,
  ghost: GhostNode,
  'ghost-input': GhostInputNode,
  'branch-input': BranchInputNode,
}

/** 自定义边：所有卡片统一连线 + 建议箭头虚线 */
const edgeTypes = {
  connection: ConnectionEdge,
  ghost: GhostEdge,
}

/** ghost 卡片尺寸，与 GhostNode / GhostInputNode 的 280×44 保持一致 */
const GHOST_SIZE = { width: 280, height: 44 }

/** 点状画布的网格步长（px），Shift 平移吸附与背景点阵一致 */
const CANVAS_DOT_GAP = 24

/** 缩放范围：最大 500%，最小保持 10% */
const MAX_ZOOM = 5
const MIN_ZOOM = 0.1

/**
 * 拖入内容是否为可导入的 JSON 文件：
 * 拖拽阶段拿不到文件名，能拿到 MIME 时先排除明显的非 JSON 文件；
 * drop 时再按 .json 扩展名做最终过滤。
 */
function hasJsonDrag(dataTransfer: DataTransfer): boolean {
  if (!dataTransfer.types.includes('Files')) return false
  return Array.from(dataTransfer.items).every(
    (item) => item.kind !== 'file' || item.type === '' || item.type === 'application/json',
  )
}

/** 画布点阵颜色：按解析后的主题取值，跟随系统时监听系统深浅色切换 */
function useDotColor(): string {
  const themeMode = useGraphStore((state) => state.preferences.themeMode)
  const [theme, setTheme] = useState(() => resolveTheme(themeMode))

  useEffect(() => {
    setTheme(resolveTheme(themeMode))
    if (themeMode !== 'system') return
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setTheme(resolveTheme('system'))
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [themeMode])

  return DOT_COLORS[theme]
}

/** 画布粘贴事件的最小结构：window 原生事件与 React 合成事件都满足 */
interface CanvasPasteEvent {
  target: EventTarget | null
  clipboardData: DataTransfer | null
  preventDefault: () => void
}

/** 空白画布上的指针状态：用于按漂移延迟/距离区分点击与拖动 */
interface PanePointerState {
  pointerId: number
  startX: number
  startY: number
  currentX: number
  currentY: number
  /** 最近一次移动的时间与坐标，用于松手时换算惯性速度 */
  lastX: number
  lastY: number
  lastTime: number
  velocityX: number
  velocityY: number
  monitoring: boolean
  panning: boolean
  timer: number | null
}

/** Ctrl + 左键框选会话：起点、基准选择与最近一次应用的命中签名 */
interface MarqueeState {
  pointerId: number
  startX: number
  startY: number
  baseIds: string[]
  signature: string
}

/** 框选矩形：相对画布容器的屏幕坐标 */
interface MarqueeRect {
  left: number
  top: number
  width: number
  height: number
}

/** 连接拖拽会话：起点节点与连接点、指针位置与当前吸附目标 */
interface ConnectionDragSession {
  nodeId: string
  side: ConnectionSide
  /** 起点连接点的画布坐标 */
  origin: { x: number; y: number }
  /** 指针的画布坐标（未吸附时的预览终点） */
  pointerFlow: { x: number; y: number }
  snappedNodeId: string | null
  snappedSide: ConnectionSide | null
  snappedAnchor: { x: number; y: number } | null
}

/** 预览线：用屏幕坐标绘制，起点每次按当前视口从画布坐标换算 */
interface ConnectionPreview {
  start: { x: number; y: number }
  end: { x: number; y: number }
  sourceSide: ConnectionSide
  targetSide: ConnectionSide
}

/** 收集一组节点及其全部后代 id（去重），用于拖动时同步移动 */
function collectSubtreeIds(cards: GraphFlowNode[], rootIds: string[]): string[] {
  const ids = [...new Set(rootIds)]
  for (let index = 0; index < ids.length; index += 1) {
    const parentId = ids[index]
    for (const card of cards) {
      if (card.data.node.parentId === parentId && !ids.includes(card.id)) ids.push(card.id)
    }
  }
  return ids
}

/** Shift 吸附：网格步长与边缘对齐阈值 */
const SNAP_GRID = 20
const SNAP_THRESHOLD = 8

/** 卡片实际尺寸：笔记使用自身宽高，聊天卡片折叠时只保留标题高度 */
function cardRectSize(
  card: GraphFlowNode,
  cardSize: { width: number; height: number },
  collapsedHeight = cardSize.height,
): { width: number; height: number } {
  const node = card.data.node
  if (node.nodeType === 'note') {
    return {
      width: node.width ?? cardSize.width,
      height: node.height ?? cardSize.height,
    }
  }
  return {
    width: cardSize.width,
    height: node.collapsed ? collapsedHeight : cardSize.height,
  }
}

/** 卡片在画布坐标中的矩形 */
function nodeRect(
  card: GraphFlowNode,
  cardSize: { width: number; height: number },
  collapsedHeight = cardSize.height,
): Rect {
  return {
    x: card.position.x,
    y: card.position.y,
    ...cardRectSize(card, cardSize, collapsedHeight),
  }
}

/** 点是否落在卡片矩形内（含边界） */
function pointInRect(point: { x: number; y: number }, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  )
}

/** 连线吸附半径：屏幕像素，按当前 zoom 换算到画布坐标 */
const CONNECTION_SNAP_SCREEN = 24

/** 在候选对齐线中找最近的偏移量；超过阈值的线忽略，无可用线时返回 0 */
function findSnapOffset(targets: number[], lines: number[]): number {
  let best: number | null = null
  for (const target of targets) {
    for (const line of lines) {
      const diff = line - target
      if (Math.abs(diff) > SNAP_THRESHOLD) continue
      if (best === null || Math.abs(diff) < Math.abs(best)) best = diff
    }
  }
  return best ?? 0
}

function ZoomPanel() {
  const { zoomIn, zoomOut, fitView } = useReactFlow()
  const { zoom } = useViewport()
  // 达到缩放上下限时禁用按钮，避免继续点击无反馈
  const atMax = zoom >= MAX_ZOOM - 0.001
  const atMin = zoom <= MIN_ZOOM + 0.001

  return (
    <div className="glass-surface mb-5 flex items-center gap-1 rounded-lg border border-subtle p-1">
      <PanelButton
        title="缩小"
        disabled={atMin}
        onClick={() => void zoomOut({ duration: 150 })}
      >
        <Minus size={14} />
      </PanelButton>
      <span className="w-10 text-center text-[12px] tabular-nums text-muted">
        {Math.round(zoom * 100)}%
      </span>
      <PanelButton
        title="放大"
        disabled={atMax}
        onClick={() => void zoomIn({ duration: 150 })}
      >
        <Plus size={14} />
      </PanelButton>
      <span className="mx-0.5 h-5 w-px bg-subtle" />
      <PanelButton title="复位视图" onClick={() => void fitView({ padding: 0.25, maxZoom: 1, duration: 300 })}>
        <Maximize size={14} />
      </PanelButton>
    </div>
  )
}

function PanelButton({
  title,
  onClick,
  disabled = false,
  children,
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={[
        'flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors duration-150',
        disabled
          ? 'cursor-not-allowed opacity-40'
          : 'hover:bg-ghost-border hover:text-ink',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

function CanvasInner() {
  const nodes = useGraphStore((state) => state.nodes)
  const edgesData = useGraphStore((state) => state.edges)
  const createStartCard = useGraphStore((state) => state.createStartCard)
  const createNoteFromPaste = useGraphStore((state) => state.createNoteFromPaste)
  const cardSize = useGraphStore((state) => state.cardSize)
  const preferences = useGraphStore((state) => state.preferences)
  const branchInputs = useGraphStore((state) => state.branchInputs)
  /** 新建分支卡片后的落点检测信号（一次性） */
  const layoutCheckNodeId = useGraphStore((state) => state.layoutCheckNodeId)
  const currentProjectId = useGraphStore((state) => state.currentProjectId)
  const project = useGraphStore((state) =>
    state.projects.find((item) => item.id === state.currentProjectId) ?? null,
  )
  const setSelected = useGraphStore((state) => state.setSelected)
  const setSelectedNodes = useGraphStore((state) => state.setSelectedNodes)
  const toggleSelected = useGraphStore((state) => state.toggleSelected)
  const clearSelection = useGraphStore((state) => state.clearSelection)
  const deleteSelected = useGraphStore((state) => state.deleteSelected)
  const toggleCollapsed = useGraphStore((state) => state.toggleCollapsed)
  const toggleBranchAbove = useGraphStore((state) => state.toggleBranchAbove)
  const toggleNoteMarkdown = useGraphStore((state) => state.toggleNoteMarkdown)
  const toggleNoteInContext = useGraphStore((state) => state.toggleNoteInContext)
  const selectedNodeIds = useGraphStore((state) => state.selectedNodeIds)
  const focusRequest = useGraphStore((state) => state.focusRequest)
  const savePosition = useGraphStore((state) => state.savePosition)
  const importProjectFile = useGraphStore((state) => state.importProjectFile)
  const updatePreferences = useGraphStore((state) => state.updatePreferences)
  const dotColor = useDotColor()

  const { fitView, setViewport, getViewport, getNodes, screenToFlowPosition, setCenter, getNode } =
    useReactFlow()
  const fittedProjectRef = useRef<string | null>(null)
  const viewportTimerRef = useRef<number | null>(null)
  /** 空格是否按下：由全局 spaceKey 提供，卡片内滚动也共用同一状态 */
  const spacePressed = useSpacePressed()
  /** 是否启用实验性触控板手势（设置 → 画布 → 指针 → 触摸板逻辑） */
  const trackpadEnabled = preferences.pointerMode === 'trackpad'
  /** 是否正在自定义平移：用于切换抓取光标 */
  const [isPanning, setIsPanning] = useState(false)
  /** 画布内搜索面板是否打开 */
  const [searchOpen, setSearchOpen] = useState(false)
  /** 拖入画布文件时的强调色提示 */
  const [dragActive, setDragActive] = useState(false)
  /** 自动整理插值中：给节点加合成层提示，减少逐帧重绘 */
  const [layoutAnimating, setLayoutAnimating] = useState(false)
  /** 是否正在拖动卡片：给画布外层加 class，供样式关闭拖动期间的重效果 */
  const [isNodeDragging, setIsNodeDragging] = useState(false)
  /** 右键菜单：nodeId 为 null 表示画布空白；newCard 表示双击空白直接展开新建菜单 */
  const [cardMenu, setCardMenu] = useState<{
    nodeId: string | null
    x: number
    y: number
    newCard?: boolean
  } | null>(null)
  // 菜单始终读取最新节点：折叠 / 勾选后菜单保持打开也能即时更新文案与选中态
  const menuNode = cardMenu
    ? (nodes.find((item) => item.id === cardMenu.nodeId)?.data.node ?? null)
    : null
  /** 节点类型索引：判断附件卡片是否与对话卡片串联（决定是否显示「卡片进入上下文」） */
  const nodeTypeById = useMemo(
    () => new Map(nodes.map((item) => [item.id, item.data.node.nodeType])),
    [nodes],
  )
  const menuNoteLinkedToChat =
    menuNode?.nodeType === 'note' &&
    edgesData.some(
      (edge) =>
        (edge.sourceId === menuNode.id && nodeTypeById.get(edge.targetId) === 'chat') ||
        (edge.targetId === menuNode.id && nodeTypeById.get(edge.sourceId) === 'chat'),
    )
  /** 空白处指针状态：按下坐标、延迟计时与是否已进入平移 */
  const pointerRef = useRef<PanePointerState | null>(null)
  /** Ctrl + 左键框选会话 */
  const marqueeRef = useRef<MarqueeState | null>(null)
  /** 框选矩形覆盖层；为 null 时不渲染 */
  const [marqueeRect, setMarqueeRect] = useState<MarqueeRect | null>(null)
  /** 平移开始时的视口，位移按屏幕像素累加 */
  const panStartViewportRef = useRef<{ x: number; y: number; zoom: number } | null>(null)
  /** 平移结束后抑制随后的空白点击，避免误清空选择 */
  const suppressPaneClickRef = useRef(false)
  /** 画布外层容器，平移时在此元素上捕获指针 */
  const containerRef = useRef<HTMLDivElement | null>(null)
  /** 最近一次指针位置（client 坐标）：画布粘贴时用于确定落点 */
  const lastPointerClientRef = useRef({
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
  })
  /** 上一次空白点击的时间与位置：用于按设置的双击间隔手动判定 */
  const lastClickRef = useRef<{ time: number; x: number; y: number } | null>(null)
  /** 拖拽开始时的移动集合基准坐标，键为节点 id */
  const dragOriginRef = useRef<{
    rootId: string
    positions: Map<string, { x: number; y: number }>
  } | null>(null)
  /** 本次拖动的偏移：每次 onNodeDrag 立即写回 store，直接跟随指针 */
  const dragPendingRef = useRef<{ x: number; y: number } | null>(null)
  /** 拖拽结束时间：抑制拖拽后的 click 把多选收缩成单选 */
  const lastDragEndRef = useRef(0)
  /** 空格手动平移：记录起始指针与按下时的视口 */
  const spacePanRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    viewport: { x: number; y: number; zoom: number }
    lastX: number
    lastY: number
    lastTime: number
    velocityX: number
    velocityY: number
  } | null>(null)
  /** 平移惯性动画帧 */
  const inertiaRef = useRef<number | null>(null)
  /** 自动整理位置动画帧与取消标记 */
  const layoutAnimationRef = useRef<number | null>(null)
  const layoutCanceledRef = useRef(false)
  /** 笔记连线预览：当前会话与淡出状态 */
  const [connectionPreview, setConnectionPreview] = useState<ConnectionPreview | null>(null)
  const [connectionPreviewLeaving, setConnectionPreviewLeaving] = useState(false)
  const connectionPreviewTimerRef = useRef<number | null>(null)
  const connectionDragRef = useRef<ConnectionDragSession | null>(null)
  /** 当前 hover 的笔记连接线 id，供 Delete 删除 */
  const hoveredLinkRef = useRef<string | null>(null)
  /** 滚轮/触控板手势会话：一次连续手势沿用首次判定，避免指针移到卡片上后改变行为 */
  const wheelSessionRef = useRef<{
    kind: 'trackpad' | 'mouse'
    mode: 'pan' | 'native'
    lastAt: number
  } | null>(null)
  /** 触控板运动状态：待消费位移与缩放目标由统一的动画帧循环插值，保证全向平滑 */
  const wheelMotionRef = useRef<{
    frame: number | null
    panX: number
    panY: number
    zoomTarget: number | null
    zoomAnchorX: number
    zoomAnchorY: number
    lastPanAt: number
    velocityX: number
    velocityY: number
  }>({
    frame: null,
    panX: 0,
    panY: 0,
    zoomTarget: null,
    zoomAnchorX: 0,
    zoomAnchorY: 0,
    lastPanAt: 0,
    velocityX: 0,
    velocityY: 0,
  })
  /** 连线拖拽结束时间：抑制随后补发的 click 改变选中态 */
  const lastConnectionDragEndRef = useRef(0)

  // 空格按住时左键可平移（由 capture 逻辑接管）；平时只有中键平移，左键空白用于拖动/点击判定

  /** 系统减弱动态时禁用惯性滑行与自动整理插值 */
  const prefersReducedMotion = useCallback(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  )

  // Ctrl/Cmd+F：打开画布内搜索；设置等模态浮层打开时保留浏览器原生查找
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() !== 'f') return
      if (document.querySelector('[data-modal-open="true"]')) return
      event.preventDefault()
      setSearchOpen(true)
      // 面板已打开时再次按快捷键：重新聚焦并全选关键词
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-search-panel="canvas"] textarea',
      )
      input?.focus()
      input?.select()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // 搜索命中跳转：镜头对准命中字段；单击只平移（保持当前缩放），双击恢复可读缩放
  useEffect(() => {
    if (!focusRequest) return
    const storeNode = useGraphStore
      .getState()
      .nodes.find((item) => item.id === focusRequest.nodeId)
    if (!storeNode) return

    let frame = 0
    let raf = 0
    const move = () => {
      const viewport = getViewport()
      const measured = getNode(focusRequest.nodeId)?.measured
      const width = measured?.width ?? storeNode.data.node.width ?? cardSize.width
      // 折叠卡片按标题高度兜底；优先使用实际测量高度
      const fallbackHeight = storeNode.data.node.collapsed
        ? collapsedCardHeight(preferences.cardFontSize)
        : cardSize.height
      const height = measured?.height ?? storeNode.data.node.height ?? fallbackHeight

      // 缩放策略：keep 保持、reset 至少 100%、fit 让整张卡片落在视口 82% 内
      let zoom = viewport.zoom
      if (focusRequest.zoom === 'reset') {
        zoom = Math.max(viewport.zoom, 1)
      } else if (focusRequest.zoom === 'fit') {
        const element = containerRef.current
        const viewWidth = element?.clientWidth ?? window.innerWidth
        const viewHeight = element?.clientHeight ?? window.innerHeight
        const fit = Math.min((viewWidth * 0.82) / width, (viewHeight * 0.82) / height, 1)
        zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fit))
      }

      // 优先对准卡片内正在闪烁的关键词本身，让高亮内容落在镜头中央
      const nodeElement = document.querySelector(
        `.react-flow__node[data-id="${focusRequest.nodeId}"]`,
      )
      const markElement = nodeElement?.querySelector<HTMLElement>('mark.search-flash')
      // 高亮由子组件挂载：命中词还没渲染时等几帧再测量，避免用旧位置定位
      if (nodeElement && !markElement && focusRequest.query.trim() && frame < 12) {
        frame += 1
        raf = window.requestAnimationFrame(move)
        return
      }
      const markRect = markElement?.getBoundingClientRect()
      if (markRect && markRect.width > 0 && markRect.height > 0) {
        const center = screenToFlowPosition({
          x: markRect.left + markRect.width / 2,
          y: markRect.top + markRect.height / 2,
        })
        void setCenter(center.x, center.y, { zoom, duration: 300 })
        return
      }

      // 没有可用的高亮（如命中画布名）时退回命中字段容器
      const fieldElement = nodeElement?.querySelector<HTMLElement>(
        `[data-search-field="${focusRequest.field}"]`,
      )
      const rect = fieldElement?.getBoundingClientRect()
      if (rect && rect.width > 0 && rect.height > 0) {
        const center = screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        })
        void setCenter(center.x, center.y, { zoom, duration: 300 })
        return
      }

      // 跨画布跳转时节点可能还没挂载：等待几帧再测量，仍找不到就退回卡片中心
      if (!nodeElement && frame < 12) {
        frame += 1
        raf = window.requestAnimationFrame(move)
        return
      }
      void setCenter(
        storeNode.data.node.x + width / 2,
        storeNode.data.node.y + height / 2,
        { zoom, duration: 300 },
      )
    }

    raf = window.requestAnimationFrame(move)
    return () => window.cancelAnimationFrame(raf)
  }, [
    focusRequest,
    cardSize.width,
    cardSize.height,
    preferences.cardFontSize,
    getNode,
    getViewport,
    screenToFlowPosition,
    setCenter,
  ])

  /** 记录连接线 hover：Delete 时只删除当前悬停的那条连线 */
  const handleConnectionHover = useCallback((linkId: string | null) => {
    hoveredLinkRef.current = linkId
  }, [])

  // 悬停连线时按 Delete：capture 阶段拦截，避免 App 的全局 Delete 删除卡片
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const linkId = hoveredLinkRef.current
      if (event.key !== 'Delete' || !linkId) return
      const active = document.activeElement as HTMLElement | null
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      hoveredLinkRef.current = null
      const state = useGraphStore.getState()
      // 通用连接直接删边；旧 NoteLink id 走兼容接口
      if (state.edges.some((edge) => edge.id === linkId)) {
        void state.deleteEdge(linkId)
      } else {
        state.pushUndo('删除连接')
        void state.deleteNoteLink(linkId)
      }
    }
    // capture 阶段先于 App 的 window 冒泡监听
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  /**
   * 从连接点开始一次连线拖拽：记录起点并挂载全局指针监听，
   * 预览线、吸附与松手判定都在这里完成。
   */
  const beginConnectionDrag = useCallback(
    (payload: ConnectionStartPayload) => {
      if (connectionDragRef.current) return
      const initialState = useGraphStore.getState()
      const card = initialState.nodes.find((item) => item.id === payload.nodeId)
      const container = containerRef.current
      if (!card || !container) return

      const rect = nodeRect(
        card,
        initialState.cardSize,
        collapsedCardHeight(initialState.preferences.cardFontSize),
      )
      // 连接点尺寸随卡片字号缩放，端点必须用同一比例计算圆心
      const linkScale = (initialState.preferences.cardFontSize || 14) / 14
      const origin = connectionAnchor(rect, payload.side, linkScale)
      const bounds = container.getBoundingClientRect()

      /** 画布坐标 → 画布容器内的屏幕坐标，按当前视口换算 */
      const toScreen = (point: { x: number; y: number }) => {
        const viewport = getViewport()
        return {
          x: point.x * viewport.zoom + viewport.x,
          y: point.y * viewport.zoom + viewport.y,
        }
      }

      /** 找指针附近最近的可连接点：指针落在卡片矩形内或连接点 24px 内吸附 */
      const findSnap = (
        pointerFlow: { x: number; y: number },
        zoom: number,
      ): {
        nodeId: string
        side: ConnectionSide
        anchor: { x: number; y: number }
      } | null => {
        const current = useGraphStore.getState()
        const collapsedHeight = collapsedCardHeight(current.preferences.cardFontSize)
        const scale = (current.preferences.cardFontSize || 14) / 14
        let best: {
          nodeId: string
          side: ConnectionSide
          anchor: { x: number; y: number }
        } | null = null
        let bestDistance = CONNECTION_SNAP_SCREEN + 1
        // 指针整张卡片范围内优先吸附；多张卡片重叠时取连接点最近者
        let inside: {
          nodeId: string
          side: ConnectionSide
          anchor: { x: number; y: number }
        } | null = null
        let insideDistance = Number.POSITIVE_INFINITY
        for (const item of current.nodes) {
          if (item.id === payload.nodeId) continue
          const targetRect = nodeRect(item, current.cardSize, collapsedHeight)
          for (const side of ['left', 'right'] as const) {
            const anchor = connectionAnchor(targetRect, side, scale)
            const distance =
              Math.hypot(anchor.x - pointerFlow.x, anchor.y - pointerFlow.y) * zoom
            if (distance <= CONNECTION_SNAP_SCREEN && distance < bestDistance) {
              bestDistance = distance
              best = { nodeId: item.id, side, anchor }
            }
            if (pointInRect(pointerFlow, targetRect) && distance < insideDistance) {
              insideDistance = distance
              inside = { nodeId: item.id, side, anchor }
            }
          }
        }
        return inside ?? best
      }

      /** 命中任意目标卡片的矩形（用于松手时不需要精确落在连接点） */
      const findNodeAt = (pointerFlow: { x: number; y: number }): GraphFlowNode | null => {
        const current = useGraphStore.getState()
        const collapsedHeight = collapsedCardHeight(current.preferences.cardFontSize)
        // 后创建的节点通常在上层，倒序命中
        for (let index = current.nodes.length - 1; index >= 0; index -= 1) {
          const item = current.nodes[index]
          if (item.id === payload.nodeId) continue
          if (pointInRect(pointerFlow, nodeRect(item, current.cardSize, collapsedHeight))) {
            return item
          }
        }
        return null
      }

      connectionDragRef.current = {
        nodeId: payload.nodeId,
        side: payload.side,
        origin,
        pointerFlow: screenToFlowPosition({ x: payload.clientX, y: payload.clientY }),
        snappedNodeId: null,
        snappedSide: null,
        snappedAnchor: null,
      }

      // 上一次的淡出计时未结束时先清掉，新的预览立即出现
      if (connectionPreviewTimerRef.current !== null) {
        window.clearTimeout(connectionPreviewTimerRef.current)
        connectionPreviewTimerRef.current = null
      }
      setConnectionPreviewLeaving(false)
      setConnectionPreview({
        start: toScreen(origin),
        end: {
          x: payload.clientX - bounds.left,
          y: payload.clientY - bounds.top,
        },
        sourceSide: payload.side,
        targetSide: payload.side === 'left' ? 'right' : 'left',
      })
      setConnectionDragSignal({
        active: true,
        sourceNodeId: payload.nodeId,
        sourceSide: payload.side,
        snappedNodeId: null,
        snappedSide: null,
      })

      const handleMove = (event: PointerEvent) => {
        const session = connectionDragRef.current
        if (!session) return
        const pointerFlow = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        const zoom = getViewport().zoom
        const snapped = findSnap(pointerFlow, zoom)
        session.pointerFlow = pointerFlow
        session.snappedNodeId = snapped?.nodeId ?? null
        session.snappedSide = snapped?.side ?? null
        session.snappedAnchor = snapped?.anchor ?? null
        const endFlow = snapped ? snapped.anchor : pointerFlow
        setConnectionPreview({
          start: toScreen(session.origin),
          end: toScreen(endFlow),
          sourceSide: session.side,
          targetSide:
            snapped?.side ?? (session.side === 'left' ? 'right' : 'left'),
        })
        setConnectionDragSignal({
          active: true,
          sourceNodeId: session.nodeId,
          sourceSide: session.side,
          snappedNodeId: session.snappedNodeId,
          snappedSide: session.snappedSide,
        })
      }

      /** 同一对卡片只保留一条连接：已存在（任意方向）再拖一次即断开 */
      const toggleConnection = (targetId: string) => {
        const current = useGraphStore.getState()
        const existing = current.edges.find(
          (edge) =>
            (edge.sourceId === payload.nodeId && edge.targetId === targetId) ||
            (edge.sourceId === targetId && edge.targetId === payload.nodeId),
        )
        if (existing) {
          void current.deleteEdge(existing.id)
          return
        }
        void current.createEdge(payload.nodeId, targetId)
      }

      const finish = (event: PointerEvent | null) => {
        const session = connectionDragRef.current
        if (!session) return
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', handleUp)
        window.removeEventListener('pointercancel', handleCancel)
        connectionDragRef.current = null
        // 抑制松手后补发的 click，避免误改选中态或清空选择
        lastConnectionDragEndRef.current = performance.now()

        const zoom = getViewport().zoom
        const pointerFlow = event
          ? screenToFlowPosition({ x: event.clientX, y: event.clientY })
          : session.pointerFlow
        // 松手时重新判定吸附：优先命中被吸附的连接点
        const snapped = event
          ? findSnap(pointerFlow, zoom)
          : session.snappedNodeId && session.snappedAnchor
            ? {
                nodeId: session.snappedNodeId,
                side: session.snappedSide ?? 'left',
                anchor: session.snappedAnchor,
              }
            : null
        const targetNode = snapped?.nodeId
          ? null
          : findNodeAt(pointerFlow)
        const targetId = snapped?.nodeId ?? targetNode?.id ?? null
        const targetAnchor = snapped?.anchor ??
          (targetNode
            ? connectionAnchor(
                nodeRect(
                  targetNode,
                  useGraphStore.getState().cardSize,
                  collapsedCardHeight(useGraphStore.getState().preferences.cardFontSize),
                ),
                (session.side === 'left' ? 'right' : 'left'),
                (useGraphStore.getState().preferences.cardFontSize || 14) / 14,
              )
            : pointerFlow)
        const endFlow = targetId ? targetAnchor : pointerFlow

        // 结束高亮；预览线保留 140ms 做淡出
        setConnectionDragSignal({
          active: false,
          sourceNodeId: null,
          sourceSide: null,
          snappedNodeId: null,
          snappedSide: null,
        })
        setConnectionPreview({
          start: toScreen(session.origin),
          end: toScreen(endFlow),
          sourceSide: session.side,
          targetSide: session.snappedSide ?? (session.side === 'left' ? 'right' : 'left'),
        })
        setConnectionPreviewLeaving(true)
        if (connectionPreviewTimerRef.current !== null) {
          window.clearTimeout(connectionPreviewTimerRef.current)
        }
        connectionPreviewTimerRef.current = window.setTimeout(() => {
          connectionPreviewTimerRef.current = null
          setConnectionPreview(null)
          setConnectionPreviewLeaving(false)
        }, 140)

        if (targetId) {
          toggleConnection(targetId)
        } else if (event) {
          // 仅当松手位置仍在画布容器内时触发「松开连接线逻辑」
          const releasedOnCanvas =
            event.clientX >= bounds.left &&
            event.clientX <= bounds.right &&
            event.clientY >= bounds.top &&
            event.clientY <= bounds.bottom
          const action = useGraphStore.getState().preferences.noteLinkReleaseAction
          const shouldOpen =
            releasedOnCanvas &&
            (action === 'note' || (action === 'shift-note' && event.shiftKey))
          if (shouldOpen) {
            setCardMenu({
              nodeId: null,
              x: event.clientX,
              y: event.clientY,
              newCard: true,
            })
          }
        }
      }

      const handleUp = (event: PointerEvent) => finish(event)
      const handleCancel = () => finish(null)

      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', handleUp)
      window.addEventListener('pointercancel', handleCancel)
    },
    [getViewport, screenToFlowPosition],
  )

  // 节点内连接点按下后广播开始事件
  useEffect(() => {
    const handleStart = (event: Event) => {
      beginConnectionDrag((event as CustomEvent<ConnectionStartPayload>).detail)
    }
    window.addEventListener(CONNECTION_START_EVENT, handleStart)
    return () => window.removeEventListener(CONNECTION_START_EVENT, handleStart)
  }, [beginConnectionDrag])

  /** 停止当前平移惯性动画 */
  const stopInertia = useCallback(() => {
    if (inertiaRef.current !== null) {
      window.cancelAnimationFrame(inertiaRef.current)
      inertiaRef.current = null
    }
  }, [])

  /** 松手后按指针速度继续滑行，速度指数衰减，再次按下立即停止 */
  const startInertia = useCallback(
    (velocityX: number, velocityY: number) => {
      if (!preferences.panInertiaEnabled || prefersReducedMotion()) return
      // 惯性系数缩放松手速度：越大滑行越远
      let vx = velocityX * preferences.panInertiaCoefficient
      let vy = velocityY * preferences.panInertiaCoefficient
      if (Math.hypot(vx, vy) < 0.12) return
      const viewport = getViewport()
      let x = viewport.x
      let y = viewport.y
      let last = performance.now()
      let lastFrameAt = 0
      const step = (now: number) => {
        // 高刷新率屏幕上把惯性计算限制在 60Hz，避免多余的状态写回
        if (now - lastFrameAt < 16) {
          inertiaRef.current = window.requestAnimationFrame(step)
          return
        }
        lastFrameAt = now
        const dt = Math.min(now - last, 32)
        last = now
        x += vx * dt
        y += vy * dt
        // 每 16ms 衰减到 94%，约 300ms 内停下
        const decay = Math.pow(0.94, dt / 16)
        vx *= decay
        vy *= decay
        void setViewport({ x, y, zoom: viewport.zoom }, { duration: 0 })
        if (Math.hypot(vx, vy) > 0.05) {
          inertiaRef.current = window.requestAnimationFrame(step)
        } else {
          inertiaRef.current = null
        }
      }
      inertiaRef.current = window.requestAnimationFrame(step)
    },
    [
      getViewport,
      prefersReducedMotion,
      preferences.panInertiaCoefficient,
      preferences.panInertiaEnabled,
      setViewport,
    ],
  )

  /** 点状画布 + Shift：把视口位移吸附到点阵步长，保证点阵落在整数网格 */
  const snapPan = useCallback(
    (x: number, y: number, zoom: number, shift: boolean) => {
      if (!shift || preferences.canvasStyle !== 'dots') return { x, y }
      const step = CANVAS_DOT_GAP * zoom
      if (step <= 0) return { x, y }
      return { x: Math.round(x / step) * step, y: Math.round(y / step) * step }
    },
    [preferences.canvasStyle],
  )

  /**
   * 滚轮缩放导致视口变化后重新校准平移基准：
   * 记录「当前指针位置 ↔ 最新视口」，拖动继续按增量换算，避免缩放后回弹或抖动；
   * 同时清零速度，松手时不会误触发惯性。
   */
  const recalibratePanBaseline = useCallback(
    (pointerX: number, pointerY: number) => {
      const viewport = getViewport()
      const now = performance.now()

      const spacePan = spacePanRef.current
      if (spacePan) {
        spacePan.startX = pointerX
        spacePan.startY = pointerY
        spacePan.viewport = viewport
        spacePan.lastX = pointerX
        spacePan.lastY = pointerY
        spacePan.lastTime = now
        spacePan.velocityX = 0
        spacePan.velocityY = 0
      }

      const panePan = pointerRef.current
      if (panePan?.panning) {
        panePan.startX = pointerX
        panePan.startY = pointerY
        panePan.lastX = pointerX
        panePan.lastY = pointerY
        panePan.lastTime = now
        panePan.velocityX = 0
        panePan.velocityY = 0
        panStartViewportRef.current = viewport
      }
    },
    [getViewport],
  )

  /**
   * 触控板与鼠标滚轮分流：
   * - 双指捏合：浏览器会为捏合事件附带 ctrlKey / metaKey，始终缩放画布，并以指针为锚点；
   * - 双指滑动：平移画布；按住空格时与「空格 + 左键拖动」一致，可滚动区域也一律平移；
   * - 手势会话：一次连续滑动只判定一次类型与目标，指针中途经过卡片、猜你想问也不会
   *   突然变成缩放或滚动；首条事件被误判为鼠标滚轮时，用后续高频事件自动纠正；
   * - 运动跟随：平移直接消费手势位移（不做平滑 / 阻尼），缩放按帧向目标逼近；松手后是否滑行
   *   由「设置 → 显示 → 画布拖动惯性」决定；
   * - 可滚动区域：手势始于卡片正文等 `.nowheel` 区域时保留纵向原生滚动，横向滑动只吞掉事件，
   *   避免浏览器把它识别成前进 / 后退手势；
   * - 鼠标滚轮：未按空格时，可滚动区域走原生滚动、其余区域交给 React Flow 缩放；按住空格时仍缩放。
   * React 的 wheel 监听是 passive 的无法 preventDefault，改用原生监听 + 捕获阶段。
   */
  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    /** 运动状态对象：effect 内持有同一引用，清理时不再读取 ref.current */
    const motion = wheelMotionRef.current

    /** 超过该间隔视为一次新手势 */
    const SESSION_GAP = 200
    /** 高频连续事件只可能来自触控板，用于纠正首条事件被误判为鼠标滚轮的情况 */
    const HIGH_FREQUENCY_GAP = 30
    /** 缩放每帧向目标靠近的比例 */
    const ZOOM_EASE = 0.35
    /** 手势结束后的静默时间：超过后才按设置触发惯性滑行 */
    const RELEASE_IDLE_MS = 90

    /** 鼠标滚轮：行模式，或单轴整刻度（Chrome 通常为 100，部分环境为 120） */
    const isMouseWheel = (event: WheelEvent) => {
      if (event.deltaMode !== 0) return true
      if (Math.abs(event.deltaX) > 0) return false
      const step = Math.abs(event.deltaY)
      return step >= 100 && (step % 100 === 0 || step % 120 === 0)
    }

    function scheduleMotion() {
      if (motion.frame !== null) return
      motion.frame = window.requestAnimationFrame(stepMotion)
    }

    /** 按帧消费待处理位移与缩放目标；剩余部分留到下一帧，保证全向且连续 */
    function stepMotion(now: number) {
      motion.frame = null
      const viewport = getViewport()
      let x = viewport.x
      let y = viewport.y
      let zoom = viewport.zoom
      let moved = false

      // 平移：直接消费全部待处理位移，双指移动与画布一一对应，不做平滑 / 阻尼
      if (motion.panX !== 0 || motion.panY !== 0) {
        x += motion.panX
        y += motion.panY
        motion.panX = 0
        motion.panY = 0
        moved = true
      }

      // 缩放：向目标缩放插值，锚点保持为最近一次捏合位置
      if (motion.zoomTarget !== null) {
        const target = motion.zoomTarget
        const next = zoom + (target - zoom) * ZOOM_EASE
        const nextZoom = Math.abs(target - next) < 0.0005 ? target : next
        const ratio = nextZoom / zoom
        x = motion.zoomAnchorX - (motion.zoomAnchorX - x) * ratio
        y = motion.zoomAnchorY - (motion.zoomAnchorY - y) * ratio
        zoom = nextZoom
        if (nextZoom === target) motion.zoomTarget = null
        moved = true
      }

      if (moved) void setViewport({ x, y, zoom }, { duration: 0 })

      // 还有未消费的位移 / 缩放，继续下一帧
      if (motion.panX !== 0 || motion.panY !== 0 || motion.zoomTarget !== null) {
        scheduleMotion()
        return
      }
      // 静默窗口内继续等待：避免事件间隙被误判成松手
      if (motion.lastPanAt > 0 && now - motion.lastPanAt < RELEASE_IDLE_MS) {
        scheduleMotion()
        return
      }
      // 手势结束：按设置与惯性系数继续滑行（关闭时为空操作）
      if (motion.lastPanAt > 0) {
        motion.lastPanAt = 0
        startInertia(motion.velocityX, motion.velocityY)
      }
    }

    const handleWheel = (event: WheelEvent) => {
      // 缩放由 React Flow 在本次事件中完成，下一帧再按当前指针位置重设平移基准
      const recalibrateLater = () => {
        const pointerX = event.clientX
        const pointerY = event.clientY
        window.requestAnimationFrame(() => recalibratePanBaseline(pointerX, pointerY))
      }

      // 鼠标模式（默认）：保持标准滚轮逻辑，不启用触控板手势分流
      if (!trackpadEnabled) {
        // 空格按住时滚轮缩放画布，并阻止可滚动区域的原生滚动
        if (spacePressed) {
          event.preventDefault()
          stopInertia()
          recalibrateLater()
          return
        }
        const target = event.target as Element | null
        if (target?.closest('.nowheel')) return
        stopInertia()
        // 鼠标滚轮与捏合缩放都交给 React Flow
        recalibrateLater()
        return
      }

      // 双指捏合：更新缩放目标，由动画帧插值逼近；指针位置作为缩放锚点
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        event.stopPropagation()
        stopInertia()
        // 捏合结束后重新开始手势会话，避免沿用捏合前的滑动判定
        wheelSessionRef.current = null
        // 清掉上一段平移的待处理位移与速度，避免捏合结束后误触发滑行
        motion.panX = 0
        motion.panY = 0
        motion.lastPanAt = 0
        motion.velocityX = 0
        motion.velocityY = 0
        const rect = element.getBoundingClientRect()
        motion.zoomAnchorX = event.clientX - rect.left
        motion.zoomAnchorY = event.clientY - rect.top
        const base = motion.zoomTarget ?? getViewport().zoom
        // 比 d3-zoom 默认曲线更灵敏，触控板捏合能快速响应
        const factor = Math.pow(2, -event.deltaY * 0.01)
        motion.zoomTarget = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, base * factor))
        scheduleMotion()
        return
      }

      const target = event.target as Element | null
      const overScrollable = !!target?.closest('.nowheel')
      /** 触控板手势的目标：空格优先平移；否则可滚动区域保留原生滚动 */
      const trackpadMode = (): 'pan' | 'native' =>
        spacePressed || !overScrollable ? 'pan' : 'native'

      // 一次连续手势只判定一次：指针中途移到卡片 / 猜你想问上，行为保持不变
      const now = performance.now()
      const previous = wheelSessionRef.current
      const gap = previous ? now - previous.lastAt : Number.POSITIVE_INFINITY
      let kind: 'trackpad' | 'mouse'
      let mode: 'pan' | 'native'
      if (previous && gap < SESSION_GAP) {
        kind = previous.kind
        mode = previous.mode
        // 首条事件被判成鼠标滚轮后紧跟着高频事件，说明是触控板，立即纠正
        if (kind === 'mouse' && gap < HIGH_FREQUENCY_GAP) {
          kind = 'trackpad'
          mode = trackpadMode()
        }
      } else {
        kind = isMouseWheel(event) ? 'mouse' : 'trackpad'
        mode = trackpadMode()
      }
      wheelSessionRef.current = { kind, mode, lastAt: now }

      // 鼠标滚轮：保持原有行为
      if (kind === 'mouse') {
        if (spacePressed) {
          event.preventDefault()
          stopInertia()
          recalibrateLater()
          return
        }
        if (overScrollable) return
        stopInertia()
        // 鼠标滚轮缩放交给 React Flow
        recalibrateLater()
        return
      }

      // 触控板：空格按下或手势始于画布 → 平移画布（手势期间不再响应缩放）
      if (spacePressed || mode === 'pan') {
        event.preventDefault()
        event.stopPropagation()
        stopInertia()
        // 新手势重置速度，避免沿用上一次滑动的惯性
        if (!previous || gap >= SESSION_GAP) {
          motion.velocityX = 0
          motion.velocityY = 0
        }
        const dt = motion.lastPanAt ? Math.max(now - motion.lastPanAt, 4) : 16
        motion.velocityX = motion.velocityX * 0.65 + (-event.deltaX / dt) * 0.35
        motion.velocityY = motion.velocityY * 0.65 + (-event.deltaY / dt) * 0.35
        motion.lastPanAt = now
        motion.panX -= event.deltaX
        motion.panY -= event.deltaY
        scheduleMotion()
        return
      }

      // 手势始于可滚动区域：纵向保留原生滚动；横向不滚动内容，
      // 但要吞掉事件，避免浏览器把它识别成前进 / 后退手势
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    element.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    return () => {
      element.removeEventListener('wheel', handleWheel, { capture: true })
      if (motion.frame !== null) {
        window.cancelAnimationFrame(motion.frame)
        motion.frame = null
      }
      motion.panX = 0
      motion.panY = 0
      motion.zoomTarget = null
      motion.lastPanAt = 0
      wheelSessionRef.current = null
    }
  }, [getViewport, recalibratePanBaseline, setViewport, spacePressed, startInertia, stopInertia, trackpadEnabled])

  // 空白处拖动：按下后经过漂移延迟开始检测，位移超过漂移距离才进入平移
  const startPan = useCallback(
    (state: PanePointerState) => {
      if (state.panning) return
      try {
        containerRef.current?.setPointerCapture(state.pointerId)
      } catch {
        // 指针已在窗口外松开时无法捕获，放弃本次平移
        pointerRef.current = null
        return
      }
      state.panning = true
      // 平移开始后清空点击记录，避免与之前的一次点击误判为双击
      lastClickRef.current = null
      panStartViewportRef.current = getViewport()
      suppressPaneClickRef.current = true
      setIsPanning(true)
    },
    [getViewport],
  )

  // Ctrl + 左键框选：把屏幕矩形换算为画布坐标，返回与矩形相交的对话 / 附件卡片
  const marqueeHitIds = useCallback(
    (startX: number, startY: number, endX: number, endY: number) => {
      const topLeft = screenToFlowPosition({
        x: Math.min(startX, endX),
        y: Math.min(startY, endY),
      })
      const bottomRight = screenToFlowPosition({
        x: Math.max(startX, endX),
        y: Math.max(startY, endY),
      })
      const box = {
        left: Math.min(topLeft.x, bottomRight.x),
        right: Math.max(topLeft.x, bottomRight.x),
        top: Math.min(topLeft.y, bottomRight.y),
        bottom: Math.max(topLeft.y, bottomRight.y),
      }
      return getNodes()
        .filter((node) => node.type === 'card' || node.type === 'note')
        .filter((node) => {
          const width = node.measured?.width ?? node.width ?? 0
          const height = node.measured?.height ?? node.height ?? 0
          return (
            node.position.x < box.right &&
            node.position.x + width > box.left &&
            node.position.y < box.bottom &&
            node.position.y + height > box.top
          )
        })
        .map((node) => node.id)
    },
    [getNodes, screenToFlowPosition],
  )

  /** 更新框选覆盖层（相对画布容器的屏幕坐标） */
  const updateMarqueeRect = useCallback((currentX: number, currentY: number) => {
    const state = marqueeRef.current
    const element = containerRef.current
    if (!state || !element) return
    const bounds = element.getBoundingClientRect()
    setMarqueeRect({
      left: Math.min(state.startX, currentX) - bounds.left,
      top: Math.min(state.startY, currentY) - bounds.top,
      width: Math.abs(currentX - state.startX),
      height: Math.abs(currentY - state.startY),
    })
  }, [])

  /** 拖动过程中实时框选：在按下时的基准选择上追加命中卡片 */
  const applyMarqueeSelection = useCallback(
    (currentX: number, currentY: number) => {
      const state = marqueeRef.current
      if (!state) return
      const moved = Math.hypot(currentX - state.startX, currentY - state.startY)
      if (moved <= preferences.dragDriftDistance) return
      const hits = marqueeHitIds(state.startX, state.startY, currentX, currentY)
      const baseSet = new Set(state.baseIds)
      const ids = [...state.baseIds, ...hits.filter((id) => !baseSet.has(id))]
      const signature = ids.join('|')
      if (signature === state.signature) return
      state.signature = signature
      setSelectedNodes(ids)
    },
    [marqueeHitIds, preferences.dragDriftDistance, setSelectedNodes],
  )

  /** 开始 Ctrl + 左键框选 */
  const startMarquee = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const element = containerRef.current
      if (!element) return
      try {
        element.setPointerCapture(event.pointerId)
      } catch {
        return
      }
      marqueeRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        baseIds: [...selectedNodeIds],
        signature: '',
      }
      suppressPaneClickRef.current = true
      lastClickRef.current = null
      setCardMenu(null)
      updateMarqueeRect(event.clientX, event.clientY)
    },
    [selectedNodeIds, updateMarqueeRect],
  )

  /** 结束框选：位移过小视为 Ctrl + 空白单击，否则收敛为最终交集选择 */
  const finishMarquee = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = marqueeRef.current
      if (!state || event.pointerId !== state.pointerId) return false
      const moved = Math.hypot(event.clientX - state.startX, event.clientY - state.startY)
      if (moved <= preferences.dragDriftDistance) {
        setSelectedNodes([])
      } else {
        const hits = marqueeHitIds(state.startX, state.startY, event.clientX, event.clientY)
        const baseSet = new Set(state.baseIds)
        setSelectedNodes([...state.baseIds, ...hits.filter((id) => !baseSet.has(id))])
      }
      marqueeRef.current = null
      const element = containerRef.current
      if (element?.hasPointerCapture(state.pointerId)) {
        element.releasePointerCapture(state.pointerId)
      }
      setMarqueeRect(null)
      return true
    },
    [marqueeHitIds, preferences.dragDriftDistance, setSelectedNodes],
  )

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // 新的按压立即终止上一次平移惯性
      stopInertia()
      suppressPaneClickRef.current = false
      if (event.button !== 0 || spacePressed) return
      // 只在真正的画布空白处启动指针判定；点到卡片/输入框时清除未完成的双击记录
      if (!(event.target as HTMLElement).classList.contains('react-flow__pane')) {
        lastClickRef.current = null
        return
      }

      // Ctrl / Cmd + 左键拖动：框选卡片，不进入平移或双击判定
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        startMarquee(event)
        return
      }

      const state: PanePointerState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        currentX: event.clientX,
        currentY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        lastTime: performance.now(),
        velocityX: 0,
        velocityY: 0,
        // 延迟为 0 时按下即开始检测
        monitoring: preferences.dragDriftDelayMs <= 0,
        panning: false,
        timer: null,
      }

      if (preferences.dragDriftDelayMs > 0) {
        state.timer = window.setTimeout(() => {
          if (pointerRef.current !== state) return
          state.monitoring = true
          const moved = Math.hypot(
            state.currentX - state.startX,
            state.currentY - state.startY,
          )
          if (moved > preferences.dragDriftDistance) startPan(state)
        }, preferences.dragDriftDelayMs)
      }

      pointerRef.current = state
    },
    [preferences.dragDriftDelayMs, preferences.dragDriftDistance, spacePressed, startMarquee, startPan, stopInertia],
  )

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (marqueeRef.current) {
        if (event.pointerId !== marqueeRef.current.pointerId) return
        updateMarqueeRect(event.clientX, event.clientY)
        applyMarqueeSelection(event.clientX, event.clientY)
        return
      }

      const state = pointerRef.current
      if (!state || event.pointerId !== state.pointerId) return

      state.currentX = event.clientX
      state.currentY = event.clientY

      if (!state.panning) {
        // 漂移延迟结束前不检测；结束后位移超过阈值即开始平移
        if (!state.monitoring) return
        const moved = Math.hypot(
          event.clientX - state.startX,
          event.clientY - state.startY,
        )
        if (moved > preferences.dragDriftDistance) startPan(state)
        return
      }

      const start = panStartViewportRef.current
      if (!start) return
      // 记录最近的指针速度，松手后用于惯性滑行
      const now = performance.now()
      const dt = now - state.lastTime
      if (dt > 0) {
        state.velocityX = state.velocityX * 0.6 + ((event.clientX - state.lastX) / dt) * 0.4
        state.velocityY = state.velocityY * 0.6 + ((event.clientY - state.lastY) / dt) * 0.4
      }
      state.lastX = event.clientX
      state.lastY = event.clientY
      state.lastTime = now
      // viewport 的 x/y 为屏幕像素位移，直接叠加指针位移即可；点状画布下 Shift 吸附网格
      const target = snapPan(
        start.x + (event.clientX - state.startX),
        start.y + (event.clientY - state.startY),
        start.zoom,
        event.shiftKey,
      )
      void setViewport({ x: target.x, y: target.y, zoom: start.zoom }, { duration: 0 })
    },
    [preferences.dragDriftDistance, setViewport, snapPan, startPan, updateMarqueeRect, applyMarqueeSelection],
  )

  const handlePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (finishMarquee(event)) return
      const state = pointerRef.current
      if (!state || event.pointerId !== state.pointerId) return
      if (state.timer !== null) window.clearTimeout(state.timer)

      const element = containerRef.current
      if (state.panning) {
        if (element?.hasPointerCapture(state.pointerId)) {
          element.releasePointerCapture(state.pointerId)
        }
        setIsPanning(false)
        suppressPaneClickRef.current = true
        startInertia(state.velocityX, state.velocityY)
      } else {
        const moved = Math.hypot(
          event.clientX - state.startX,
          event.clientY - state.startY,
        )
        // 位移未超过漂移距离才视为点击；两次点击在设定间隔内则建笔记
        if (moved <= preferences.dragDriftDistance) {
          const now = performance.now()
          const last = lastClickRef.current
          if (last && now - last.time <= preferences.doubleClickMs) {
            lastClickRef.current = null
            // 双击空白：打开「新建」二级菜单，由用户选择卡片类型
            suppressPaneClickRef.current = true
            setCardMenu({
              nodeId: null,
              x: event.clientX,
              y: event.clientY,
              newCard: true,
            })
          } else {
            lastClickRef.current = { time: now, x: event.clientX, y: event.clientY }
          }
        }
      }

      pointerRef.current = null
    },
    [
      preferences.doubleClickMs,
      preferences.dragDriftDistance,
      screenToFlowPosition,
      finishMarquee,
      startInertia,
    ],
  )

  // 空格按下时接管任意位置的指针：在 capture 阶段拦截，一律平移画布且不选字
  const handleSpacePanDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!spacePressed) return
      // 只响应左键与中键
      if (event.button !== 0 && event.button !== 1) return
      // 空格平移接管前，先停掉上一次惯性
      stopInertia()
      event.preventDefault()
      event.stopPropagation()

      const element = containerRef.current
      if (!element) return
      try {
        element.setPointerCapture(event.pointerId)
      } catch {
        // 指针已在窗口外松开时无法捕获，放弃本次平移
        return
      }

      spacePanRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        viewport: getViewport(),
        lastX: event.clientX,
        lastY: event.clientY,
        lastTime: performance.now(),
        velocityX: 0,
        velocityY: 0,
      }
      // 清空点击记录并抑制随后的空白点击，避免误清空选择
      lastClickRef.current = null
      pointerRef.current = null
      suppressPaneClickRef.current = true
      setIsPanning(true)
    },
    [getViewport, spacePressed, stopInertia],
  )

  const handleSpacePanMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = spacePanRef.current
      if (!state || event.pointerId !== state.pointerId) return
      event.stopPropagation()
      // 记录最近的指针速度，松手后用于惯性滑行
      const now = performance.now()
      const dt = now - state.lastTime
      if (dt > 0) {
        state.velocityX = state.velocityX * 0.6 + ((event.clientX - state.lastX) / dt) * 0.4
        state.velocityY = state.velocityY * 0.6 + ((event.clientY - state.lastY) / dt) * 0.4
      }
      state.lastX = event.clientX
      state.lastY = event.clientY
      state.lastTime = now
      // 点状画布下 Shift 吸附到点阵步长
      const target = snapPan(
        state.viewport.x + (event.clientX - state.startX),
        state.viewport.y + (event.clientY - state.startY),
        state.viewport.zoom,
        event.shiftKey,
      )
      void setViewport(
        { x: target.x, y: target.y, zoom: state.viewport.zoom },
        { duration: 0 },
      )
    },
    [setViewport, snapPan],
  )

  const handleSpacePanEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = spacePanRef.current
      if (!state || event.pointerId !== state.pointerId) return
      event.stopPropagation()
      spacePanRef.current = null
      const element = containerRef.current
      if (element?.hasPointerCapture(state.pointerId)) {
        element.releasePointerCapture(state.pointerId)
      }
      setIsPanning(false)
      startInertia(state.velocityX, state.velocityY)
    },
    [startInertia],
  )

  // 由 parentId 派生 ghost 箭头（建议 + 自定义输入），坐标依赖当前卡片尺寸
  // 草稿只在构建时按需读取：输入过程中不订阅 ghostDrafts，避免画布整体重渲染
  const ghosts = useMemo(
    () =>
      buildGhostNodes(
        nodes,
        cardSize,
        preferences.cardGap,
        (parentId) => useGraphStore.getState().ghostDrafts[parentId] ?? '',
        cardFontScale(preferences.cardFontSize),
      ),
    [nodes, cardSize, preferences.cardGap, preferences.cardFontSize],
  )
  // 分支输入条同样跟随父卡片移动，堆叠在卡片下方
  const branchInputNodes = useMemo(
    () =>
      buildBranchInputNodes(
        branchInputs,
        nodes,
        cardSize,
        preferences.cardGap,
        collapsedCardHeight(preferences.cardFontSize),
      ),
    [branchInputs, nodes, cardSize, preferences.cardGap, preferences.cardFontSize],
  )
  // 动态层级：同类元素中最新显示 / 状态更新 / 获焦者排在最上面
  const layerVersion = useSyncExternalStore(subscribeUiLayer, getUiLayerVersion)
  // 当前获得焦点的输入框：使用独立的「聚焦输入」区段，高于笔记与分支输入
  const focusedInputKey = useSyncExternalStore(subscribeUiLayer, getFocusedInput)

  // 新出现的卡片与状态变化的卡片自动置顶（流式回答的 streaming / done 都算状态更新）
  const nodeStateRef = useRef(new Map<string, string>())
  useEffect(() => {
    const alive = new Set<string>()
    nodes.forEach((item) => {
      alive.add(item.id)
      const status = item.data.node.status
      if (nodeStateRef.current.get(item.id) !== status) bumpUiLayer(item.id)
      nodeStateRef.current.set(item.id, status)
    })
    nodeStateRef.current.forEach((_, id) => {
      if (alive.has(id)) return
      nodeStateRef.current.delete(id)
      dropUiLayer(id)
    })
  }, [nodes])

  // 层级区段：普通卡片 < 猜你想问 < 笔记 < 获焦/流式卡片 < 分支输入 < 聚焦输入
  const { cardZ, noteZ } = useMemo(() => {
    const idleIds: string[] = []
    const activeIds: string[] = []
    const noteIds: string[] = []
    const selected = new Set(selectedNodeIds)
    nodes.forEach((item) => {
      const isNote = item.data.node.nodeType === 'note'
      // 点击选中或正在流式输出都算状态更新：该卡片需要压在笔记卡片之上
      const active = selected.has(item.id) || item.data.node.status === 'streaming'
      if (active) activeIds.push(item.id)
      else if (isNote) noteIds.push(item.id)
      else idleIds.push(item.id)
    })
    return {
      // 聊天卡片与笔记卡片共用高区段：多选时按置顶序号排列，最后点击的在上
      cardZ: new Map([
        ...resolveLayerZ('card', idleIds),
        ...resolveLayerZ('activeCard', activeIds),
      ]),
      noteZ: resolveLayerZ('note', noteIds),
    }
    // layerVersion 变化即层级变化，节点本身未变也要重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, layerVersion, selectedNodeIds])
  const ghostZ = useMemo(
    () => resolveLayerZ('ghost', ghosts.map((item) => item.id)),
    [ghosts, layerVersion],
  )
  const branchInputZ = useMemo(
    () => resolveLayerZ(
      'branchInput',
      branchInputNodes.map((item) => item.id),
    ),
    [branchInputNodes, layerVersion],
  )
  // 聚焦输入只保留一个 key，区段内序号固定从基线开始
  const focusedInputZ = useMemo(
    () =>
      focusedInputKey
        ? resolveLayerZ('focusedInput', [focusedInputKey])
        : new Map<string, number>(),
    [focusedInputKey],
  )

  const allNodes = useMemo(
    () => [
      // 固定卡片不可直接拖动；只有标题区（.card-drag-handle）作为拖动手柄
      ...nodes.map((item) => ({
        ...item,
        // 获焦 / 流式的笔记会进入高区段（cardZ），其余笔记留在笔记区段
        zIndex:
          item.data.node.nodeType === 'note'
            ? (noteZ.get(item.id) ?? cardZ.get(item.id))
            : cardZ.get(item.id),
        draggable: !item.data.node.pinned,
        dragHandle: '.card-drag-handle',
      })),
      ...ghosts.map((item) => ({
        ...item,
        // 聚焦中的自定义输入升到「聚焦输入」区段，压在笔记卡片之上
        zIndex: focusedInputZ.get(item.id) ?? ghostZ.get(item.id),
      })),
      ...branchInputNodes.map((item) => ({
        ...item,
        zIndex: focusedInputZ.get(item.id) ?? branchInputZ.get(item.id),
      })),
    ],
    [
      nodes,
      ghosts,
      branchInputNodes,
      cardZ,
      noteZ,
      ghostZ,
      branchInputZ,
      focusedInputZ,
    ],
  )

  /** 连线拖拽中：已有连线整体变淡，预览线单独绘制 */
  const connectionDragging = connectionPreview !== null

  // 预览线路径：曲线用 bezier，直角线用 0 圆角 smoothstep；坐标已是画布容器内屏幕坐标
  const previewPath = useMemo(() => {
    if (!connectionPreview) return ''
    const { start, end, sourceSide, targetSide } = connectionPreview
    const sourcePosition = sourceSide === 'left' ? Position.Left : Position.Right
    const targetPosition = targetSide === 'left' ? Position.Left : Position.Right
    const params = {
      sourceX: start.x,
      sourceY: start.y,
      sourcePosition,
      targetX: end.x,
      targetY: end.y,
      targetPosition,
    }
    return preferences.noteLinkStyle === 'curved'
      ? getBezierPath(params)[0]
      : getSmoothStepPath({ ...params, borderRadius: 0 })[0]
  }, [connectionPreview, preferences.noteLinkStyle])

  // 卡片之间为主链/分支实线；卡片指向 ghost 的连线复用主链边并保持虚线
  const edges = useMemo<Edge[]>(() => {
    const { cardWidth, cardHeight, edgeColor, edgeWidth } = preferences
    // ghost 障碍矩形与 GhostNode 的尺寸同步按字号缩放
    const ghostScale = cardFontScale(preferences.cardFontSize)
    const collapsedHeight = collapsedCardHeight(preferences.cardFontSize)

    // 所有卡片矩形：聊天卡片用全局尺寸（折叠时只留标题），笔记用自身尺寸，ghost 用固定尺寸
    const rects = new Map<string, Rect>()
    for (const item of nodes) {
      const node = item.data.node
      const size =
        node.nodeType === 'note'
          ? {
              width: node.width ?? NOTE_DEFAULT_WIDTH,
              height: node.collapsed
                ? collapsedHeight
                : (node.height ?? NOTE_DEFAULT_HEIGHT),
            }
          : { width: cardWidth, height: node.collapsed ? collapsedHeight : cardHeight }
      rects.set(item.id, { x: item.position.x, y: item.position.y, ...size })
    }
    for (const ghost of ghosts) {
      rects.set(ghost.id, {
        x: ghost.position.x,
        y: ghost.position.y,
        width: GHOST_SIZE.width * ghostScale,
        height: GHOST_SIZE.height * ghostScale,
      })
    }

    /** 选择两张卡片之间距离最近的一对连接点（顶部左右两端） */
    const chooseSides = (
      sourceRect: Rect,
      targetRect: Rect,
    ): { sourceSide: ConnectionSide; targetSide: ConnectionSide } => {
      const linkScale = (preferences.cardFontSize || 14) / 14
      let best: { sourceSide: ConnectionSide; targetSide: ConnectionSide } = {
        sourceSide: 'right',
        targetSide: 'left',
      }
      let bestDistance = Number.POSITIVE_INFINITY
      for (const sourceSide of ['left', 'right'] as const) {
        for (const targetSide of ['left', 'right'] as const) {
          const from = connectionAnchor(sourceRect, sourceSide, linkScale)
          const to = connectionAnchor(targetRect, targetSide, linkScale)
          const distance = (from.x - to.x) ** 2 + (from.y - to.y) ** 2
          if (distance < bestDistance) {
            bestDistance = distance
            best = { sourceSide, targetSide }
          }
        }
      }
      return best
    }

    const result: Edge[] = []

    for (const ghost of ghosts) {
      const parentId = ghost.data.parentId
      result.push({
        id: `${parentId}-${ghost.id}`,
        source: parentId,
        target: ghost.id,
        type: 'ghost',
        // ghost 只有左侧 target 锚点，不指定 targetHandle 时自动取第一个
        sourceHandle: 'conn-right-source',
      })
    }

    // 回答卡片与笔记卡片之间的连接：端点由两侧卡片内的连接点 Handle 定位
    // 所有卡片连接统一从通用边渲染：同一套连接点、颜色、粗细与样式
    for (const edge of edgesData) {
      const source = nodes.find((item) => item.id === edge.sourceId)
      const target = nodes.find((item) => item.id === edge.targetId)
      if (!source || !target) continue
      const sourceRect = rects.get(edge.sourceId)
      const targetRect = rects.get(edge.targetId)
      if (!sourceRect || !targetRect) continue
      const { sourceSide, targetSide } = chooseSides(sourceRect, targetRect)
      // 附件 ↔ 附件之间没有上下文关系，不显示方向箭头
      const bothAttachments =
        source.data.node.nodeType === 'note' && target.data.node.nodeType === 'note'
      result.push({
        id: edge.id,
        source: edge.sourceId,
        target: edge.targetId,
        type: 'connection',
        sourceHandle: `conn-${sourceSide}-source`,
        targetHandle: `conn-${targetSide}-target`,
        data: {
          linkId: edge.id,
          color: edgeColor,
          width: edgeWidth,
          orthogonal: preferences.noteLinkStyle === 'orthogonal',
          dimmed: connectionDragging,
          showArrow: !bothAttachments,
          arrowScale: cardFontScale(preferences.cardFontSize),
          onHoverChange: handleConnectionHover,
        },
      })
    }

    return result
  }, [nodes, ghosts, preferences, edgesData, connectionDragging, handleConnectionHover])

  // 拖拽开始：确定本次要移动的集合（自身子树或多选集合的子树），记录初始坐标
  const handleNodeDragStart = useCallback((_event: MouseEvent | TouchEvent, node: Node) => {
    // ghost 与分支输入条不可拖动；聊天卡片与笔记都参与拖动同步
    if (node.type !== 'card' && node.type !== 'note') return
    // 用户接管：停止自动整理插值与平移惯性
    layoutCanceledRef.current = true
    stopInertia()
    // 拖动中的卡片是当前焦点，置顶
    bumpUiLayer(node.id)
    const state = useGraphStore.getState()
    const dragged = state.nodes.find((item) => item.id === node.id)?.data.node
    if (!dragged || dragged.pinned) return
    // 每次拖拽只在开始时压一次快照，避免移动过程中产生大量撤销步
    state.pushUndo('移动卡片')

    const multiSelected =
      state.selectedNodeIds.length > 1 && state.selectedNodeIds.includes(node.id)
    let moveIds: string[]

    if (multiSelected) {
      // 多选：选中卡片（固定卡片本身不参与拖动）连同各自后代一起移动
      const seeds = state.selectedNodeIds.filter((id) => {
        const card = state.nodes.find((item) => item.id === id)?.data.node
        return card ? !card.pinned : false
      })
      moveIds = collectSubtreeIds(state.nodes, seeds)
    } else {
      // 拖动未选中的卡片：先改为单选，只移动该卡片及其子树
      if (!state.selectedNodeIds.includes(node.id)) state.setSelected(node.id)
      moveIds = collectSubtreeIds(state.nodes, [node.id])
    }

    // 单独拖动笔记时只移动笔记本身；其余情况让「母卡片全部在移动集合中」的笔记随动
    const singleNoteDrag = !multiSelected && dragged.nodeType === 'note'
    if (!singleNoteDrag) {
      const moving = new Set(moveIds)
      const answersByNote = new Map<string, string[]>()
      for (const link of state.links) {
        const list = answersByNote.get(link.noteNodeId) ?? []
        list.push(link.answerNodeId)
        answersByNote.set(link.noteNodeId, list)
      }
      answersByNote.forEach((answerIds, noteId) => {
        if (moving.has(noteId)) return
        // 笔记被未参与移动的另一张母卡片连接时保持原位
        if (answerIds.length === 0 || !answerIds.every((id) => moving.has(id))) return
        const note = state.nodes.find((item) => item.id === noteId)?.data.node
        if (!note || note.pinned) return
        moving.add(noteId)
        moveIds.push(noteId)
      })
    }

    const positions = new Map<string, { x: number; y: number }>()
    for (const id of moveIds) {
      const card = state.nodes.find((item) => item.id === id)
      if (card) positions.set(id, { x: card.position.x, y: card.position.y })
    }
    dragOriginRef.current = { rootId: node.id, positions }
    dragPendingRef.current = null
    setIsNodeDragging(true)
  }, [stopInertia])

  /** 把拖动偏移立即写回 store：不排队到下一帧，卡片组直接跟随指针 */
  const applyDragOffset = useCallback(() => {
    const origin = dragOriginRef.current
    const offset = dragPendingRef.current
    if (!origin || !offset) return
    useGraphStore.setState((state) => ({
      // 只替换移动集合内的卡片，其余节点保持同一引用，减少下游无谓重算
      nodes: state.nodes.map((item) => {
        const start = origin.positions.get(item.id)
        if (!start) return item
        // 整组施加同一偏移，保持子树内部相对位置不变
        return { ...item, position: { x: start.x + offset.x, y: start.y + offset.y } }
      }),
    }))
  }, [])

  // 拖动过程中按位移同步更新集合内全部坐标，只改本地状态，避免逐帧发请求
  const handleNodeDrag = useCallback((event: MouseEvent | TouchEvent, node: Node) => {
    const origin = dragOriginRef.current
    if (!origin || origin.rootId !== node.id) return

    const base = origin.positions.get(node.id)
    if (!base) return
    let offsetX = node.position.x - base.x
    let offsetY = node.position.y - base.y

    // 按住 Shift：先吸附到 20px 网格，再与未拖动卡片的边缘/中心线对齐
    const shiftKey = 'shiftKey' in event && event.shiftKey
    if (shiftKey) {
      offsetX = Math.round((base.x + offsetX) / SNAP_GRID) * SNAP_GRID - base.x
      offsetY = Math.round((base.y + offsetY) / SNAP_GRID) * SNAP_GRID - base.y

      const state = useGraphStore.getState()
      const collapsedHeight = collapsedCardHeight(state.preferences.cardFontSize)
      const rootCard = state.nodes.find((item) => item.id === node.id)
      if (rootCard) {
        const size = cardRectSize(rootCard, state.cardSize, collapsedHeight)
        const others = state.nodes.filter((item) => !origin.positions.has(item.id))
        // 其它卡片的左/中/右、上/中/下三条线都可作为对齐目标
        const xLines = others.flatMap((item) => {
          const x = item.position.x
          const width = cardRectSize(item, state.cardSize, collapsedHeight).width
          return [x, x + width / 2, x + width]
        })
        const yLines = others.flatMap((item) => {
          const y = item.position.y
          const height = cardRectSize(item, state.cardSize, collapsedHeight).height
          return [y, y + height / 2, y + height]
        })
        const left = base.x + offsetX
        const top = base.y + offsetY
        offsetX += findSnapOffset([left, left + size.width / 2, left + size.width], xLines)
        offsetY += findSnapOffset([top, top + size.height / 2, top + size.height], yLines)
      }
    }

    dragPendingRef.current = { x: offsetX, y: offsetY }
    // 立即写回，卡片组与指针保持同步，不额外做平滑 / 阻尼
    applyDragOffset()
  }, [applyDragOffset])

  // 松手后批量保存本次移动的所有节点坐标
  const handleNodeDragStop = useCallback(
    (_event: MouseEvent | TouchEvent, _node: Node) => {
      setIsNodeDragging(false)
      const origin = dragOriginRef.current
      if (!origin) return
      // 把最后一帧尚未写回的坐标补齐，再保存
      applyDragOffset()
      dragPendingRef.current = null
      dragOriginRef.current = null
      // 记录结束时间，避免拖拽后触发的 click 把多选恢复成单选
      lastDragEndRef.current = performance.now()

      const cards = useGraphStore.getState().nodes
      void Promise.all(
        [...origin.positions.keys()].map((id) => {
          const card = cards.find((item) => item.id === id)
          return card ? savePosition(id, card.position.x, card.position.y) : Promise.resolve()
        }),
      )
    },
    [applyDragOffset, savePosition],
  )

  // 自动重排：按 DAG 边分层，串联链路向右延伸、并联兄弟纵向堆叠
  const handleAutoLayout = useCallback(async () => {
    // 动画进行中忽略重复点击，避免两段插值互相覆盖
    if (layoutAnimationRef.current !== null) return
    const state = useGraphStore.getState()
    const positions = computeDagLayout(
      state.nodes,
      state.edges,
      state.cardSize,
      state.preferences.cardGap,
      cardFontScale(state.preferences.cardFontSize),
      collapsedCardHeight(state.preferences.cardFontSize),
    )
    if (positions.size === 0) return
    // 整理会改变全部坐标，先压入撤销快照
    state.pushUndo('自动整理')

    // 减弱动态时直接落位，不播放位移动画
    if (prefersReducedMotion()) {
      await Promise.all(
        [...positions].map(([id, position]) => state.savePosition(id, position.x, position.y)),
      )
      return
    }

    // 记录起点：逐帧写回插值坐标，连线会跟随节点位置同步更新
    const starts = new Map<string, { x: number; y: number }>()
    for (const id of positions.keys()) {
      const card = state.nodes.find((item) => item.id === id)
      if (card) starts.set(id, { ...card.position })
    }
    layoutCanceledRef.current = false
    setLayoutAnimating(true)

    try {
      await new Promise<void>((resolve) => {
        const startedAt = performance.now()
        let lastFrameAt = 0
        const duration = 280
        const tick = (now: number) => {
          if (layoutCanceledRef.current) {
            layoutAnimationRef.current = null
            resolve()
            return
          }
          // 高刷新率屏幕上把插值计算限制在 60Hz
          if (now - lastFrameAt < 16) {
            layoutAnimationRef.current = window.requestAnimationFrame(tick)
            return
          }
          lastFrameAt = now
          const progress = Math.min(1, (now - startedAt) / duration)
          const eased = 1 - Math.pow(1 - progress, 3)
          useGraphStore.setState((current) => ({
            nodes: current.nodes.map((item) => {
              const target = positions.get(item.id)
              const start = starts.get(item.id)
              if (!target || !start) return item
              return {
                ...item,
                position: {
                  x: start.x + (target.x - start.x) * eased,
                  y: start.y + (target.y - start.y) * eased,
                },
              }
            }),
          }))
          if (progress < 1) {
            layoutAnimationRef.current = window.requestAnimationFrame(tick)
          } else {
            layoutAnimationRef.current = null
            resolve()
          }
        }
        layoutAnimationRef.current = window.requestAnimationFrame(tick)
      })

      // 被用户拖拽打断时保留当前位置，不覆盖用户操作
      if (layoutCanceledRef.current) return
      await Promise.all(
        [...positions].map(([id, position]) => state.savePosition(id, position.x, position.y)),
      )
    } finally {
      setLayoutAnimating(false)
    }
  }, [prefersReducedMotion])

  // 新建分支卡片后的落点检测：压住其它卡片的提问区时自动整理一次
  useEffect(() => {
    if (!layoutCheckNodeId) return
    // 等一帧让新卡片的坐标写回画布后再检测
    const frame = window.requestAnimationFrame(() => {
      const state = useGraphStore.getState()
      // 信号已被清空或替换（例如连续新建）时放弃本次检测
      if (state.layoutCheckNodeId !== layoutCheckNodeId) return
      const overlap = newCardOverlapsGhost(
        state.nodes,
        state.cardSize,
        state.preferences.cardGap,
        layoutCheckNodeId,
        cardFontScale(state.preferences.cardFontSize),
        collapsedCardHeight(state.preferences.cardFontSize),
      )
      state.clearLayoutCheck()
      if (!overlap) return
      // 正在整理或用户正在拖动时跳过，避免打断用户操作
      if (layoutAnimationRef.current !== null || dragOriginRef.current !== null) return
      void handleAutoLayout()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [layoutCheckNodeId, handleAutoLayout])

  // 联网搜索支持 DeepSeek 与火山方舟；OpenAI 兼容服务商禁用
  const webSearchDisabled =
    preferences.provider !== 'deepseek' && preferences.provider !== 'ark'
  // 搜索方式弹窗仅 DeepSeek 展示：火山方舟固定智能搜索，悬停不显示面板
  const webSearchPanelEnabled = preferences.provider === 'deepseek'
  // 搜索方式弹窗：悬停按钮或弹窗时显示，移出后隐藏
  const [webSearchPanelOpen, setWebSearchPanelOpen] = useState(false)
  const forcedSearch = preferences.webSearchMode === 'forced'
  const toggleForcedSearch = useCallback(async () => {
    if (webSearchDisabled) return
    try {
      await updatePreferences({ webSearchMode: forcedSearch ? 'smart' : 'forced' })
    } catch (err) {
      // store 已回滚，这里只告警
      console.warn('切换搜索方式失败', err)
    }
  }, [forcedSearch, updatePreferences, webSearchDisabled])
  const toggleWebSearch = useCallback(async () => {
    if (webSearchDisabled) return
    try {
      await updatePreferences({ webSearchEnabled: !preferences.webSearchEnabled })
    } catch (err) {
      console.warn('切换联网搜索失败', err)
    }
  }, [preferences.webSearchEnabled, updatePreferences, webSearchDisabled])

  // 思考模式支持 DeepSeek 与火山方舟，与卡片、设置里的开关共用同一字段
  const thinkingDisabled =
    preferences.provider !== 'deepseek' && preferences.provider !== 'ark'
  const toggleThinking = useCallback(async () => {
    if (thinkingDisabled) return
    try {
      await updatePreferences({ thinkingEnabled: !preferences.thinkingEnabled })
    } catch (err) {
      console.warn('切换思考模式失败', err)
    }
  }, [preferences.thinkingEnabled, thinkingDisabled, updatePreferences])

  // 仅在打开/切换画布时定位一次：有保存视口则恢复，否则 fitView
  useEffect(() => {
    if (!currentProjectId || nodes.length === 0) return
    if (fittedProjectRef.current === currentProjectId) return
    fittedProjectRef.current = currentProjectId

    const timer = window.setTimeout(() => {
      // 搜索跳转刚切换了画布：优先定位目标卡片，跳过旧视口恢复
      if (useGraphStore.getState().focusRequest) return
      const viewport = project?.viewport
      if (viewport) {
        void setViewport(viewport, { duration: 0 })
      } else {
        // 单张卡片时限制最大缩放，避免 1 张卡片被放大到 200% 超出屏宽
        void fitView({ padding: 0.25, maxZoom: 1, duration: 0 })
      }
    }, 80)

    return () => window.clearTimeout(timer)
  }, [currentProjectId, nodes.length, project, fitView, setViewport])

  // 视口变化防抖 500ms 后保存
  const handleMoveEnd = useCallback(
    (_event: unknown, viewport: { x: number; y: number; zoom: number }) => {
      if (viewportTimerRef.current !== null) window.clearTimeout(viewportTimerRef.current)
      viewportTimerRef.current = window.setTimeout(() => {
        viewportTimerRef.current = null
        void useGraphStore.getState().setViewport(viewport)
      }, 500)
    },
    [],
  )

  // 拖入 JSON 文件：输入框与 .nodrag 区域交给原有附件拖拽逻辑，其余位置按画布导入处理
  const handleDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('textarea, input, .nodrag')) return
    if (!hasJsonDrag(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragActive(true)
  }, [])

  const handleDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    // 只在真正离开容器时收起提示，子元素之间移动不闪烁
    const related = event.relatedTarget
    if (related instanceof Element && event.currentTarget.contains(related)) return
    setDragActive(false)
  }, [])

  const handleDrop = useCallback(
    async (event: ReactDragEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement
      if (target.closest('textarea, input, .nodrag')) return
      const file = Array.from(event.dataTransfer.files).find((item) =>
        item.name.toLowerCase().endsWith('.json'),
      )
      if (!file) return
      event.preventDefault()
      setDragActive(false)
      // 导入成功由 store 给出 toast，失败时弹出可读错误
      await importProjectFile(file)
    },
    [importProjectFile],
  )

  useEffect(() => {
    return () => {
      if (viewportTimerRef.current !== null) window.clearTimeout(viewportTimerRef.current)
      if (inertiaRef.current !== null) window.cancelAnimationFrame(inertiaRef.current)
      if (layoutAnimationRef.current !== null) window.cancelAnimationFrame(layoutAnimationRef.current)
      if (connectionPreviewTimerRef.current !== null) window.clearTimeout(connectionPreviewTimerRef.current)
    }
  }, [])

  /** 画布粘贴：输入框内不拦截；文件与文本分别生成对应笔记卡片 */
  const handleCanvasPaste = useCallback(
    (event: CanvasPasteEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      const clipboard = event.clipboardData
      if (!clipboard) return

      const files: File[] = []
      const seen = new Set<string>()
      const addFile = (file: File) => {
        const key = `${file.name}:${file.size}:${file.lastModified}`
        if (seen.has(key)) return
        seen.add(key)
        files.push(file)
      }
      for (const file of Array.from(clipboard.files ?? [])) addFile(file)
      for (const item of clipboard.items) {
        if (item.kind !== 'file') continue
        const file = item.getAsFile()
        if (file) addFile(file)
      }

      const point = screenToFlowPosition(lastPointerClientRef.current)
      if (files.length > 0) {
        event.preventDefault()
        files.forEach((file, index) => {
          void (async () => {
            try {
              const maxMb = useGraphStore.getState().preferences.maxUploadMb || 20
              if (file.size > maxMb * 1024 * 1024) {
                useGraphStore.getState().showToast(`「${file.name}」超过 ${maxMb}MB，已跳过`)
                return
              }
              // 纯文本文件读取内容直接创建文字卡片，.md 自动开启 Markdown 渲染
              const text = await readPlainTextFile(file)
              if (text) {
                await createNoteFromPaste(
                  point.x + index * (NOTE_DEFAULT_WIDTH + 40),
                  point.y,
                  {
                    noteKind: 'text',
                    content: text.content,
                    title: file.name,
                    markdown: text.markdown,
                  },
                )
                return
              }
              const attachment = await api.uploadAttachment(file, { parse: false })
              const noteKind =
                attachment.kind === 'image' ||
                attachment.kind === 'video' ||
                attachment.kind === 'audio'
                  ? attachment.kind
                  : 'file'
              await createNoteFromPaste(
                point.x + index * (NOTE_DEFAULT_WIDTH + 40),
                point.y,
                { noteKind, attachmentId: attachment.id },
              )
            } catch (err) {
              console.warn('粘贴文件失败', err)
              useGraphStore.getState().showToast('粘贴文件失败')
            }
          })()
        })
        return
      }

      const text = clipboard.getData('text/plain')
      if (text.trim()) {
        event.preventDefault()
        void createNoteFromPaste(point.x, point.y, { noteKind: 'text', content: text })
      }
    },
    [createNoteFromPaste, screenToFlowPosition],
  )

  /** 空白画布右键菜单：在菜单坐标创建起始对话卡片 */
  const handleCreateStartCard = useCallback(() => {
    if (!cardMenu) return
    const point = screenToFlowPosition({ x: cardMenu.x, y: cardMenu.y })
    void createStartCard(point.x, point.y)
  }, [cardMenu, createStartCard, screenToFlowPosition])

  /** 空白画布右键菜单：在菜单坐标创建空白附件卡片 */
  const handleCreateAttachmentCard = useCallback(() => {
    if (!cardMenu) return
    const point = screenToFlowPosition({ x: cardMenu.x, y: cardMenu.y })
    void createNoteFromPaste(point.x, point.y, { noteKind: 'blank' })
  }, [cardMenu, createNoteFromPaste, screenToFlowPosition])

  /** 空白画布右键菜单：在菜单坐标创建文字附件卡片（界面称「笔记卡片」） */
  const handleCreateTextCard = useCallback(() => {
    if (!cardMenu) return
    const point = screenToFlowPosition({ x: cardMenu.x, y: cardMenu.y })
    void createNoteFromPaste(point.x, point.y, { noteKind: 'text' })
  }, [cardMenu, createNoteFromPaste, screenToFlowPosition])

  /** 附件卡片右键「重新上传」：通知对应卡片打开隐藏的文件选择框 */
  const handleReuploadNote = useCallback((nodeId: string) => {
    window.dispatchEvent(new CustomEvent(NOTE_REUPLOAD_EVENT, { detail: { nodeId } }))
  }, [])

  // 画布本身不接收键盘焦点，粘贴统一在 window 上监听；输入框与模态关闭时交给原逻辑
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (document.querySelector('[data-modal-open="true"]')) return
      handleCanvasPaste(event)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [handleCanvasPaste])

  return (
    <div
      ref={containerRef}
      className={[
        'relative h-full w-full bg-canvas',
        // 空格按住期间全局禁止选中文字
        spacePressed ? 'space-panning' : '',
        isPanning ? 'cursor-grabbing' : spacePressed ? 'cursor-grab' : '',
        layoutAnimating ? 'layout-animating' : '',
        // 拖动期间由样式层关闭毛玻璃/阴影等重效果
        isNodeDragging ? 'is-node-dragging' : '',
        // 多选状态下拖动整组优先于选中文字（样式见 theme.css）
        selectedNodeIds.length > 1 ? 'is-multi-select' : '',
      ].join(' ')}
      // 空格按下时在 capture 阶段接管指针，卡片/输入框上的拖动也一律平移画布
      onPointerDownCapture={handleSpacePanDown}
      onPointerMoveCapture={handleSpacePanMove}
      onPointerUpCapture={handleSpacePanEnd}
      onPointerCancelCapture={handleSpacePanEnd}
      onPointerDown={handlePointerDown}
      onPointerMove={(event) => {
        lastPointerClientRef.current = { x: event.clientX, y: event.clientY }
        handlePointerMove(event)
      }}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      <ReactFlow
        nodes={allNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView={false}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        // 双击空白用于新建笔记，关闭默认的双击缩放
        zoomOnDoubleClick={false}
        // 关闭库自带的空格平移激活：否则按住空格滚轮会被强制改为上下平移
        panActivationKeyCode={null}
        // 空格按住时换成不存在的类名，让 .nowheel 内部的滚轮也交由 React Flow 缩放；
        // 普通状态下保留 .nowheel 的原生滚动放行
        noWheelClassName={spacePressed ? 'nowheel-space-zoom' : 'nowheel'}
        // 卡片拖动沿用同一「漂移距离」判定
        nodeDragThreshold={preferences.dragDriftDistance}
        // 取消库内选中自动抬升，层级统一交给 lib/uiLayers 的动态分配器
        elevateNodesOnSelect={false}
        // 连线始终在卡片之下：禁止选中边或转发节点的层级把边抬到卡片上方
        elevateEdgesOnSelect={false}
        // 空格按住时卡片不可拖动，左键拖动改为平移画布
        nodesDraggable={!spacePressed}
        // 中键平移由 React Flow 负责；空格左键平移由上面的 capture 逻辑完成
        panOnDrag={[1]}
        // 删除键由 App 的全局快捷键统一处理，关闭库内部删除避免与 store 不一致
        deleteKeyCode={null}
        onNodeClick={(event, node) => {
          setCardMenu(null)
          // ghost 与分支输入条不可选中；聊天卡片与笔记都参与选中
          if (node.type !== 'card' && node.type !== 'note') return
          // 获焦卡片置顶，避免被其它卡片或输入浮层遮挡
          bumpUiLayer(node.id)
          // 拖拽松手后浏览器仍可能补发 click，此时保持原来的多选集合
          if (performance.now() - lastDragEndRef.current < 100) return
          // 连线拖拽结束后同样忽略补发的 click
          if (performance.now() - lastConnectionDragEndRef.current < 150) return
          if (event.ctrlKey || event.metaKey) {
            toggleSelected(node.id)
          } else {
            setSelected(node.id)
          }
        }}
        onPaneClick={() => {
          // 双击新建菜单刚打开时，忽略补发的空白点击
          if (suppressPaneClickRef.current) {
            suppressPaneClickRef.current = false
            return
          }
          // 连线拖拽松手后补发的点击同样不取消选择
          if (performance.now() - lastConnectionDragEndRef.current < 150) return
          setCardMenu(null)
          clearSelection()
        }}
        onNodeDragStart={(event, node) => {
          setCardMenu(null)
          handleNodeDragStart(event, node)
        }}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onNodeContextMenu={(event, node) => {
          // 所有卡片都阻止浏览器菜单：对话与附件卡片都提供折叠与自动整理
          event.preventDefault()
          if (node.type === 'card' || node.type === 'note') {
            bumpUiLayer(node.id)
            setCardMenu({ nodeId: node.id, x: event.clientX, y: event.clientY })
            return
          }
          setCardMenu({ nodeId: null, x: event.clientX, y: event.clientY })
        }}
        onPaneContextMenu={(event) => {
          // 画布空白处右键：同样提供「自动整理」
          event.preventDefault()
          setCardMenu({ nodeId: null, x: event.clientX, y: event.clientY })
        }}
        onMoveStart={() => setCardMenu(null)}
        onMoveEnd={handleMoveEnd}
      >
        {/* 画布样式：无 = 纯色背景；点状 = 规律点阵 */}
        {preferences.canvasStyle === 'dots' && (
          <Background gap={CANVAS_DOT_GAP} color={dotColor} size={1.5} />
        )}
        <Panel position="top-left">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleAutoLayout()}
              className="glass-surface flex h-7 items-center gap-1.5 rounded-lg border border-subtle px-2.5 text-[12px] text-muted transition-colors duration-150 hover:text-ink"
            >
              <LayoutGrid size={12} />
              自动重排
            </button>
            <button
              type="button"
              title={thinkingDisabled ? '仅 DeepSeek 与火山方舟支持思考模式' : '深度思考'}
              aria-disabled={thinkingDisabled}
              aria-pressed={preferences.thinkingEnabled}
              onClick={() => void toggleThinking()}
              className={[
                'flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors duration-150',
                thinkingDisabled
                  ? 'glass-surface cursor-not-allowed border-subtle text-muted opacity-40'
                  : preferences.thinkingEnabled
                    ? 'glass-surface border-accent bg-accent-dim text-accent'
                    : 'glass-surface border-subtle text-muted hover:text-ink',
              ].join(' ')}
            >
              <Brain size={12} />
              深度思考
            </button>
            <div
              className="relative"
              onMouseEnter={() => {
                if (webSearchPanelEnabled) setWebSearchPanelOpen(true)
              }}
              onMouseLeave={() => setWebSearchPanelOpen(false)}
            >
              <button
                type="button"
                title={
                  webSearchDisabled
                    ? 'OpenAI 兼容服务商不支持联网搜索'
                    : webSearchPanelEnabled
                      ? '联网搜索'
                      : '联网搜索（火山方舟固定智能搜索）'
                }
                aria-disabled={webSearchDisabled}
                onClick={() => void toggleWebSearch()}
                className={[
                  'flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors duration-150',
                  webSearchDisabled
                    ? 'glass-surface cursor-not-allowed border-subtle text-muted opacity-40'
                    : preferences.webSearchEnabled
                      ? 'glass-surface border-accent bg-accent-dim text-accent'
                      : 'glass-surface border-subtle text-muted hover:text-ink',
                ].join(' ')}
              >
                <Globe size={12} />
                联网搜索
              </button>

              {/* 悬停弹窗：仅 DeepSeek 展示，外层留出 8px 内边距，鼠标从按钮移入弹窗时不闪烁 */}
              {webSearchPanelOpen && webSearchPanelEnabled && (
                <div className="absolute left-0 top-full z-30 pt-2">
                  <div className="glass-surface panel-pop w-[240px] rounded-lg border border-subtle p-3 shadow-lg">
                    <p className="mb-2 text-[12px] font-medium text-ink">搜索方式</p>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[12px] text-body">强制搜索</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={forcedSearch}
                        aria-label="强制搜索"
                        disabled={webSearchDisabled}
                        onClick={() => void toggleForcedSearch()}
                        className={[
                          'relative h-5 w-9 flex-none rounded-full border transition-colors duration-150',
                          forcedSearch ? 'border-accent bg-accent-dim' : 'border-subtle bg-elevated',
                          webSearchDisabled ? 'cursor-not-allowed opacity-40' : '',
                        ].join(' ')}
                      >
                        <span
                          className={[
                            'absolute top-0.5 h-3.5 w-3.5 rounded-full transition-[left,background-color] duration-150',
                            forcedSearch ? 'left-[18px] bg-accent' : 'left-0.5 bg-muted',
                          ].join(' ')}
                        />
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] leading-[1.5] text-muted">
                      关闭时使用智能搜索（模型自主判断是否联网）
                    </p>
                    {webSearchDisabled && (
                      <p className="mt-1 text-[11px] leading-[1.5] text-muted">仅支持 DeepSeek</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </Panel>
        {selectedNodeIds.length > 1 && (
          <Panel position="top-center">
            <div className="glass-surface panel-pop flex items-center gap-2 rounded-lg border border-subtle px-3 py-1.5">
              <span className="text-[12px] text-muted">已选 {selectedNodeIds.length} 张</span>
              <button
                type="button"
                onClick={() => void deleteSelected()}
                className="rounded-md px-2 py-1 text-[12px] text-danger transition-colors duration-150 hover:bg-ghost-border"
              >
                删除所选
              </button>
              <button
                type="button"
                onClick={clearSelection}
                className="rounded-md px-2 py-1 text-[12px] text-muted transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
              >
                取消选择
              </button>
            </div>
          </Panel>
        )}
        {/* 画布内搜索：Ctrl/Cmd+F 打开，搜索范围仅当前画布 */}
        {searchOpen && (
          <Panel
            position="top-center"
            className={['nodrag nopan', selectedNodeIds.length > 1 ? '!mt-14' : ''].join(' ')}
          >
            <CanvasSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
          </Panel>
        )}
        <Panel position="bottom-right">
          <ZoomPanel />
        </Panel>
      </ReactFlow>

      {/* Ctrl + 左键框选：屏幕坐标覆盖层，松手后按交集选中卡片 */}
      {marqueeRect && (
        <div
          className="pointer-events-none absolute border border-accent bg-accent/15"
          style={{
            left: marqueeRect.left,
            top: marqueeRect.top,
            width: marqueeRect.width,
            height: marqueeRect.height,
            zIndex: 2000,
          }}
        />
      )}

      {/* 画布右键菜单：卡片操作 + 所有位置都有的「自动整理」 */}
      {cardMenu && (cardMenu.nodeId === null || menuNode) && (
        <CanvasContextMenu
          x={cardMenu.x}
          y={cardMenu.y}
          card={
            menuNode
              ? {
                  collapsed: menuNode.collapsed,
                  branchAbove: menuNode.branchAbove,
                  showBranchAbove:
                    menuNode.nodeType === 'chat' && menuNode.parentId !== null,
                  onReupload:
                    menuNode.nodeType === 'note' &&
                    menuNode.noteKind !== 'text' &&
                    menuNode.noteKind !== 'blank'
                      ? () => handleReuploadNote(menuNode.id)
                      : undefined,
                  markdown: menuNode.noteMarkdown,
                  onToggleMarkdown:
                    menuNode.nodeType === 'note' && menuNode.noteKind === 'text'
                      ? () => void toggleNoteMarkdown(menuNode.id)
                      : undefined,
                  noteInContext: menuNode.noteInContext,
                  onToggleNoteInContext:
                    menuNode.nodeType === 'note' && menuNoteLinkedToChat
                      ? () => void toggleNoteInContext(menuNode.id)
                      : undefined,
                  onToggleCollapsed: () => void toggleCollapsed(menuNode.id),
                  onToggleBranchAbove: () => void toggleBranchAbove(menuNode.id),
                }
              : undefined
          }
          onAutoLayout={() => {
            setCardMenu(null)
            void handleAutoLayout()
          }}
          onCreateChatCard={handleCreateStartCard}
          onCreateTextCard={handleCreateTextCard}
          onCreateAttachmentCard={handleCreateAttachmentCard}
          initialNewMenu={cardMenu.newCard}
          onClose={() => setCardMenu(null)}
        />
      )}

      {/* 连线预览：画布容器内屏幕坐标，随视口换算并随手势实时更新 */}
      {connectionPreview && (
        <svg
          className={['connection-preview', connectionPreviewLeaving ? 'is-leaving' : ''].join(' ')}
          aria-hidden="true"
        >
          <path
            d={previewPath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={preferences.edgeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}

      {/* 拖入 JSON 文件时的高亮提示：始终挂载，用透明度做 150ms 过渡 */}
      <div
        className={[
          'pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-2 border-dashed border-accent bg-accent-dim transition-opacity duration-150',
          dragActive ? 'opacity-100' : 'opacity-0',
        ].join(' ')}
        aria-hidden={!dragActive}
      >
        <p className="glass-surface rounded-lg border border-subtle px-3 py-1.5 text-[12px] text-accent">
          松开以导入画布文件
        </p>
      </div>

      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="text-[13px] text-muted">
            {currentProjectId ? '这张画布还没有卡片，先输入你的元问题' : '正在加载画布…'}
          </p>
        </div>
      )}
    </div>
  )
}

export function Canvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  )
}
