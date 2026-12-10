import { create } from 'zustand'
import type { Node } from '@xyflow/react'
import { ApiError, api } from '../api/client'
import { MOCK_ARK_MODELS } from '../api/mock'
import { streamAnswer } from '../api/sse'
import type {
  ArkModelInfo,
  AttachmentDTO,
  EdgeDTO,
  ExportFile,
  NodeDTO,
  NoteKind,
  NoteLinkDTO,
  ProjectDTO,
  SettingsDTO,
  SettingsPatch,
  Viewport,
} from '../api/types'
import { applyTheme } from '../lib/theme'

/** React Flow 卡片节点的数据类型 */
export type CardNodeData = { node: NodeDTO }

/** React Flow 问答卡片节点：类型固定为 card，id 直接使用后端节点 id */
export type CardFlowNode = Node<CardNodeData, 'card'>

/** React Flow 笔记卡片节点：数据结构与问答卡片一致，仅节点类型不同 */
export type NoteFlowNode = Node<CardNodeData, 'note'>

/** 画布上的真实节点（问答卡片 / 笔记卡片） */
export type GraphFlowNode = CardFlowNode | NoteFlowNode

/** 创建分支入参，坐标统一由后端按当前卡片尺寸计算 */
export interface CreateBranchPayload {
  origin: 'user' | 'suggestion'
  question: string
  suggestionId?: string
  /** 新卡片携带的附件 id 列表 */
  attachmentIds?: string[]
  x: number
  y: number
}

/** 分支输入条：挂在某张卡片下方，提交后才创建真正的子卡片 */
export interface BranchInput {
  id: string
  parentId: string
  /** 停止生成后回退时预填的提问 */
  initialQuestion?: string
}

/** 全局卡片尺寸的最小值（与后端一致，无上限） */
const MIN_CARD_WIDTH = 280
const MIN_CARD_HEIGHT = 240

/** 全局卡片尺寸，默认值与后端一致 */
const DEFAULT_CARD_SIZE = { width: 400, height: 560 }

/** 正文字号自动放大卡片的基准：14px 对应 400×560 */
const BASE_CARD_FONT_SIZE = 14

/** 笔记卡片的默认尺寸与最小尺寸（与后端 constants 一致） */
export const NOTE_DEFAULT_WIDTH = 320
export const NOTE_DEFAULT_HEIGHT = 220
export const NOTE_MIN_WIDTH = 280
export const NOTE_MIN_HEIGHT = 240

/** 个人偏好设置：设置里与画布外观/交互相关的字段（不含 API Key 与模型参数） */
export type Preferences = Pick<
  SettingsDTO,
  | 'cardWidth'
  | 'cardHeight'
  | 'cardGap'
  | 'doubleClickMs'
  | 'dragDriftDelayMs'
  | 'dragDriftDistance'
  | 'pointerMode'
  | 'cardFontSize'
  | 'autosaveMinutes'
  | 'undoSteps'
  | 'themeHue'
  | 'edgeWidth'
  | 'edgeColor'
  | 'noteLinkStyle'
  | 'noteLinkReleaseAction'
  | 'themeMode'
  | 'timeFormat'
  | 'provider'
  | 'thinkingEnabled'
  | 'webSearchEnabled'
  | 'webSearchMode'
  | 'sourcesPanelRatio'
  | 'panInertiaEnabled'
  | 'panInertiaCoefficient'
  | 'canvasStyle'
  | 'searchLimit'
  | 'autoParseAttachments'
  | 'maxUploadMb'
>

/** 与后端默认值保持一致，读取设置失败时沿用 */
const DEFAULT_PREFERENCES: Preferences = {
  cardWidth: DEFAULT_CARD_SIZE.width,
  cardHeight: DEFAULT_CARD_SIZE.height,
  cardGap: 80,
  doubleClickMs: 300,
  dragDriftDelayMs: 0,
  dragDriftDistance: 10,
  pointerMode: 'mouse',
  cardFontSize: 14,
  autosaveMinutes: 5,
  undoSteps: 10,
  themeHue: 173,
  edgeWidth: 2.0,
  edgeColor: '#454549',
  noteLinkStyle: 'orthogonal',
  noteLinkReleaseAction: 'none',
  themeMode: 'system',
  timeFormat: '24h',
  provider: 'deepseek',
  thinkingEnabled: true,
  webSearchEnabled: false,
  webSearchMode: 'smart',
  sourcesPanelRatio: 0.25,
  panInertiaEnabled: false,
  panInertiaCoefficient: 0.5,
  canvasStyle: 'none',
  searchLimit: 50,
  autoParseAttachments: false,
  maxUploadMb: 20,
}

/** 从设置 DTO 中摘出偏好字段，保证 store 与后端返回值同形 */
function pickPreferences(settings: SettingsDTO): Preferences {
  return {
    cardWidth: settings.cardWidth,
    cardHeight: settings.cardHeight,
    cardGap: settings.cardGap,
    doubleClickMs: settings.doubleClickMs,
    dragDriftDelayMs: settings.dragDriftDelayMs,
    dragDriftDistance: settings.dragDriftDistance,
    pointerMode: settings.pointerMode ?? 'mouse',
    cardFontSize: settings.cardFontSize,
    autosaveMinutes: settings.autosaveMinutes,
    undoSteps: settings.undoSteps,
    themeHue: settings.themeHue,
    edgeWidth: settings.edgeWidth,
    edgeColor: settings.edgeColor,
    noteLinkStyle: settings.noteLinkStyle ?? 'orthogonal',
    noteLinkReleaseAction: settings.noteLinkReleaseAction ?? 'none',
    themeMode: settings.themeMode,
    timeFormat: settings.timeFormat,
    provider: settings.provider,
    thinkingEnabled: settings.thinkingEnabled,
    webSearchEnabled: settings.webSearchEnabled,
    webSearchMode: settings.webSearchMode ?? 'smart',
    sourcesPanelRatio: settings.sourcesPanelRatio ?? 0.25,
    panInertiaEnabled: settings.panInertiaEnabled ?? false,
    panInertiaCoefficient: settings.panInertiaCoefficient ?? 0.5,
    canvasStyle: settings.canvasStyle ?? 'none',
    searchLimit: settings.searchLimit ?? 0,
    autoParseAttachments: settings.autoParseAttachments ?? false,
    maxUploadMb: settings.maxUploadMb ?? 20,
  }
}

/** 把补丁中与偏好相关的字段合并进当前偏好（忽略 Key 与模型参数） */
function mergePreferences(base: Preferences, patch: SettingsPatch): Preferences {
  return {
    cardWidth: patch.cardWidth ?? base.cardWidth,
    cardHeight: patch.cardHeight ?? base.cardHeight,
    cardGap: patch.cardGap ?? base.cardGap,
    doubleClickMs: patch.doubleClickMs ?? base.doubleClickMs,
    dragDriftDelayMs: patch.dragDriftDelayMs ?? base.dragDriftDelayMs,
    dragDriftDistance: patch.dragDriftDistance ?? base.dragDriftDistance,
    pointerMode: patch.pointerMode ?? base.pointerMode,
    cardFontSize: patch.cardFontSize ?? base.cardFontSize,
    autosaveMinutes: patch.autosaveMinutes ?? base.autosaveMinutes,
    undoSteps: patch.undoSteps ?? base.undoSteps,
    themeHue: patch.themeHue ?? base.themeHue,
    edgeWidth: patch.edgeWidth ?? base.edgeWidth,
    edgeColor: patch.edgeColor ?? base.edgeColor,
    noteLinkStyle: patch.noteLinkStyle ?? base.noteLinkStyle,
    noteLinkReleaseAction: patch.noteLinkReleaseAction ?? base.noteLinkReleaseAction,
    themeMode: patch.themeMode ?? base.themeMode,
    timeFormat: patch.timeFormat ?? base.timeFormat,
    provider: patch.provider ?? base.provider,
    thinkingEnabled: patch.thinkingEnabled ?? base.thinkingEnabled,
    webSearchEnabled: patch.webSearchEnabled ?? base.webSearchEnabled,
    webSearchMode: patch.webSearchMode ?? base.webSearchMode,
    sourcesPanelRatio: patch.sourcesPanelRatio ?? base.sourcesPanelRatio,
    panInertiaEnabled: patch.panInertiaEnabled ?? base.panInertiaEnabled,
    panInertiaCoefficient: patch.panInertiaCoefficient ?? base.panInertiaCoefficient,
    canvasStyle: patch.canvasStyle ?? base.canvasStyle,
    searchLimit: patch.searchLimit ?? base.searchLimit,
    autoParseAttachments: patch.autoParseAttachments ?? base.autoParseAttachments,
    // 上传上限由后端配置，前端补丁不修改
    maxUploadMb: base.maxUploadMb,
  }
}

function toFlowNode(node: NodeDTO): GraphFlowNode {
  return {
    id: node.id,
    // 笔记节点使用独立组件，避免渲染聊天专属 UI
    type: node.nodeType === 'note' ? 'note' : 'card',
    position: { x: node.x, y: node.y },
    data: { node },
  }
}

/** 流式中断控制器按节点维护，不进入 store 状态 */
const controllers = new Map<string, AbortController>()

/** 撤销快照：动作发生前的整份节点、连接数据、动作名与当时的全局卡片尺寸 */
interface UndoEntry {
  nodes: NodeDTO[]
  links: NoteLinkDTO[]
  edges: EdgeDTO[]
  label: string
  cardSize: { width: number; height: number }
}

/** 按画布隔离的撤销栈；模块级存储，避免进入 zustand 状态引起重渲染 */
const undoStacks = new Map<string, UndoEntry[]>()

/** PATCH 节点时可回写的字段（撤销时按差异提交） */
type NodePatchBody = {
  x?: number
  y?: number
  pinned?: boolean
  collapsed?: boolean
  branchAbove?: boolean
  noteMarkdown?: boolean
  noteInContext?: boolean
  title?: string
  prompt?: string
  content?: string
  width?: number
  height?: number
  suggestions?: NodeDTO['suggestions']
  suggestionsConsumed?: boolean
}

/** toast 定时器：模块级，避免进入 store 状态 */
let toastTimer: number | null = null

/** 终止某个节点的流式请求（撤销「生成中卡片」时先中断再删除） */
function abortStream(nodeId: string): void {
  controllers.get(nodeId)?.abort()
  controllers.delete(nodeId)
}

/** 动作失败时丢弃刚压入的快照，避免撤销栈留下无效条目 */
function dropLastUndo(projectId: string | null): void {
  if (!projectId) return
  undoStacks.get(projectId)?.pop()
}

/** 计算把当前节点回退到快照需要提交的字段；无变化时返回 null */
function buildUndoPatch(node: NodeDTO, snapshot: NodeDTO): NodePatchBody | null {
  const patch: NodePatchBody = {}
  if (node.x !== snapshot.x) patch.x = snapshot.x
  if (node.y !== snapshot.y) patch.y = snapshot.y
  if (node.pinned !== snapshot.pinned) patch.pinned = snapshot.pinned
  // 折叠状态与「整理分支到上方」开关
  if (node.collapsed !== snapshot.collapsed) patch.collapsed = snapshot.collapsed
  if (node.branchAbove !== snapshot.branchAbove) patch.branchAbove = snapshot.branchAbove
  // 标题（聊天卡片与笔记都复用 question）
  if (node.question !== snapshot.question) patch.title = snapshot.question
  if (node.prompt !== snapshot.prompt) patch.prompt = snapshot.prompt
  // 笔记正文单独回写；聊天卡片的回答不由撤销覆盖
  if (node.nodeType === 'note' && node.answer !== snapshot.answer) patch.content = snapshot.answer
  if (node.nodeType === 'note') {
    if (node.width !== snapshot.width && snapshot.width !== null) patch.width = snapshot.width
    if (node.height !== snapshot.height && snapshot.height !== null) patch.height = snapshot.height
    if (node.noteMarkdown !== snapshot.noteMarkdown) patch.noteMarkdown = snapshot.noteMarkdown
    if (node.noteInContext !== snapshot.noteInContext) patch.noteInContext = snapshot.noteInContext
  }
  if (JSON.stringify(node.suggestions) !== JSON.stringify(snapshot.suggestions)) {
    patch.suggestions = snapshot.suggestions
  }
  // 新增子卡片会把父节点候选方向标记为已消费，撤销时一并恢复
  if (node.suggestionsConsumed !== snapshot.suggestionsConsumed) {
    patch.suggestionsConsumed = snapshot.suggestionsConsumed
  }
  return Object.keys(patch).length > 0 ? patch : null
}

/** 收集一组节点及其全部后代 id（删除、拖动时本地同步使用） */
function collectSubtree(nodes: GraphFlowNode[], rootIds: string[]): Set<string> {
  const ids = new Set<string>(rootIds)
  let changed = true
  while (changed) {
    changed = false
    for (const item of nodes) {
      const parentId = item.data.node.parentId
      if (parentId && ids.has(parentId) && !ids.has(item.id)) {
        ids.add(item.id)
        changed = true
      }
    }
  }
  return ids
}

/** 过滤掉引用了被删节点的连接（后端会级联删除，这里同步保持本地一致） */
function dropLinksForNodes(links: NoteLinkDTO[], ids: Set<string>): NoteLinkDTO[] {
  return links.filter((link) => !ids.has(link.answerNodeId) && !ids.has(link.noteNodeId))
}

/** 元卡片：无父节点且为问答卡片（笔记节点同样 parentId 为空，不能当作元问题） */
function findRootNode(nodes: NodeDTO[]): NodeDTO | undefined {
  return nodes.find((node) => node.parentId === null && node.nodeType === 'chat')
}

/** 附件卡片是否被串联在对话卡片之间：上游与下游都能沿连接方向到达对话卡片 */
function isNoteBetweenChats(nodes: NodeDTO[], edges: EdgeDTO[], noteId: string): boolean {
  const typeById = new Map(nodes.map((node) => [node.id, node.nodeType]))
  if (typeById.get(noteId) !== 'note') return false

  const upstreamSeen = new Set<string>([noteId])
  const upstream = edges
    .filter((edge) => edge.targetId === noteId)
    .map((edge) => edge.sourceId)
  let hasChatUpstream = false
  while (upstream.length > 0) {
    const id = upstream.pop() as string
    if (upstreamSeen.has(id)) continue
    upstreamSeen.add(id)
    if (typeById.get(id) === 'chat') {
      hasChatUpstream = true
      break
    }
    for (const edge of edges) {
      if (edge.targetId === id) upstream.push(edge.sourceId)
    }
  }
  if (!hasChatUpstream) return false

  const downstreamSeen = new Set<string>([noteId])
  const downstream = edges
    .filter((edge) => edge.sourceId === noteId)
    .map((edge) => edge.targetId)
  while (downstream.length > 0) {
    const id = downstream.pop() as string
    if (downstreamSeen.has(id)) continue
    downstreamSeen.add(id)
    if (typeById.get(id) === 'chat') return true
    for (const edge of edges) {
      if (edge.sourceId === id) downstream.push(edge.targetId)
    }
  }
  return false
}

/** 搜索跳转的缩放策略：keep 保持当前缩放、reset 至少恢复到 100%、fit 适配视口 */
export type FocusZoomMode = 'keep' | 'reset' | 'fit'

/** 搜索跳转参数：命中字段与关键词用于把卡片内部滚动到命中位置 */
export interface FocusOptions {
  field?: 'project' | 'title' | 'answer'
  query?: string
  zoom?: FocusZoomMode
  /** 命中内容只闪烁一次，结束后恢复普通文本（侧边栏搜索使用） */
  flashOnly?: boolean
}

/** 一次搜索跳转请求；nonce 保证重复点击同一结果也会重新定位 */
interface FocusRequest {
  nodeId: string
  field: 'project' | 'title' | 'answer'
  query: string
  zoom: FocusZoomMode
  flashOnly: boolean
  nonce: number
}

interface GraphState {
  projects: ProjectDTO[]
  currentProjectId: string | null
  nodes: GraphFlowNode[]
  /** 回答卡片与笔记卡片之间的旧连接视图 */
  links: NoteLinkDTO[]
  /** 通用卡片连接：任意 chat / note 之间的 DAG 边 */
  edges: EdgeDTO[]
  /** 主选中：最后点击的卡片，供底部追问条绑定 */
  selectedNodeId: string | null
  /** 多选集合；主选中始终包含在内 */
  selectedNodeIds: string[]
  isStreamingIds: string[]
  /** 分支输入条（卡片下方长条），提交后才创建子卡片；同一时刻只保留一条 */
  branchInputs: BranchInput[]
  /** 分支输入草稿：parentId → 未提交文本，切换输入条后内容仍各自保留 */
  branchDrafts: Record<string, string>
  /** 分支输入的链接胶囊：parentId → 已识别的链接，提交时按编号拼回问题末尾 */
  branchUrlChips: Record<string, string[]>
  /** 自定义方向输入草稿：parentId → 未提交文本，各卡片独立保留 */
  ghostDrafts: Record<string, string>
  /** 自定义方向输入的链接胶囊：parentId → 已识别的链接 */
  ghostUrlChips: Record<string, string[]>
  /** 全局卡片尺寸，所有画布共用一份 */
  cardSize: { width: number; height: number }
  /** 个人偏好设置（外观、画布交互与保存参数），全局共用 */
  preferences: Preferences
  /** 当前火山方舟模型名，能力提示据此判断模态支持 */
  arkModel: string
  /** 火山方舟账号可见的模型列表；为空时设置页使用内置候选 */
  arkModels: ArkModelInfo[]
  arkModelsLoading: boolean
  /** 底部轻提示文案，2 秒后自动清空 */
  toast: string | null
  /** 新建分支卡片后的一次性检测信号：交给画布判断落点是否遮挡其它卡片的提问区 */
  layoutCheckNodeId: string | null
  /** 搜索结果跳转请求：nonce 递增保证同一张卡片也能重复定位 */
  focusRequest: FocusRequest | null

  loadProjects: () => Promise<void>
  openProject: (id: string) => Promise<void>
  /** 把当前画布内容快照压入该画布的撤销栈（在改动之前调用） */
  pushUndo: (label: string) => void
  /** 撤销当前画布的最近一步；按快照差异恢复/删除/回写节点 */
  undo: () => Promise<void>
  /** 保存当前画布快照（手动 Ctrl+S 与自动保存共用），不影响撤销栈 */
  saveCurrentProject: () => Promise<void>
  /** 底部轻提示，2 秒后自动消失 */
  showToast: (message: string) => void
  /** 请求画布检测某个新卡片是否遮挡其它卡片的提问区（仅新建分支时调用） */
  requestLayoutCheck: (nodeId: string) => void
  /** 检测处理完毕后清空请求信号 */
  clearLayoutCheck: () => void
  /** 请求把某张卡片居中显示并选中（搜索结果跳转使用） */
  requestFocus: (nodeId: string, options?: FocusOptions) => void
  createProject: (name?: string) => Promise<void>
  renameProject: (id: string, name: string) => Promise<void>
  /** 首轮回答完成后尝试自动命名；失败只告警，不影响画布 */
  autoNameProject: (id: string) => Promise<void>
  deleteProject: (id: string) => Promise<void>
  /** 导入历史文件：校验格式后新建画布并切换到该画布，失败返回 null */
  importProjectFile: (file: File) => Promise<string | null>
  /** 退出登录：中断全部流式请求并清空画布相关状态 */
  resetCanvas: () => void
  /** 单选：清空其它选中并设为主选中 */
  setSelected: (id: string | null) => void
  /** 框选：直接替换多选集合，最后一张作为主选中 */
  setSelectedNodes: (ids: string[]) => void
  /** Ctrl 多选切换：已选中则取消，否则追加并成为主选中 */
  toggleSelected: (id: string) => void
  /** 清空全部选中 */
  clearSelection: () => void
  /** 乐观切换固定状态，失败回滚 */
  togglePin: (nodeId: string) => Promise<void>
  /** 乐观切换折叠状态（只保留标题），失败回滚 */
  toggleCollapsed: (nodeId: string) => Promise<void>
  /** 乐观切换「整理分支到上方」，失败回滚 */
  toggleBranchAbove: (nodeId: string) => Promise<void>
  /** 乐观切换文字附件卡片的 Markdown 渲染，失败回滚 */
  toggleNoteMarkdown: (nodeId: string) => Promise<void>
  /** 乐观切换附件卡片是否进入上下文，失败回滚 */
  toggleNoteInContext: (nodeId: string) => Promise<void>
  /** 批量删除选中的卡片（含未选中分支时二次确认） */
  deleteSelected: () => Promise<void>
  /** 提交问题：待输入节点写入问题，已有问答的节点新建子卡片；返回要生成回答的节点 id */
  startQuestion: (nodeId: string, question: string, attachmentIds?: string[]) => Promise<string | null>
  /** 由 ghost 箭头创建子卡片，坐标以后端返回值为准 */
  createBranch: (parentId: string, payload: CreateBranchPayload) => Promise<void>
  /** 在指定卡片下方新增一条分支输入条（会收起其它卡片的输入条） */
  addBranchInput: (parentId: string, initialQuestion?: string) => void
  /** 移除分支输入条；已输入的文本保留在草稿中 */
  cancelBranchInput: (inputId: string) => void
  /** 写入分支输入草稿 */
  setBranchDraft: (parentId: string, text: string) => void
  /** 写入分支输入的链接胶囊 */
  setBranchUrlChips: (parentId: string, urls: string[]) => void
  /** 写入自定义方向输入草稿 */
  setGhostDraft: (parentId: string, text: string) => void
  /** 写入自定义方向输入的链接胶囊 */
  setGhostUrlChips: (parentId: string, urls: string[]) => void
  /** 提交分支问题：创建子卡片、写入落点并开始生成回答 */
  submitBranchInput: (inputId: string, question: string, attachmentIds?: string[]) => Promise<void>
  /** 更新卡片标题并同步后端返回的修改时间 */
  updateNodeTitle: (nodeId: string, title: string) => Promise<void>
  /** 更新用户原始提问（卡片顶部抽屉重新提交） */
  updateNodePrompt: (nodeId: string, prompt: string, attachmentIds?: string[]) => Promise<void>
  /** 删除某张卡片的全部后代（重新生成回答前使用），可撤销 */
  removeDescendants: (nodeId: string) => Promise<void>
  /** 停止生成：无可见输出时回退/删除；已有输出时进入暂停态并保留内容 */
  stopGeneration: (nodeId: string) => Promise<void>
  /** 继续生成暂停的回答：流式追加到现有正文与思考过程 */
  continueGeneration: (nodeId: string) => Promise<void>
  /** 在画布指定坐标新建笔记卡片并选中 */
  createNoteAt: (x: number, y: number) => Promise<void>
  /** 新建笔记卡片并连接到指定回答卡片，返回新笔记 id */
  createNoteLinkedTo: (x: number, y: number, answerNodeId: string) => Promise<string | null>
  /** 建立回答卡片到笔记卡片的连接 */
  createNoteLink: (answerNodeId: string, noteNodeId: string) => Promise<void>
  /** 删除单条笔记连接（乐观更新，失败回滚） */
  deleteNoteLink: (linkId: string) => Promise<void>
  /** 全量覆盖笔记连接（撤销恢复用），失败只提示 */
  syncNoteLinks: (links: { answerNodeId: string; noteNodeId: string }[]) => Promise<void>
  /** 建立任意两张卡片之间的通用连接 */
  createEdge: (sourceId: string, targetId: string) => Promise<void>
  /** 删除单条通用连接（乐观更新，失败回滚） */
  deleteEdge: (edgeId: string) => Promise<void>
  /** 全量覆盖通用连接（撤销恢复用） */
  syncEdges: (edges: { sourceId: string; targetId: string }[]) => Promise<void>
  /** 在画布指定坐标新建没有父节点的起始对话卡片 */
  createStartCard: (x: number, y: number) => Promise<void>
  /** 画布粘贴：按内容创建文本 / 图片 / 视频 / 音频 / 文件笔记卡片 */
  createNoteFromPaste: (
    x: number,
    y: number,
    input: {
      noteKind: NoteKind
      content?: string
      attachmentId?: string
      /** 文本卡片标题（导入纯文本文件时默认使用文件名） */
      title?: string
      /** 文本卡片是否按 Markdown 渲染 */
      markdown?: boolean
    },
  ) => Promise<void>
  /** 更新笔记标题（乐观更新，失败回滚） */
  updateNoteTitle: (nodeId: string, title: string) => Promise<void>
  /** 更新笔记正文（乐观更新，失败回滚） */
  updateNoteContent: (nodeId: string, content: string) => Promise<void>
  /** 空白附件卡片选择文件后写入附件并切换为对应子类型 */
  updateNoteAttachment: (nodeId: string, attachment: AttachmentDTO) => Promise<void>
  /** 纯文本文件导入：把附件卡片替换为文字卡片并展示文件内容 */
  updateNoteTextCard: (
    nodeId: string,
    input: { title?: string; content: string; markdown: boolean },
  ) => Promise<void>
  /** 更新笔记独立尺寸，最小 280×240，无上限 */
  updateNoteSize: (nodeId: string, width: number, height: number) => Promise<void>
  runAnswer: (nodeId: string) => Promise<void>
  savePosition: (nodeId: string, x: number, y: number) => Promise<void>
  regenerate: (nodeId: string) => Promise<void>
  regenerateSuggestions: (nodeId: string) => Promise<void>
  deleteNode: (nodeId: string) => Promise<void>
  setViewport: (viewport: Viewport) => Promise<void>
  /** 读取个人偏好设置（失败只告警，不阻塞画布），并同步卡片尺寸 */
  loadPreferences: () => Promise<void>
  /** 拉取火山方舟模型列表；失败时静默回落到内置列表，不弹出错误 */
  loadArkModels: () => Promise<void>
  /** 乐观更新个人偏好并持久化；失败回滚并抛出，成功返回后端最新设置 */
  updatePreferences: (patch: SettingsPatch) => Promise<SettingsDTO | null>
  /** 仅更新本地尺寸，用于拖拽实时预览 */
  setCardSize: (width: number, height: number) => void
  /** 把当前尺寸持久化到设置 */
  saveCardSize: () => Promise<void>
}

export const useGraphStore = create<GraphState>()((set, get) => {
  /** 只替换目标节点的数据，其余节点保持同一引用，配合 memo 避免整体重渲染 */
  const patchNode = (nodeId: string, patch: (node: NodeDTO) => NodeDTO) => {
    set((state) => ({
      nodes: state.nodes.map((item) =>
        item.id === nodeId ? { ...item, data: { node: patch(item.data.node) } } : item,
      ),
    }))
  }

  const removeStreamingId = (nodeId: string) => {
    set((state) => ({ isStreamingIds: state.isStreamingIds.filter((id) => id !== nodeId) }))
  }

  /** 把偏好写入 store，同时让卡片尺寸与设置保持一致 */
  const syncPreferences = (preferences: Preferences) => ({
    preferences,
    cardSize: { width: preferences.cardWidth, height: preferences.cardHeight },
  })

  /** 新建笔记并写入 store（不含撤销与错误提示，供 createNoteAt / createNoteLinkedTo 复用） */
  const createNoteNode = async (
    x: number,
    y: number,
    input?: {
      noteKind?: NoteKind
      content?: string
      attachments?: string[]
      title?: string
      noteMarkdown?: boolean
    },
  ): Promise<NodeDTO | null> => {
    const projectId = get().currentProjectId
    if (!projectId) return null
    const note = await api.createNote(projectId, { x, y, ...input })
    // 新建后立即选中，用户可直接编辑标题与正文
    set((state) => ({
      nodes: [...state.nodes, toFlowNode(note)],
      selectedNodeId: note.id,
      selectedNodeIds: [note.id],
    }))
    return note
  }

  /** 重新拉取通用连接，保证分支/粘贴创建后的边与后端一致 */
  const refreshEdges = async (projectId: string) => {
    const edges = await api.listEdges(projectId)
    set({ edges })
  }

  /** 调用后端建立笔记连接并写入本地，失败时提示（不处理撤销） */
  const linkNote = async (
    answerNodeId: string,
    noteNodeId: string,
  ): Promise<NoteLinkDTO | null> => {
    const projectId = get().currentProjectId
    if (!projectId) return null
    try {
      const link = await api.createNoteLink(projectId, { answerNodeId, noteNodeId })
      set((state) => ({
        // 重复连接后端返回已有记录，按 id 去重
        links: state.links.some((item) => item.id === link.id)
          ? state.links
          : [...state.links, link],
      }))
      await refreshEdges(projectId)
      return link
    } catch (err) {
      console.warn('创建笔记连接失败', err)
      get().showToast('创建笔记连接失败')
      return null
    }
  }

  return {
    projects: [],
    currentProjectId: null,
    nodes: [],
    links: [],
    edges: [],
    selectedNodeId: null,
    selectedNodeIds: [],
    isStreamingIds: [],
    branchInputs: [],
    branchDrafts: {},
    branchUrlChips: {},
    ghostDrafts: {},
    ghostUrlChips: {},
    cardSize: { ...DEFAULT_CARD_SIZE },
    preferences: { ...DEFAULT_PREFERENCES },
    arkModel: '',
    arkModels: [],
    arkModelsLoading: false,
    toast: null,
    layoutCheckNodeId: null,
    focusRequest: null,

    loadProjects: async () => {
      const projects = await api.listProjects()
      set({ projects })
    },

    openProject: async (id) => {
      // 切换画布时中断旧画布仍在进行的流
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
      const graph = await api.getGraph(id)
      const nodes = graph.nodes.map(toFlowNode)
      const root = findRootNode(graph.nodes)
      set({
        currentProjectId: id,
        nodes,
        links: graph.links ?? [],
        edges: graph.edges ?? [],
        selectedNodeId: root?.id ?? null,
        selectedNodeIds: root ? [root.id] : [],
        isStreamingIds: [],
        branchInputs: [],
        branchDrafts: {},
        branchUrlChips: {},
        ghostDrafts: {},
        ghostUrlChips: {},
        // 切换画布后丢弃上一条跳转请求，避免定位到同 id 卡片的错误位置
        focusRequest: null,
        projects: get().projects.map((project) =>
          project.id === graph.project.id ? graph.project : project,
        ),
      })
    },

    pushUndo: (label) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      // 深拷贝当前节点，避免后续乐观更新污染快照
      const snapshot: NodeDTO[] = JSON.parse(
        JSON.stringify(get().nodes.map((item) => item.data.node)),
      )
      // 连接关系同样深拷贝，撤销时按快照全量覆盖
      const links: NoteLinkDTO[] = JSON.parse(JSON.stringify(get().links))
      const edges: EdgeDTO[] = JSON.parse(JSON.stringify(get().edges))
      const stack = undoStacks.get(projectId) ?? []
      // 卡片尺寸一并快照，撤销「调整卡片大小」时可恢复全局尺寸
      stack.push({ nodes: snapshot, links, edges, label, cardSize: { ...get().cardSize } })
      const depth = Math.max(1, get().preferences.undoSteps)
      while (stack.length > depth) stack.shift()
      undoStacks.set(projectId, stack)
    },

    undo: async () => {
      const projectId = get().currentProjectId
      const stack = projectId ? undoStacks.get(projectId) : undefined
      const entry = stack?.pop()
      if (!projectId || !stack || !entry) {
        get().showToast('没有可撤销的操作')
        return
      }

      const current = get().nodes.map((item) => item.data.node)
      const currentById = new Map(current.map((node) => [node.id, node]))
      const snapshotById = new Map(entry.nodes.map((node) => [node.id, node]))
      // 三类差异：新增（快照没有）、删除（当前没有）、字段变化（两边都有）
      const created = current.filter((node) => !snapshotById.has(node.id))
      const deleted = entry.nodes.filter((node) => !currentById.has(node.id))

      // 新增节点：先按内容询问，确认后再中断流式并删除
      const createdIds = new Set(created.map((node) => node.id))
      for (const node of created) {
        if (node.answer.trim() || node.question.trim()) {
          if (!window.confirm('该卡片已有内容，是否删除？')) {
            // 取消则把快照放回栈顶，本次撤销不做任何改动
            stack.push(entry)
            return
          }
        }
      }

      try {
        // 先恢复全局卡片尺寸：与当前不同才提交，失败抛错交由下方统一处理
        const currentSize = get().cardSize
        if (
          entry.cardSize.width !== currentSize.width ||
          entry.cardSize.height !== currentSize.height
        ) {
          await get().updatePreferences({
            cardWidth: entry.cardSize.width,
            cardHeight: entry.cardSize.height,
          })
        }
        // 生成中的卡片先终止流式，避免删除后仍有事件写回已移除的节点
        for (const node of created) {
          if (node.status === 'streaming') abortStream(node.id)
        }
        // 只删除新增集合里的根节点，后代由后端级联删除
        for (const node of created) {
          if (node.parentId && createdIds.has(node.parentId)) continue
          try {
            await api.deleteNode(node.id)
          } catch (err) {
            // 节点已不存在时忽略，继续处理其它差异
            if (!(err instanceof ApiError) || (err.status !== 400 && err.status !== 404)) throw err
          }
        }

        // 被删除的节点按创建时间排序恢复，保证父节点先于子节点入库
        if (deleted.length > 0) {
          const ordered = [...deleted].sort((a, b) =>
            (a.createdAt ?? '').localeCompare(b.createdAt ?? ''),
          )
          await api.restoreNodes(
            projectId,
            ordered,
            entry.edges.map((edge) => ({
              sourceId: edge.sourceId,
              targetId: edge.targetId,
            })),
          )
        }

        // 逐节点回写字段差异（坐标、固定、标题、正文、尺寸、候选方向）
        for (const node of current) {
          const snapshot = snapshotById.get(node.id)
          if (!snapshot) continue
          const patch = buildUndoPatch(node, snapshot)
          if (patch) await api.patchNode(node.id, patch)
        }
      } catch (err) {
        console.warn('撤销失败', err)
        window.alert('撤销失败，请重试')
        return
      }

      // 节点恢复完成后按快照全量覆盖连接；失败只提示，不阻塞节点恢复
      try {
        const edges = await api.syncEdges(
          projectId,
          entry.edges.map((edge) => ({
            sourceId: edge.sourceId,
            targetId: edge.targetId,
          })),
        )
        set({ edges })
      } catch (err) {
        console.warn('撤销通用连接失败', err)
        get().showToast('恢复连接失败')
      }

      set((state) => ({
        isStreamingIds: state.isStreamingIds.filter((id) => !createdIds.has(id)),
        // 被删除的新增节点仍可能残留在本地连接里，先过滤再由 openProject 校准
        links: dropLinksForNodes(state.links, createdIds),
      }))
      // 全部 API 成功后重新拉取图，保证 store 与后端一致，并清空选择
      await get().openProject(projectId)
      set({ selectedNodeId: null, selectedNodeIds: [] })
    },

    saveCurrentProject: async () => {
      const projectId = get().currentProjectId
      if (!projectId) return
      try {
        await api.saveProject(projectId)
        get().showToast('已保存')
      } catch (err) {
        console.warn('保存画布失败', err)
        window.alert('保存失败，请稍后重试')
      }
    },

    showToast: (message) => {
      if (toastTimer !== null) window.clearTimeout(toastTimer)
      set({ toast: message })
      toastTimer = window.setTimeout(() => {
        toastTimer = null
        set({ toast: null })
      }, 2000)
    },

    requestLayoutCheck: (nodeId) => set({ layoutCheckNodeId: nodeId }),

    clearLayoutCheck: () => set({ layoutCheckNodeId: null }),

    requestFocus: (nodeId, options) =>
      set((state) => ({
        // 跳转同时选中该卡片，便于后续操作与层级抬升
        selectedNodeId: nodeId,
        selectedNodeIds: [nodeId],
        focusRequest: {
          nodeId,
          field: options?.field ?? 'project',
          query: options?.query ?? '',
          zoom: options?.zoom ?? 'keep',
          flashOnly: options?.flashOnly ?? false,
          nonce: (state.focusRequest?.nonce ?? 0) + 1,
        },
      })),

    createProject: async (name) => {
      const graph = await api.createProject(name)
      const nodes = graph.nodes.map(toFlowNode)
      const root = findRootNode(graph.nodes)
      set((state) => ({
        projects: [graph.project, ...state.projects],
        currentProjectId: graph.project.id,
        nodes,
        links: graph.links ?? [],
        edges: graph.edges ?? [],
        selectedNodeId: root?.id ?? null,
        selectedNodeIds: root ? [root.id] : [],
        isStreamingIds: [],
        branchInputs: [],
        branchDrafts: {},
        branchUrlChips: {},
        ghostDrafts: {},
        ghostUrlChips: {},
      }))
    },

    renameProject: async (id, name) => {
      const project = await api.patchProject(id, { name })
      set((state) => ({
        // 合并而非替换，保留侧边栏需要的 rootQuestion / nodeCount
        projects: state.projects.map((item) => (item.id === id ? { ...item, ...project } : item)),
      }))
    },

    autoNameProject: async (id) => {
      try {
        const project = await api.autoNameProject(id)
        // 服务端可能因用户已改名而保持原名，这里按返回值覆盖即可
        set((state) => ({
          projects: state.projects.map((item) =>
            item.id === id ? { ...item, ...project } : item,
          ),
        }))
      } catch (err) {
        // 自动命名属于增强体验，失败不影响画布内容
        console.warn('画布自动命名失败', err)
      }
    },

    deleteProject: async (id) => {
      if (!window.confirm('确定删除这个画布及其全部卡片吗？此操作不可恢复。')) return
      await api.deleteProject(id)
      set((state) => {
        const rest = state.projects.filter((project) => project.id !== id)
        if (state.currentProjectId !== id) return { projects: rest }
        return {
          projects: rest,
          currentProjectId: null,
          nodes: [],
          links: [],
          selectedNodeId: null,
          selectedNodeIds: [],
          branchInputs: [],
          branchDrafts: {},
          branchUrlChips: {},
          ghostDrafts: {},
          ghostUrlChips: {},
        }
      })
    },

    importProjectFile: async (file) => {
      let parsed: ExportFile
      try {
        parsed = JSON.parse(await file.text()) as ExportFile
      } catch {
        window.alert('无法读取导入文件，请选择本应用导出的 JSON 文件')
        return null
      }

      // 校验文件标识与版本，避免把无关 JSON 提交给后端
      if (parsed?.app !== 'tree-thinking') {
        window.alert('不是本应用导出的画布文件')
        return null
      }
      if (parsed.version !== 1) {
        window.alert('不支持的导出文件版本')
        return null
      }
      if (!Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
        window.alert('导入文件里没有节点')
        return null
      }

      try {
        // 后端生成新 id 并重建父子关系，前端刷新列表后切到新画布
        const result = await api.importProject(parsed)
        await get().loadProjects()
        await get().openProject(result.project.id)
        get().showToast('已导入画布')
        return result.project.id
      } catch (err) {
        console.warn('导入画布失败', err)
        window.alert(err instanceof Error ? err.message : '导入失败，请稍后重试')
        return null
      }
    },

    resetCanvas: () => {
      // 退出登录：先中断仍在进行的流式请求，再清空画布数据与撤销栈
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
      undoStacks.clear()
      set({
        projects: [],
        currentProjectId: null,
        nodes: [],
        links: [],
        selectedNodeId: null,
        selectedNodeIds: [],
        isStreamingIds: [],
        branchInputs: [],
        branchDrafts: {},
        branchUrlChips: {},
        ghostDrafts: {},
        ghostUrlChips: {},
        focusRequest: null,
        toast: null,
      })
    },

    setSelected: (id) => set({ selectedNodeId: id, selectedNodeIds: id ? [id] : [] }),

    /** 框选：保持传入顺序，最后一张作为主选中 */
    setSelectedNodes: (ids) =>
      set({ selectedNodeIds: ids, selectedNodeId: ids[ids.length - 1] ?? null }),

    toggleSelected: (id) =>
      set((state) => {
        // 已选中则取消；取消主选中时把剩余集合中最后一张卡片作为主选中
        if (state.selectedNodeIds.includes(id)) {
          const rest = state.selectedNodeIds.filter((item) => item !== id)
          return {
            selectedNodeIds: rest,
            selectedNodeId:
              state.selectedNodeId === id ? (rest[rest.length - 1] ?? null) : state.selectedNodeId,
          }
        }
        return { selectedNodeIds: [...state.selectedNodeIds, id], selectedNodeId: id }
      }),

    clearSelection: () => set({ selectedNodeId: null, selectedNodeIds: [] }),

    togglePin: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return
      const pinned = !node.pinned
      get().pushUndo('固定状态')
      // 先本地切换，保证图标即时响应，失败再回滚
      patchNode(nodeId, (current) => ({ ...current, pinned }))
      try {
        const updated = await api.patchNode(nodeId, { pinned })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('切换固定状态失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, pinned: node.pinned }))
        window.alert('切换固定状态失败，请稍后重试')
      }
    },

    toggleCollapsed: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return
      const collapsed = !node.collapsed
      get().pushUndo(collapsed ? '折叠卡片' : '展开卡片')
      // 先本地切换，保证卡片即时收缩 / 展开，失败再回滚
      patchNode(nodeId, (current) => ({ ...current, collapsed }))
      try {
        const updated = await api.patchNode(nodeId, { collapsed })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('切换折叠状态失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, collapsed: node.collapsed }))
        window.alert('切换折叠状态失败，请稍后重试')
      }
    },

    toggleBranchAbove: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return
      const branchAbove = !node.branchAbove
      get().pushUndo('整理分支到上方')
      // 先本地切换，保证右键菜单勾选态即时响应，失败再回滚
      patchNode(nodeId, (current) => ({ ...current, branchAbove }))
      try {
        const updated = await api.patchNode(nodeId, { branchAbove })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('切换分支整理方向失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, branchAbove: node.branchAbove }))
        window.alert('切换分支整理方向失败，请稍后重试')
      }
    },

    toggleNoteMarkdown: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      const noteMarkdown = !node.noteMarkdown
      get().pushUndo(noteMarkdown ? '启用 Markdown 渲染' : '关闭 Markdown 渲染')
      // 先本地切换，保证右键菜单勾选与正文渲染即时响应，失败再回滚
      patchNode(nodeId, (current) => ({ ...current, noteMarkdown }))
      try {
        const updated = await api.patchNode(nodeId, { noteMarkdown })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('切换 Markdown 渲染失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, noteMarkdown: node.noteMarkdown }))
        window.alert('切换 Markdown 渲染失败，请稍后重试')
      }
    },

    toggleNoteInContext: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      const noteInContext = !node.noteInContext
      get().pushUndo(noteInContext ? '附件卡片进入上下文' : '附件卡片移出上下文')
      // 先本地切换，保证右键菜单勾选与卡片提示即时响应，失败再回滚
      patchNode(nodeId, (current) => ({ ...current, noteInContext }))
      try {
        const updated = await api.patchNode(nodeId, { noteInContext })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('切换上下文开关失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, noteInContext: node.noteInContext }))
        window.alert('切换上下文开关失败，请稍后重试')
      }
    },

    deleteSelected: async () => {
      const { nodes, edges, selectedNodeIds } = get()
      const selected = new Set(selectedNodeIds)
      if (selected.size === 0) return

      // 只删除「选中集合里没有选中父节点」的根，其余由后端级联
      const roots = nodes
        .filter((item) => {
          if (!selected.has(item.id)) return false
          return !edges.some(
            (edge) => edge.targetId === item.id && selected.has(edge.sourceId),
          )
        })
        .map((item) => item.id)
      if (roots.length === 0) return

      // 选中集合之外仍有下游卡片时先确认
      const hasUnselectedDescendants = edges.some(
        (edge) => selected.has(edge.sourceId) && !selected.has(edge.targetId),
      )
      if (
        hasUnselectedDescendants &&
        !window.confirm('所选卡片包含未选中的下游卡片，是否连同它们一起删除？')
      ) {
        return
      }

      get().pushUndo('批量删除')
      for (const id of selected) {
        controllers.get(id)?.abort()
        controllers.delete(id)
      }

      let deleted = new Set(selected)
      try {
        const results = await Promise.all(roots.map((id) => api.deleteNode(id)))
        const returned = results.flatMap((result) => result.deletedIds ?? [])
        if (returned.length > 0) deleted = new Set(returned)
      } catch (err) {
        console.warn('批量删除失败', err)
        dropLastUndo(get().currentProjectId)
        window.alert('删除失败，请稍后重试')
        return
      }

      set((state) => ({
        nodes: state.nodes.filter((item) => !deleted.has(item.id)),
        links: dropLinksForNodes(state.links, deleted),
        edges: state.edges.filter(
          (edge) => !deleted.has(edge.sourceId) && !deleted.has(edge.targetId),
        ),
        selectedNodeId: null,
        selectedNodeIds: [],
        isStreamingIds: state.isStreamingIds.filter((id) => !deleted.has(id)),
      }))
    },

    startQuestion: async (nodeId, question, attachmentIds) => {
      const text = question.trim()
      if (!text) return null
      const projectId = get().currentProjectId
      if (!projectId) return null

      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return null

      // 待输入的卡片（通常是根卡片）直接写入问题
      if (node.status === 'input') {
        const updated = await api.setNodeQuestion(nodeId, text, attachmentIds)
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
        // 最早起始卡片的问题变化后同步画布摘要，多起始卡片互不覆盖
        const roots = get()
          .nodes.map((item) => item.data.node)
          .filter((item) => item.parentId === null && item.nodeType === 'chat')
          .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
        if (roots[0]?.id === node.id) {
          set((state) => ({
            projects: state.projects.map((project) =>
              project.id === projectId ? { ...project, rootQuestion: text } : project,
            ),
          }))
        }
        return nodeId
      }

      // 已有问答的卡片：新建子卡片并选中它
      const child = await api.createNode(projectId, {
        parentId: nodeId,
        question: text,
        origin: 'user',
        attachments: attachmentIds,
      })
      // 一旦继续追问，父卡片这一轮候选方向即结束，整组隐藏
      patchNode(nodeId, (current) => ({ ...current, suggestionsConsumed: true }))
      set((state) => ({
        nodes: [...state.nodes, toFlowNode(child)],
        selectedNodeId: child.id,
        selectedNodeIds: [child.id],
      }))
      await refreshEdges(projectId)
      return child.id
    },

    createBranch: async (parentId, payload) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('新增卡片')

      let child: NodeDTO
      try {
        child = await api.createNode(projectId, {
          parentId,
          question: payload.question,
          origin: payload.origin,
          suggestionId: payload.suggestionId,
          attachments: payload.attachmentIds,
        })
      } catch (err) {
        console.warn('创建分支失败', err)
        dropLastUndo(projectId)
        window.alert('创建分支失败，请稍后重试')
        return
      }

      // 坐标直接用后端返回值，保证同一父卡片的兄弟节点错落一致
      set((state) => ({
        nodes: [...state.nodes, toFlowNode(child)],
        selectedNodeId: child.id,
        selectedNodeIds: [child.id],
      }))
      // 由建议派生的子卡片意味着该轮候选方向已被消费；自定义输入与分支输入同样隐藏整组
      patchNode(parentId, (node) => ({ ...node, suggestionsConsumed: true }))
      await refreshEdges(projectId)
      // 新卡片可能压住其它卡片的提问区，交给画布检测后决定是否整理
      get().requestLayoutCheck(child.id)

      await get().runAnswer(child.id)
    },

    addBranchInput: (parentId, initialQuestion) =>
      set((state) => {
        // 同一时刻只保留一条输入条：同一父卡片不重复创建，其它父卡片的输入条收起
        if (state.branchInputs.some((item) => item.parentId === parentId)) return state
        return {
          branchInputs: [
            {
              id: `branch-input-${crypto.randomUUID()}`,
              parentId,
              ...(initialQuestion ? { initialQuestion } : {}),
            },
          ],
          // 回退预填的提问写入草稿，打开即可继续编辑
          branchDrafts: initialQuestion
            ? { ...state.branchDrafts, [parentId]: initialQuestion }
            : state.branchDrafts,
        }
      }),

    cancelBranchInput: (inputId) =>
      set((state) => ({
        // 草稿保留在 branchDrafts 中，再次打开同一卡片可恢复
        branchInputs: state.branchInputs.filter((item) => item.id !== inputId),
      })),

    setBranchDraft: (parentId, text) =>
      set((state) => ({
        branchDrafts: { ...state.branchDrafts, [parentId]: text },
      })),

    setBranchUrlChips: (parentId, urls) =>
      set((state) => ({
        branchUrlChips: { ...state.branchUrlChips, [parentId]: urls },
      })),

    setGhostDraft: (parentId, text) =>
      set((state) => ({
        ghostDrafts: { ...state.ghostDrafts, [parentId]: text },
      })),

    setGhostUrlChips: (parentId, urls) =>
      set((state) => ({
        ghostUrlChips: { ...state.ghostUrlChips, [parentId]: urls },
      })),

    submitBranchInput: async (inputId, question, attachmentIds) => {
      const text = question.trim()
      if (!text) return
      const { branchInputs, nodes, currentProjectId } = get()
      const input = branchInputs.find((item) => item.id === inputId)
      if (!input || !currentProjectId) return
      const parent = nodes.find((item) => item.id === input.parentId)
      if (!parent) return

      let child: NodeDTO
      get().pushUndo('新增分支卡片')
      try {
        // 坐标由后端按当前卡片尺寸与分支规则计算，直接使用返回值
        child = await api.createNode(currentProjectId, {
          parentId: input.parentId,
          question: text,
          origin: 'user',
          attachments: attachmentIds,
        })
      } catch (err) {
        console.warn('提交分支失败', err)
        dropLastUndo(currentProjectId)
        window.alert('创建分支失败，请稍后重试')
        return
      }

      // 分支输入提交后，父卡片这一轮候选方向同样结束
      patchNode(input.parentId, (node) => ({ ...node, suggestionsConsumed: true }))
      set((state) => {
        // 提交成功后清除该卡片的草稿与链接胶囊，避免下次打开残留旧内容
        const drafts = { ...state.branchDrafts }
        delete drafts[input.parentId]
        const urlChips = { ...state.branchUrlChips }
        delete urlChips[input.parentId]
        return {
          nodes: [...state.nodes, toFlowNode(child)],
          branchInputs: state.branchInputs.filter((item) => item.id !== inputId),
          branchDrafts: drafts,
          branchUrlChips: urlChips,
          selectedNodeId: child.id,
          selectedNodeIds: [child.id],
        }
      })
      await refreshEdges(currentProjectId)
      // 新卡片可能压住其它卡片的提问区，交给画布检测后决定是否整理
      get().requestLayoutCheck(child.id)
      await get().runAnswer(child.id)
    },

    updateNodeTitle: async (nodeId, title) => {
      get().pushUndo('编辑卡片')
      try {
        const updated = await api.patchNode(nodeId, { title })
        // 合并后端返回值；手动改过标题后标记，重新提交提问时不再自动覆盖
        patchNode(nodeId, (node) => ({ ...node, ...updated, titleCustom: true }))
      } catch (err) {
        console.warn('更新标题失败', err)
        dropLastUndo(get().currentProjectId)
        window.alert('更新标题失败，请稍后重试')
      }
    },

    updateNodePrompt: async (nodeId, prompt, attachmentIds) => {
      get().pushUndo('编辑提问')
      try {
        const updated = await api.patchNode(nodeId, {
          prompt,
          ...(attachmentIds ? { attachments: attachmentIds } : {}),
        })
        patchNode(nodeId, (node) => ({ ...node, ...updated }))
      } catch (err) {
        console.warn('更新提问失败', err)
        dropLastUndo(get().currentProjectId)
        window.alert('更新提问失败，请稍后重试')
      }
    },

    removeDescendants: async (nodeId) => {
      const { nodes, edges, currentProjectId } = get()
      const childRoots = edges
        .filter((edge) => edge.sourceId === nodeId)
        .map((edge) => edge.targetId)
      if (childRoots.length === 0) return

      // 先快照，撤销可恢复被删掉的后续卡片
      get().pushUndo('重新生成回答')
      const removing = collectSubtree(nodes, childRoots)
      for (const id of removing) abortStream(id)

      let deleted = new Set(removing)
      try {
        const results = await Promise.all(childRoots.map((id) => api.deleteNode(id)))
        const returned = results.flatMap((result) => result.deletedIds ?? [])
        if (returned.length > 0) deleted = new Set(returned)
      } catch (err) {
        console.warn('删除后续卡片失败', err)
        dropLastUndo(currentProjectId)
        window.alert('删除后续卡片失败，请稍后重试')
        throw err
      }

      set((state) => ({
        nodes: state.nodes.filter((item) => !deleted.has(item.id)),
        links: dropLinksForNodes(state.links, deleted),
        edges: state.edges.filter(
          (edge) => !deleted.has(edge.sourceId) && !deleted.has(edge.targetId),
        ),
        isStreamingIds: state.isStreamingIds.filter((id) => !deleted.has(id)),
        selectedNodeId: state.selectedNodeId && deleted.has(state.selectedNodeId) ? null : state.selectedNodeId,
        selectedNodeIds: state.selectedNodeIds.filter((id) => !deleted.has(id)),
      }))
    },

    stopGeneration: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return
      // 立即中断前端 SSE，后续增量不会再写回
      abortStream(nodeId)
      removeStreamingId(nodeId)

      // 已有可见输出：把停止瞬间的内存内容一并提交，后端落库后返回 paused
      if (node.answer.trim()) {
        try {
          const updated = await api.stopNode(nodeId, {
            answer: node.answer,
            reasoning: node.reasoning,
            sources: node.sources,
          })
          // 直接采用后端返回值，不再用本地空值覆盖已生成内容
          patchNode(nodeId, (current) => ({ ...current, ...updated, status: 'paused' }))
        } catch (err) {
          console.warn('停止生成失败', err)
          // 请求失败时保留内存中的内容，仅切换状态
          patchNode(nodeId, (current) => ({ ...current, status: 'paused' }))
        }
        return
      }

      // 元问题：回到输入态，保留原始提问供用户修改后重新提交
      if (node.parentId === null && node.nodeType === 'chat') {
        try {
          const updated = await api.stopNode(nodeId)
          patchNode(nodeId, (current) => ({
            ...current,
            ...updated,
            status: 'input',
            answer: '',
            reasoning: '',
            sources: [],
            suggestions: [],
          }))
        } catch (err) {
          console.warn('停止生成失败', err)
          patchNode(nodeId, (current) => ({
            ...current,
            status: 'input',
            answer: '',
            reasoning: '',
            sources: [],
            suggestions: [],
          }))
        }
        return
      }

      // 其余卡片：删除本次生成的卡片，并尽量回到输入环节
      const parentId = node.parentId
      if (!parentId) return
      const prompt = node.prompt || node.question
      const origin = node.origin
      const removing = collectSubtree(get().nodes, [nodeId])
      try {
        await api.deleteNode(nodeId)
      } catch (err) {
        // 卡片已不存在时忽略，保持本地一致
        if (!(err instanceof ApiError) || (err.status !== 400 && err.status !== 404)) {
          console.warn('停止生成时删除卡片失败', err)
        }
      }

      set((state) => ({
        nodes: state.nodes.filter((item) => !removing.has(item.id)),
        links: dropLinksForNodes(state.links, removing),
        isStreamingIds: state.isStreamingIds.filter((id) => !removing.has(id)),
        selectedNodeId: parentId,
        selectedNodeIds: parentId ? [parentId] : [],
        // 预填被删卡片发送给模型的问题，父卡片的默认输入框会展开并带入该内容
        ghostDrafts: prompt
          ? { ...state.ghostDrafts, [parentId]: prompt }
          : state.ghostDrafts,
      }))
      // 恢复父卡片的候选方向与输入入口
      patchNode(parentId, (parent) => ({ ...parent, suggestionsConsumed: false }))
      if (origin === 'user' && prompt) {
        // 与 addBranchInput 一致：只保留这一条输入条，并把原提问写进草稿
        set((state) => ({
          branchInputs: [
            {
              id: `branch-input-${crypto.randomUUID()}`,
              parentId,
              initialQuestion: prompt,
            },
          ],
          branchDrafts: { ...state.branchDrafts, [parentId]: prompt },
        }))
      }
    },

    continueGeneration: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return
      // 智能搜索使用过工具的回答无法从中断处续写，直接提示且不发请求
      if (node.webToolUsed) {
        get().showToast('智能搜索产生的回答不支持继续生成，请重新输入问题')
        return
      }
      // 保留已生成内容，仅把状态切回流式；错误信息在续写成功后清空
      patchNode(nodeId, (current) => ({ ...current, status: 'streaming', error: null }))
      set((state) => ({
        isStreamingIds: [...state.isStreamingIds.filter((id) => id !== nodeId), nodeId],
      }))

      // 与 runAnswer 一致：先登记新控制器再中断旧流，避免旧流清理覆盖本次状态
      const previous = controllers.get(nodeId)
      const controller = new AbortController()
      controllers.set(nodeId, controller)
      previous?.abort()

      // 增量按 ~30fps 批量写回，避免逐 token 重新解析整段 Markdown
      let pendingAnswer = ''
      let pendingReasoning = ''
      let flushTimer: number | null = null

      const flush = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer)
          flushTimer = null
        }
        if (pendingReasoning) {
          const chunk = pendingReasoning
          pendingReasoning = ''
          patchNode(nodeId, (current) => ({
            ...current,
            reasoning: current.reasoning + chunk,
          }))
        }
        if (pendingAnswer) {
          const chunk = pendingAnswer
          pendingAnswer = ''
          patchNode(nodeId, (current) => ({ ...current, answer: current.answer + chunk }))
        }
      }

      const scheduleFlush = () => {
        if (flushTimer !== null) return
        flushTimer = window.setTimeout(flush, 32)
      }

      const dropPending = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer)
          flushTimer = null
        }
        pendingAnswer = ''
        pendingReasoning = ''
      }

      try {
        await api.continueNode(
          nodeId,
          {
            onTitle: ({ title, projectId }) => {
              // 画布自动标题已生成：只更新列表中的名称，其它字段保持不变
              set((state) => ({
                projects: state.projects.map((project) =>
                  project.id === projectId ? { ...project, name: title } : project,
                ),
              }))
            },
            onReasoning: (reasoning) => {
              pendingReasoning += reasoning
              scheduleFlush()
            },
            onDelta: (delta) => {
              pendingAnswer += delta
              scheduleFlush()
            },
            onDone: (payload) => {
              flush()
              patchNode(nodeId, (current) => {
                // 已停止（paused/input）或节点被删除时保留原内容，不覆盖
                if (current.status !== 'streaming' && current.status !== 'done') return current
                // 续写结束若下发最终正文（含 [n] 角标），直接替换当前正文
                const finalAnswer = payload?.answer
                return finalAnswer && finalAnswer.trim()
                  ? { ...current, answer: finalAnswer, status: 'done' }
                  : { ...current, status: 'done' }
              })
            },
            onError: (error) => {
              flush()
              patchNode(nodeId, (current) => ({ ...current, status: 'error', error }))
            },
          },
          controller.signal,
        )
      } finally {
        if (controllers.get(nodeId) === controller) {
          flush()
          controllers.delete(nodeId)
          removeStreamingId(nodeId)
          patchNode(nodeId, (current) =>
            current.status === 'streaming'
              ? current.answer
                ? { ...current, status: 'done' }
                : { ...current, status: 'error', error: '生成被中断，请重试' }
              : current,
          )
        } else {
          // 旧流被新流替换：丢弃旧缓冲区
          dropPending()
        }
      }
    },

    createNoteAt: async (x, y) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('新建笔记')
      try {
        await createNoteNode(x, y)
      } catch (err) {
        console.warn('创建笔记失败', err)
        dropLastUndo(projectId)
        window.alert('创建笔记失败，请稍后重试')
      }
    },

    createNoteLinkedTo: async (x, y, answerNodeId) => {
      const projectId = get().currentProjectId
      if (!projectId) return null
      get().pushUndo('新增笔记')
      let note: NodeDTO | null
      try {
        note = await createNoteNode(x, y)
      } catch (err) {
        console.warn('创建笔记失败', err)
        dropLastUndo(projectId)
        window.alert('创建笔记失败，请稍后重试')
        return null
      }
      // 笔记已创建：连接失败只提示，不影响笔记本身
      if (note) await linkNote(answerNodeId, note.id)
      return note?.id ?? null
    },

    createNoteLink: async (answerNodeId, noteNodeId) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('新增笔记连接')
      const link = await linkNote(answerNodeId, noteNodeId)
      if (!link) dropLastUndo(projectId)
    },

    deleteNoteLink: async (linkId) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('删除笔记连接')
      const previous = get().links
      // 先乐观移除，失败再回滚
      set({ links: previous.filter((link) => link.id !== linkId) })
      try {
        await api.deleteNoteLink(projectId, linkId)
      } catch (err) {
        console.warn('删除笔记连接失败', err)
        dropLastUndo(projectId)
        set({ links: previous })
        get().showToast('删除笔记连接失败')
      }
    },

    syncNoteLinks: async (links) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      try {
        const saved = await api.syncNoteLinks(projectId, links)
        set({ links: saved })
        await refreshEdges(projectId)
      } catch (err) {
        console.warn('同步笔记连接失败', err)
        get().showToast('同步笔记连接失败')
      }
    },

    createEdge: async (sourceId, targetId) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('新增连接')
      try {
        const edge = await api.createEdge(projectId, { sourceId, targetId })
        set((state) => ({
          edges: state.edges.some((item) => item.id === edge.id)
            ? state.edges
            : [...state.edges, edge],
          // 后端只在 chat -> chat 且主父为空时补上；本地同步，保证主链边与通用边一致
          nodes: state.nodes.map((item) => {
            const node = item.data.node
            if (node.id !== targetId || node.parentId !== null) return item
            if (node.nodeType !== 'chat') return item
            const source = state.nodes.find((entry) => entry.id === sourceId)?.data.node
            if (source?.nodeType !== 'chat') return item
            return { ...item, data: { node: { ...node, parentId: sourceId } } }
          }),
        }))
        // 连接状态更新后：被串联在对话卡片之间的附件卡片自动勾选进入上下文
        const state = get()
        const nodeDtos = state.nodes.map((item) => item.data.node)
        const affectedNoteIds = [sourceId, targetId].filter(
          (id) => nodeDtos.find((node) => node.id === id)?.nodeType === 'note',
        )
        for (const noteId of affectedNoteIds) {
          const note = nodeDtos.find((node) => node.id === noteId)
          if (!note || note.noteInContext) continue
          if (!isNoteBetweenChats(nodeDtos, state.edges, noteId)) continue
          patchNode(noteId, (current) => ({ ...current, noteInContext: true }))
          try {
            const updated = await api.patchNode(noteId, { noteInContext: true })
            patchNode(noteId, (current) => ({ ...current, ...updated }))
          } catch (err) {
            console.warn('自动勾选附件卡片进入上下文失败', err)
            patchNode(noteId, (current) => ({ ...current, noteInContext: false }))
          }
        }
        get().showToast('连接已改变：下次提问会使用新的上下文顺序，可能造成上下文污染')
      } catch (err) {
        dropLastUndo(projectId)
        console.warn('创建连接失败', err)
        get().showToast(err instanceof ApiError ? err.message : '创建连接失败')
      }
    },

    deleteEdge: async (edgeId) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      const previousEdges = get().edges
      const previousLinks = get().links
      const targetEdge = previousEdges.find((edge) => edge.id === edgeId)
      if (!targetEdge) return
      get().pushUndo('删除连接')
      // 删除后主父节点可能改选下一条 chat 入边，本地同步 parentId，避免旧主链边残留
      const remainingEdges = previousEdges.filter((edge) => edge.id !== edgeId)
      const targetNode = get().nodes.find(
        (item) => item.id === targetEdge.targetId,
      )?.data.node
      const nextParent =
        targetNode?.nodeType === 'chat'
          ? (remainingEdges.find((edge) => {
              if (edge.targetId !== targetEdge.targetId) return false
              const source = get().nodes.find((item) => item.id === edge.sourceId)?.data.node
              return source?.nodeType === 'chat'
            })?.sourceId ?? null)
          : null
      const patchParent = (parentId: string | null) =>
        set((state) => ({
          nodes: state.nodes.map((item) => {
            const node = item.data.node
            if (node.id !== targetEdge.targetId || node.parentId === parentId) return item
            return { ...item, data: { node: { ...node, parentId } } }
          }),
        }))
      set((state) => ({
        edges: remainingEdges,
        links: state.links.filter(
          (link) =>
            !(
              link.answerNodeId === targetEdge.sourceId &&
              link.noteNodeId === targetEdge.targetId
            ),
        ),
      }))
      patchParent(nextParent)
      try {
        await api.deleteEdge(projectId, edgeId)
        get().showToast('连接已改变：下次提问会使用新的上下文顺序，可能造成上下文污染')
      } catch (err) {
        dropLastUndo(projectId)
        console.warn('删除连接失败', err)
        set({ edges: previousEdges, links: previousLinks })
        patchParent(targetEdge.sourceId)
        get().showToast('删除连接失败')
      }
    },

    syncEdges: async (edges) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      try {
        const saved = await api.syncEdges(projectId, edges)
        set({ edges: saved })
      } catch (err) {
        console.warn('同步连接失败', err)
        get().showToast('同步连接失败')
      }
    },

    createStartCard: async (x, y) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('新建对话卡片')
      try {
        const node = await api.createStartCard(projectId, { x, y })
        set((state) => ({
          nodes: [...state.nodes, toFlowNode(node)],
          selectedNodeId: node.id,
          selectedNodeIds: [node.id],
        }))
      } catch (err) {
        dropLastUndo(projectId)
        console.warn('创建起始卡片失败', err)
        get().showToast('创建对话卡片失败')
      }
    },

    createNoteFromPaste: async (x, y, input) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      get().pushUndo('新建附件卡片')
      try {
        await createNoteNode(x, y, {
          noteKind: input.noteKind,
          content: input.content,
          attachments: input.attachmentId ? [input.attachmentId] : [],
          title: input.title,
          noteMarkdown: input.markdown,
        })
      } catch (err) {
        dropLastUndo(projectId)
        console.warn('创建附件卡片失败', err)
        get().showToast('创建附件卡片失败')
      }
    },

    updateNoteTitle: async (nodeId, title) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      const previous = node.question
      get().pushUndo('编辑卡片')
      // 先乐观更新，保证输入框失焦后标题立即生效
      patchNode(nodeId, (current) => ({ ...current, question: title }))
      try {
        const updated = await api.patchNode(nodeId, { title })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('更新笔记标题失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, question: previous }))
      }
    },

    updateNoteContent: async (nodeId, content) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      const previous = node.answer
      get().pushUndo('编辑卡片')
      patchNode(nodeId, (current) => ({ ...current, answer: content }))
      try {
        const updated = await api.patchNode(nodeId, { content })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('更新笔记正文失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, answer: previous }))
      }
    },

    updateNoteAttachment: async (nodeId, attachment) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      const kind: NoteKind =
        attachment.kind === 'image' ||
        attachment.kind === 'video' ||
        attachment.kind === 'audio'
          ? attachment.kind
          : 'file'
      try {
        const updated = await api.patchNode(nodeId, {
          noteKind: kind,
          attachments: [attachment.id],
          // 空白卡片使用文件名作为默认标题
          title: node.question || attachment.name,
        })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('写入附件卡片失败', err)
        get().showToast('写入附件卡片失败')
      }
    },

    updateNoteTextCard: async (nodeId, input) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      try {
        const updated = await api.patchNode(nodeId, {
          noteKind: 'text',
          content: input.content,
          noteMarkdown: input.markdown,
          // 替换为文本卡片时清空原附件，避免残留旧文件
          attachments: [],
          ...(input.title ? { title: input.title } : {}),
        })
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('导入文本内容失败', err)
        get().showToast('导入文本内容失败')
      }
    },

    updateNoteSize: async (nodeId, width, height) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node || node.nodeType !== 'note') return
      // 只限制最小值，无上限；尺寸只影响当前笔记
      const previous = { width: node.width, height: node.height }
      // 未变化的方向保持原值，不做最小值夹取（默认 220 高度只有拖动纵向时才需要抬到 240）
      const size = {
        width:
          previous.width !== null && Math.round(width) === Math.round(previous.width)
            ? previous.width
            : Math.max(NOTE_MIN_WIDTH, Math.round(width)),
        height:
          previous.height !== null && Math.round(height) === Math.round(previous.height)
            ? previous.height
            : Math.max(NOTE_MIN_HEIGHT, Math.round(height)),
      }
      get().pushUndo('编辑卡片')
      // 只提交实际发生变化的方向，避免后端把未拖动的高度按最小值夹取
      const patch: { width?: number; height?: number } = {}
      if (previous.width !== null && previous.width !== size.width) patch.width = size.width
      if (previous.height !== null && previous.height !== size.height) patch.height = size.height
      patchNode(nodeId, (current) => ({ ...current, ...size }))
      try {
        const updated = await api.patchNode(nodeId, patch)
        patchNode(nodeId, (current) => ({ ...current, ...updated }))
      } catch (err) {
        console.warn('更新笔记尺寸失败', err)
        dropLastUndo(get().currentProjectId)
        patchNode(nodeId, (current) => ({ ...current, ...previous }))
      }
    },

    runAnswer: async (nodeId) => {
      // 清空旧回答、来源并进入流式态
      patchNode(nodeId, (node) => ({
        ...node,
        answer: '',
        reasoning: '',
        error: null,
        status: 'streaming',
        suggestions: [],
        sources: [],
      }))
      set((state) => ({
        isStreamingIds: [...state.isStreamingIds.filter((id) => id !== nodeId), nodeId],
      }))

      // 先登记新控制器再中断旧流，避免旧流的清理逻辑覆盖本次状态
      const previous = controllers.get(nodeId)
      const controller = new AbortController()
      controllers.set(nodeId, controller)
      previous?.abort()

      // 流式文本按 ~30fps 批量写回：避免每个 token 都重新解析整段 Markdown，
      // 把 React 渲染预算留给界面动画，保证动画稳定在 60fps。
      let pendingAnswer = ''
      let pendingReasoning = ''
      let flushTimer: number | null = null

      const flush = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer)
          flushTimer = null
        }
        if (pendingReasoning) {
          const chunk = pendingReasoning
          pendingReasoning = ''
          patchNode(nodeId, (node) => ({ ...node, reasoning: node.reasoning + chunk }))
        }
        if (pendingAnswer) {
          const chunk = pendingAnswer
          pendingAnswer = ''
          patchNode(nodeId, (node) => ({ ...node, answer: node.answer + chunk }))
        }
      }

      const scheduleFlush = () => {
        if (flushTimer !== null) return
        flushTimer = window.setTimeout(flush, 32)
      }

      const dropPending = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer)
          flushTimer = null
        }
        pendingAnswer = ''
        pendingReasoning = ''
      }

      try {
        await streamAnswer(
          nodeId,
          {
            onSources: (sources) => patchNode(nodeId, (node) => ({ ...node, sources })),
            onTitle: ({ title, projectId }) => {
              // 画布自动标题已生成：只更新列表中的名称，其它字段保持不变
              set((state) => ({
                projects: state.projects.map((project) =>
                  project.id === projectId ? { ...project, name: title } : project,
                ),
              }))
            },
            onReasoning: (reasoning) => {
              pendingReasoning += reasoning
              scheduleFlush()
            },
            onDelta: (delta) => {
              pendingAnswer += delta
              scheduleFlush()
            },
            onSuggestions: (suggestions) => {
              flush()
              patchNode(nodeId, (node) => ({ ...node, suggestions }))
            },
            onDone: (payload) => {
              flush()
              patchNode(nodeId, (node) => {
                // 用户已停止（paused/input）或节点已不存在时不再覆盖；节点被删除时 patchNode 本身也不会命中
                if (node.status !== 'streaming' && node.status !== 'done') return node
                // 智能搜索结束时用最终正文（含 [n] 角标）替换流式累积文本，无 answer 时保持原内容
                const finalAnswer = payload?.answer
                return finalAnswer && finalAnswer.trim()
                  ? { ...node, answer: finalAnswer, status: 'done' }
                  : { ...node, status: 'done' }
              })
              // 首轮回答完成且画布仍是默认名时，尝试让模型自动命名
              const state = get()
              const projectId = state.currentProjectId
              const node = state.nodes.find((item) => item.id === nodeId)?.data.node
              const project = state.projects.find((item) => item.id === projectId)
              if (
                projectId &&
                project?.name === '新画布' &&
                node?.parentId === null &&
                node.nodeType === 'chat'
              ) {
                void get().autoNameProject(projectId)
              }
            },
            onError: (error) => {
              flush()
              patchNode(nodeId, (node) => ({ ...node, status: 'error', error }))
            },
          },
          controller.signal,
        )
      } finally {
        // 新一轮请求已接管时不清理（避免覆盖新流的状态）
        if (controllers.get(nodeId) === controller) {
          flush()
          controllers.delete(nodeId)
          removeStreamingId(nodeId)
          patchNode(nodeId, (node) =>
            node.status === 'streaming'
              ? node.answer
                ? { ...node, status: 'done' }
                : { ...node, status: 'error', error: '回答被中断，请重试' }
              : node,
          )
        } else {
          // 旧流被新流替换：丢弃旧缓冲区，避免写进新回答
          dropPending()
        }
      }
    },

    savePosition: async (nodeId, x, y) => {
      set((state) => ({
        nodes: state.nodes.map((item) =>
          item.id === nodeId ? { ...item, position: { x, y } } : item,
        ),
      }))
      try {
        const updated = await api.patchNode(nodeId, { x, y })
        patchNode(nodeId, (node) => ({ ...node, ...updated }))
      } catch (err) {
        console.warn('保存节点坐标失败', err)
      }
    },

    regenerate: async (nodeId) => {
      await get().runAnswer(nodeId)
    },

    regenerateSuggestions: async (nodeId) => {
      get().pushUndo('换一批方向')
      try {
        const suggestions = await api.generateSuggestions(nodeId)
        // 换一个方向即开启新一轮，同时解除隐藏
        patchNode(nodeId, (node) => ({ ...node, suggestions, suggestionsConsumed: false }))
      } catch (err) {
        console.warn('重新生成候选方向失败', err)
        dropLastUndo(get().currentProjectId)
      }
    },

    deleteNode: async (nodeId) => {
      const node = get().nodes.find((item) => item.id === nodeId)?.data.node
      if (!node) return
      if (!window.confirm('确定删除这张卡片及相关连接吗？此操作不可恢复。')) return

      const removing = collectSubtree(get().nodes, [nodeId])
      get().pushUndo('删除卡片')
      for (const id of removing) {
        controllers.get(id)?.abort()
        controllers.delete(id)
      }

      let deletedIds: string[]
      try {
        const result = await api.deleteNode(nodeId)
        deletedIds = result.deletedIds ?? [...removing]
      } catch (err) {
        console.warn('删除节点失败', err)
        dropLastUndo(get().currentProjectId)
        return
      }

      const deleted = new Set(deletedIds)
      set((state) => ({
        nodes: state.nodes.filter((item) => !deleted.has(item.id)),
        links: dropLinksForNodes(state.links, deleted),
        edges: state.edges.filter(
          (edge) => !deleted.has(edge.sourceId) && !deleted.has(edge.targetId),
        ),
        selectedNodeId:
          state.selectedNodeId && deleted.has(state.selectedNodeId) ? null : state.selectedNodeId,
        selectedNodeIds: state.selectedNodeIds.filter((id) => !deleted.has(id)),
        isStreamingIds: state.isStreamingIds.filter((id) => !deleted.has(id)),
      }))
    },

    setViewport: async (viewport) => {
      const projectId = get().currentProjectId
      if (!projectId) return
      set((state) => ({
        projects: state.projects.map((project) =>
          project.id === projectId ? { ...project, viewport } : project,
        ),
      }))
      try {
        await api.patchProject(projectId, { viewport })
      } catch (err) {
        console.warn('保存视口失败', err)
      }
    },

    loadPreferences: async () => {
      try {
        const settings = await api.getSettings()
        const preferences = pickPreferences(settings)
        set({ ...syncPreferences(preferences), arkModel: settings.arkModel })
        applyTheme(preferences)
        // 使用火山方舟时提前拉取模型列表，失败由 loadArkModels 内部静默兜底
        if (preferences.provider === 'ark') void get().loadArkModels()
      } catch (err) {
        console.warn('读取个人设置失败', err)
      }
    },

    loadArkModels: async () => {
      const { arkModels, arkModelsLoading } = get()
      // 已有数据或正在请求时直接返回，避免设置页反复打开触发重复请求
      if (arkModelsLoading || arkModels.length > 0) return
      set({ arkModelsLoading: true })
      try {
        const models = await api.listArkModels()
        set({ arkModels: models.length > 0 ? models : MOCK_ARK_MODELS })
      } catch (err) {
        // 未配置 Key / 上游失败时回落到内置列表，不阻塞手动输入
        console.warn('读取火山方舟模型列表失败，使用内置列表', err)
        set({ arkModels: MOCK_ARK_MODELS })
      } finally {
        set({ arkModelsLoading: false })
      }
    },

    updatePreferences: async (patch) => {
      const previous = get().preferences
      // 字号变大时自动放大卡片：按 14px→400×560 的比例计算最小值，只放大不缩小
      let effectivePatch = patch
      if (patch.cardFontSize !== undefined && Number.isFinite(patch.cardFontSize)) {
        const minWidth = Math.round((DEFAULT_CARD_SIZE.width * patch.cardFontSize) / BASE_CARD_FONT_SIZE)
        const minHeight = Math.round(
          (DEFAULT_CARD_SIZE.height * patch.cardFontSize) / BASE_CARD_FONT_SIZE,
        )
        const width = Math.max(previous.cardWidth, minWidth)
        const height = Math.max(previous.cardHeight, minHeight)
        // 同一次 PUT 一并提交尺寸，保证刷新后卡片不会缩回
        if (width !== previous.cardWidth || height !== previous.cardHeight) {
          effectivePatch = { ...patch, cardWidth: width, cardHeight: height }
        }
      }
      const optimistic = mergePreferences(previous, effectivePatch)
      // 先乐观写入并立即应用，主题/连线颜色无需等待请求返回
      set(syncPreferences(optimistic))
      applyTheme(optimistic)
      try {
        const settings = await api.updateSettings(effectivePatch)
        const preferences = pickPreferences(settings)
        set({ ...syncPreferences(preferences), arkModel: settings.arkModel })
        applyTheme(preferences)
        return settings
      } catch (err) {
        console.warn('保存个人设置失败', err)
        // 回滚乐观更新后抛出，交由调用方提示失败
        set(syncPreferences(previous))
        applyTheme(previous)
        throw err
      }
    },

    setCardSize: (width, height) => {
      // 仅本地预览，松手后再保存；只限制最小值，并同步偏好保证单一来源
      const size = {
        width: Math.max(MIN_CARD_WIDTH, Math.round(width)),
        height: Math.max(MIN_CARD_HEIGHT, Math.round(height)),
      }
      set((state) => ({
        cardSize: size,
        preferences: { ...state.preferences, cardWidth: size.width, cardHeight: size.height },
      }))
    },

    saveCardSize: async () => {
      const { width, height } = get().cardSize
      try {
        await get().updatePreferences({ cardWidth: width, cardHeight: height })
      } catch (err) {
        // 拖拽缩放保存失败只告警，避免未处理的 rejection
        console.warn('保存卡片尺寸失败', err)
      }
    },
  }
})
