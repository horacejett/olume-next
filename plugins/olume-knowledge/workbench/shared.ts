// 旧版工作台共享契约，新增平台复用同一套目录、详情和任务引用模型。

// ===== 知识源连接配置 =====

/** 知识源类型（适配器注册表的 key） */
export type KnowledgeSourceType = keyof typeof import('../connection-state.js').SOURCE_NAMES

/** 本地 Wiki 只使用已确认目录，不需要远程凭据。 */
export type KnowledgeAuthMode = 'jwt' | 'bearer' | 'local'

/**
 * 知识源公开配置。工作进程按来源和代次使用宿主交接的私密凭据。
 * 明文不进入页面回包、普通配置、日志或备份导出。
 */
export interface KnowledgeSource {
  id: string
  name: string
  type: KnowledgeSourceType
  /** 远端服务地址，如 http://bisheng.internal:3001 或 https://gbrain.host:3131 */
  baseUrl: string
  authMode: KnowledgeAuthMode
  /** bisheng 用户名或 ima 客户端 ID */
  username?: string
  /** 页面只持有非敏感配置和版本，凭据不回填。 */
  local?: boolean
  hasUploadKey?: boolean
  generation?: string
  pendingCredential?: boolean
  startDisabled?: boolean
  state?: string
  epoch?: string
  enabled: boolean
  createdAt: string
  updatedAt: string
  lastTestResult?: KnowledgeTestResult
}

/** 新建或更新时的表单载荷，凭据只通过宿主私密通道交给工作进程 */
export interface KnowledgeSourceInput {
  name: string
  type: KnowledgeSourceType
  baseUrl: string
  authMode: KnowledgeAuthMode
  username?: string
  /** 明文密码 / token；空串表示「不修改已有凭据」（仅更新时合法） */
  local?: boolean
  credential: string
  uploadKey?: string
  enabled: boolean
}

export interface KnowledgeTestResult {
  success: boolean
  message: string
  timestamp: string
}

/** 持久化文件结构（~/.olume/knowledge-sources.json） */
export interface KnowledgeSourcesFile {
  version: 1
  sources: KnowledgeSource[]
}

// ===== 树形模型（RAG 路线主用，Wiki 路线可作辅助导航） =====

export type KnowledgeNodeKind = 'base' | 'folder' | 'doc' | 'chunk'

/** 目录树节点（懒加载：hasChildren=true 的节点点击展开时再拉子级） */
export interface KnowledgeNode {
  noteTarget?: boolean
  wikiTarget?: boolean
  id: string
  sourceId: string
  kind: KnowledgeNodeKind
  title: string
  parentId?: string
  hasChildren: boolean
  /** 摘要徽标信息，如 { fileCount: 12, status: 'parsed' }，由适配器自由填充 */
  meta?: Record<string, unknown>
  updatedAt?: string
}

/** 文档属性项（右侧属性面板的渲染单元，group 用于分组小标题） */
export interface KnowledgeAttr {
  key: string
  label: string
  value: string
  group?: string
}

/** 文档详情（属性面板 + 预览入口） */
export interface KnowledgeDocDetail {
  id: string
  sourceId: string
  title: string
  /** 展示用路径，如 /采购制度/供应商管理.docx 或 people/alice */
  path?: string
  attrs: KnowledgeAttr[]
  tags: string[]
  /** 解析状态：parsed / parsing / failed / 未知则省略 */
  status?: string
  /** 原文预览地址（Bisheng file_share preview_url；GBrain 无） */
  previewUrl?: string
  updatedAt?: string
}

/** 文档分块 */
export interface KnowledgeChunk {
  excerpt?: boolean
  id: string
  docId: string
  index: number
  text: string
}

export interface KnowledgeChunkPage {
  items: KnowledgeChunk[]
  nextCursor?: string
}

// ===== Agent 检索 / 引用模型 =====

/**
 * 用户挂载到某一轮 Agent 消息的知识引用。
 *
 * 这里只传稳定标识和展示标签；正文由主进程在发送时重新读取，
 * Renderer 不接触知识源凭据，也不负责拼接可信上下文。
 */
export interface KnowledgeReference {
  generation?: string
  sourceId: string
  sourceName: string
  nodeId: string
  title: string
}

/** 跨知识源搜索命中；nodeId 始终指向可读取的文档节点。 */
export interface KnowledgeSearchResult extends KnowledgeReference {
  kind: 'doc'
  path?: string
  excerpt?: string
  score?: number
  updatedAt?: string
}

export interface KnowledgeSearchError {
  sourceId: string
  sourceName: string
  message: string
}

/** 搜索允许部分知识源失败，成功结果与逐源错误同时返回。 */
export interface KnowledgeSearchResponse {
  items: KnowledgeSearchResult[]
  errors: KnowledgeSearchError[]
}

/** 主进程读取后的知识正文；供 Agent MCP 与显式引用上下文共用。 */
export interface KnowledgeResolvedReference extends KnowledgeReference {
  path?: string
  content: string
  truncated: boolean
}

// ===== 图谱模型（LLM Wiki 路线主用） =====

/** 图谱节点：entityType 为 GBrain 实体类型（person/company/concept/...），用于着色 */
export interface KnowledgeGraphNode {
  id: string
  label: string
  entityType: string
  /** 摘要（GBrain Compiled Truth 首段等），悬停/侧栏展示 */
  summary?: string
  attrs?: Record<string, unknown>
}

export interface KnowledgeGraphEdge {
  id: string
  source: string
  target: string
  /** 关系类型，如 works_at / invested_in / mentions */
  type: string
}

export interface KnowledgeSubGraph {
  nodes: KnowledgeGraphNode[]
  edges: KnowledgeGraphEdge[]
  /** 服务端因限量截断时为 true，UI 提示「仅展示部分」 */
  truncated?: boolean
}

// ===== 文档写入（第一阶段：用户确认后只新增，不覆盖） =====

export type KnowledgeDocumentWriteStatus = 'processing' | 'completed'

/** Renderer → Main 的新增文档请求；本地路径必须经过主进程授权校验。 */
export interface KnowledgeDocumentCreateInput {
  sourceId: string
  /** 选定的知识库或其目录节点。 */
  targetId: string
  title: string
  filePath: string
  fileAccess?: File
  mode: 'file' | 'text' | 'url'
  value?: string
  targetName: string
  generation?: string
}

/** 主进程传给具体适配器的已校验载荷。 */
export interface KnowledgeDocumentWriteInput {
  targetId: string
  title: string
  filePath: string
  /** GBrain 写入 Markdown 页面时使用；Bisheng 直接上传原文件。 */
  content?: string
}

export interface KnowledgeDocumentCreateResult {
  sourceId: string
  targetId: string
  documentId?: string
  title: string
  status: KnowledgeDocumentWriteStatus
  message: string
}
