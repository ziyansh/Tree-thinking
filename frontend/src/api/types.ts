/** 画布视口，结构与 React Flow 的 Viewport 一致 */
export interface Viewport {
  x: number
  y: number
  zoom: number
}

/** 节点状态：待输入 / 排队 / 流式中 / 已完成 / 已暂停（有输出时停止生成）/ 失败 */
export type NodeStatus = 'input' | 'pending' | 'streaming' | 'done' | 'paused' | 'error'

/** 节点来源：根节点 / 用户新增 / 点选建议 */
export type NodeOrigin = 'root' | 'user' | 'suggestion'

/** 候选方向（Task 6 的 ghost 箭头使用，本任务仅透传） */
export interface SuggestionDTO {
  id: string
  text: string
}

/** 联网搜索来源 */
export interface SourceDTO {
  title: string
  url: string
  snippet: string
  summary: string
  siteName: string | null
  date: string | null
}

/** 附件类型：图片 / 纯文本 / PDF / 视频 / 音频 / 其它 */
export type AttachmentKind = 'image' | 'text' | 'pdf' | 'video' | 'audio' | 'other'

/** 附件卡片子类型：空白 / 文本 / 图片 / 视频 / 音频 / 文件 */
export type NoteKind = 'blank' | 'text' | 'image' | 'video' | 'audio' | 'file'

/** 附件元信息，url 可直接用于 img src 或新窗口打开 */
export interface AttachmentDTO {
  id: string
  name: string
  mime: string
  size: number
  kind: AttachmentKind
  ext: string
  url: string
  /** PDF 页数：仅 PDF 附件返回，未解析时为 null */
  pageCount?: number | null
  /** 解析该附件的服务商：ark / deepseek，未知时为 null */
  provider?: 'ark' | 'deepseek' | null
  /** 后端解析后的文件 id（部分实现返回，可选） */
  fileId?: string
  /** 纯文本类附件是否已解析完成（部分实现返回，可选） */
  parsed?: boolean
  /** 桌面端链接附件的原始绝对路径；服务器模式为空 */
  localPath?: string | null
}

/** 对话卡片对应的后端节点 */
export interface NodeDTO {
  id: string
  projectId: string
  parentId: string | null
  question: string
  /** 用户原始提问；标题改名后仍保留，用于重新提交与复制 */
  prompt: string
  answer: string
  reasoning: string
  origin: NodeOrigin
  suggestionId: string | null
  status: NodeStatus
  error: string | null
  suggestions: SuggestionDTO[]
  /** 候选方向是否已被消费（选中一条后隐藏整组，换一个方向后重置） */
  suggestionsConsumed: boolean
  /** 标题是否被用户手动编辑过：为 true 时重新提交提问不再自动更新标题 */
  titleCustom: boolean
  /** 是否固定：固定卡片不能被直接拖动（元卡片默认固定） */
  pinned: boolean
  /** 是否折叠：折叠后卡片只显示标题，自动整理按折叠高度计算 */
  collapsed: boolean
  /** 自动整理时是否把该分支排到父卡片所在分支的上方 */
  branchAbove: boolean
  /** 文字附件卡片是否按 Markdown 渲染（支持 LaTeX 公式） */
  noteMarkdown: boolean
  /** 附件卡片内容是否进入模型上下文（仅与对话卡片串联时生效） */
  noteInContext: boolean
  /** 节点类型：chat 问答卡片 / note 笔记卡片 */
  nodeType: 'chat' | 'note'
  /** 笔记子类型；chat 节点为 text（忽略） */
  noteKind: NoteKind
  /** 笔记卡片的独立宽度；问答卡片为空，使用全局卡片宽度 */
  width: number | null
  /** 笔记卡片的独立高度；问答卡片为空，使用全局卡片高度 */
  height: number | null
  /** 联网搜索来源，未联网或没有结果时为空数组 */
  sources: SourceDTO[]
  /** 节点创建时上传的附件元信息 */
  attachments: AttachmentDTO[]
  /** 本次回答是否使用过联网工具：智能搜索产生的结果不支持续写 */
  webToolUsed: boolean
  x: number
  y: number
  createdAt?: string
  updatedAt?: string
}

/** 画布（项目）元信息 */
export interface ProjectDTO {
  id: string
  name: string
  viewport: Viewport | null
  rootQuestion?: string
  nodeCount?: number
  createdAt?: string
  updatedAt?: string
}

/** 笔记卡片连接：从回答卡片（answerNodeId）指向笔记卡片（noteNodeId） */
export interface NoteLinkDTO {
  id: string
  projectId: string
  answerNodeId: string
  noteNodeId: string
}

/** 通用卡片连接：source -> target，允许任意 chat / note 组合 */
export interface EdgeDTO {
  id: string
  projectId: string
  sourceId: string
  targetId: string
}

/** 画布图数据：项目 + 全部节点（连接以 edges 为权威） */
export interface GraphDTO {
  project: ProjectDTO
  nodes: NodeDTO[]
  /** 通用连接 */
  edges: EdgeDTO[]
  /** 旧版笔记连接兼容视图 */
  links: NoteLinkDTO[]
}

/** 搜索结果：nodeId 为空表示命中的是画布名称 */
export interface SearchHit {
  projectId: string
  projectName: string
  nodeId: string | null
  /** project 表示画布名称命中 */
  nodeType: 'chat' | 'note' | 'project'
  /** project 画布名 / title 卡片标题 / answer 回答或笔记正文 */
  field: 'project' | 'title' | 'answer'
  /** 命中位置附近的单行片段，超长时以省略号收尾 */
  snippet: string
  updatedAt: string
}

export interface SearchResponse {
  query: string
  items: SearchHit[]
  /** 结果超过上限被截断 */
  truncated: boolean
}

/** 创建子节点的入参 */
export interface NodeCreateInput {
  parentId: string
  question: string
  origin: NodeOrigin
  suggestionId?: string
  /** 附件 id 列表，后端会解析成附件元信息写入节点 */
  attachments?: string[]
}

/** 主题模式：跟随系统 / 浅色 / 深色 */
export type ThemeMode = 'system' | 'light' | 'dark'

/** 连接方式：直接分支 / 共用母线 */
export type ConnectionStyle = 'direct' | 'bus'

/** 时间制式：24 小时制 / 12 小时制 */
export type TimeFormat = '24h' | '12h'

/** 指针设备：鼠标（标准滚轮）/ 触摸板（实验性双指手势） */
export type PointerMode = 'mouse' | 'trackpad'

/** 画布背景样式：无 / 点状 */
export type CanvasStyle = 'none' | 'dots'

/** 笔记卡片连线样式：曲线 / 直角线 */
export type NoteLinkStyle = 'curved' | 'orthogonal'

/** 从回答卡片连接点拖出连线后的释放动作 */
export type NoteLinkReleaseAction = 'none' | 'shift-note' | 'note'

/** 模型服务商：DeepSeek / 火山方舟 / OpenAI 兼容 */
export type ModelProvider = 'deepseek' | 'ark' | 'openai'

/** OpenAI 推理强度：default 表示不发送该参数 */
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high'

/** 联网搜索方式：smart 由模型判断是否检索 / forced 每次先检索再回答 */
export type WebSearchMode = 'smart' | 'forced'

/** 应用设置视图：Key 只返回脱敏值 */
export interface SettingsDTO {
  /** 当前服务商（默认 deepseek） */
  provider: ModelProvider
  hasKey: boolean
  apiKeyMasked: string
  baseUrl: string
  model: string
  thinkingEnabled: boolean
  /** OpenAI 独立配置：是否已配置 Key 与脱敏值 */
  openaiHasKey: boolean
  openaiApiKeyMasked: string
  openaiBaseUrl: string
  openaiModel: string
  openaiOrganization: string
  openaiProject: string
  /** 是否发送 temperature（推理模型不支持，默认关闭） */
  openaiTemperatureEnabled: boolean
  openaiTemperature: number
  /** 最大输出 tokens，0 表示不发送 */
  openaiMaxTokens: number
  openaiReasoningEffort: ReasoningEffort
  openaiTimeoutSeconds: number
  /** 火山方舟配置：是否已配置 Key 与脱敏值 */
  arkHasKey: boolean
  arkApiKeyMasked: string
  arkBaseUrl: string
  arkModel: string
  suggestionCount: number
  /** 全局卡片宽度（默认 400，仅限制最小值） */
  cardWidth: number
  /** 全局卡片高度（默认 560，仅限制最小值） */
  cardHeight: number
  /** 卡片间距（默认 80px）：新建卡片与自动整理共用，范围 16–1200 */
  cardGap: number
  /** 分支连线方式（默认 direct） */
  connectionStyle: ConnectionStyle
  /** 双击最大间隔（默认 300ms，范围 100–1000） */
  doubleClickMs: number
  /** 按下后开始检测拖动的延迟（默认 0ms，范围 0–500） */
  dragDriftDelayMs: number
  /** 判定为拖动的最小位移（默认 10px，范围 0–50） */
  dragDriftDistance: number
  /** 指针设备（默认 mouse；trackpad 为实验性双指手势） */
  pointerMode: PointerMode
  /** 卡片正文字号（默认 14，范围 12–24） */
  cardFontSize: number
  /** 自动保存间隔分钟数（默认 5，0 表示关闭） */
  autosaveMinutes: number
  /** 撤销步数（默认 10，最小 1） */
  undoSteps: number
  /** 主题色相（默认 173，范围 0–360） */
  themeHue: number
  /** 回答卡片连线粗细（默认 1.5，范围 0.5–12） */
  edgeWidth: number
  /** 回答卡片连线颜色（默认 #454549） */
  edgeColor: string
  /** 笔记卡片连线样式（默认 orthogonal） */
  noteLinkStyle: NoteLinkStyle
  /** 笔记卡片连线粗细（默认 1.5，范围 0.5–12） */
  noteLinkWidth: number
  /** 笔记卡片连线颜色（默认 #454549） */
  noteLinkColor: string
  /** 从回答卡片连接点拖出连线的释放动作（默认 none） */
  noteLinkReleaseAction: NoteLinkReleaseAction
  /** 主题模式（默认跟随系统） */
  themeMode: ThemeMode
  /** 时间制式（默认 24 小时制） */
  timeFormat: TimeFormat
  /** 是否开启联网搜索（默认关闭，DeepSeek 与火山方舟可用） */
  webSearchEnabled: boolean
  /** 联网搜索方式（默认智能搜索） */
  webSearchMode: WebSearchMode
  /** 参考资料抽屉高度占卡片高度的比例（默认 0.25，范围 0.15–0.7） */
  sourcesPanelRatio: number
  /** 画布拖动惯性开关（默认关闭） */
  panInertiaEnabled: boolean
  /** 画布拖动惯性系数（默认 0.5，范围 0.1–1.0） */
  panInertiaCoefficient: number
  /** 画布背景样式（默认 none） */
  canvasStyle: CanvasStyle
  /** 强制搜索上限：注入模型的资料条数，1–50（仅强制搜索生效） */
  searchLimit: number
  /** 粘贴/选择文件时是否立即调用外部 Files API 解析附件（默认关闭） */
  autoParseAttachments: boolean
  /** 后端配置的附件上传上限（MB，只读） */
  maxUploadMb: number
}

/** 火山方舟模型能力信息：GET /api/ark/models 返回的单条模型 */
export interface ArkModelInfo {
  /** 模型 id（推理时填写到模型名） */
  id: string
  /** 模型展示名，后端未返回时省略 */
  name?: string
  /** 输入模态：text / image / video / audio */
  inputModalities: string[]
  /** 输出模态：text / image / video / audio 等 */
  outputModalities: string[]
  /** 官方能力表：工具、缓存、结构化输出等，前端仅透传 */
  features?: Record<string, unknown>
}

/** 火山方舟模型列表响应 */
export interface ArkModelsResponse {
  models: ArkModelInfo[]
}

/** 服务端模式下的登录用户 */
export interface AuthUser {
  id: string
  username: string
}

/** 当前会话：local 为免登录的单机模式，server 需要登录 */
export interface AuthSession {
  mode: 'local' | 'server'
  user: AuthUser | null
}

/** 导出文件：与 GET /api/projects/{id}/export 输出、POST /api/projects/import 入参一致 */
export interface ExportFile {
  app: string
  version: number
  exportedAt?: string
  project: {
    name: string
    viewport: Viewport | null
  }
  nodes: NodeDTO[]
  /** 回答卡片与笔记卡片的连接（id 为导出时节点 id，导入由后端重映射） */
  links?: { answerNodeId: string; noteNodeId: string }[]
  /** v2 通用连接 */
  edges?: { sourceId: string; targetId: string }[]
}

/** 导入结果：新建的画布与根节点 id */
export interface ImportResult {
  project: ProjectDTO
  nodeId: string
}

/** 更新设置入参：只提交要改的字段；apiKey 留空表示保持原 Key */
export interface SettingsPatch {
  provider?: ModelProvider
  apiKey?: string
  baseUrl?: string
  model?: string
  thinkingEnabled?: boolean
  openaiApiKey?: string
  openaiBaseUrl?: string
  openaiModel?: string
  openaiOrganization?: string
  openaiProject?: string
  openaiTemperatureEnabled?: boolean
  openaiTemperature?: number
  openaiMaxTokens?: number
  openaiReasoningEffort?: ReasoningEffort
  openaiTimeoutSeconds?: number
  /** 火山方舟 API Key；留空表示保持原 Key */
  arkApiKey?: string
  arkBaseUrl?: string
  arkModel?: string
  suggestionCount?: number
  cardWidth?: number
  cardHeight?: number
  cardGap?: number
  connectionStyle?: ConnectionStyle
  doubleClickMs?: number
  dragDriftDelayMs?: number
  dragDriftDistance?: number
  /** 指针设备：mouse（标准滚轮）/ trackpad（实验性双指手势） */
  pointerMode?: PointerMode
  cardFontSize?: number
  autosaveMinutes?: number
  undoSteps?: number
  themeHue?: number
  edgeWidth?: number
  edgeColor?: string
  /** 笔记卡片连线样式 */
  noteLinkStyle?: NoteLinkStyle
  /** 笔记卡片连线粗细（范围 0.5–12） */
  noteLinkWidth?: number
  /** 笔记卡片连线颜色 */
  noteLinkColor?: string
  /** 从回答卡片连接点拖出连线的释放动作 */
  noteLinkReleaseAction?: NoteLinkReleaseAction
  themeMode?: ThemeMode
  timeFormat?: TimeFormat
  /** 是否开启联网搜索 */
  webSearchEnabled?: boolean
  /** 联网搜索方式 */
  webSearchMode?: WebSearchMode
  /** 参考资料抽屉高度占卡片高度的比例（0.15–0.7） */
  sourcesPanelRatio?: number
  /** 画布拖动惯性开关 */
  panInertiaEnabled?: boolean
  /** 画布拖动惯性系数（0.1–1.0） */
  panInertiaCoefficient?: number
  /** 画布背景样式 */
  canvasStyle?: CanvasStyle
  /** 强制搜索上限（注入模型的资料条数，1–50） */
  searchLimit?: number
  /** 粘贴/选择文件时是否立即调用外部 Files API 解析附件 */
  autoParseAttachments?: boolean
}
