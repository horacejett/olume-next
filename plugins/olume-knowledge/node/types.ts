// Read contract adapted from OLume ac41af3ca, packages/shared/src/types/knowledge.ts.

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
  /** 仅工作进程使用的 WeKnora 原件上传密钥，不能回传到界面。 */
  uploadKey?: string
  /** 旧适配器兼容字段。插件始终传空串，通过 resolveCredential 注入。 */
  encryptedCredential: string
  enabled: boolean
  createdAt: string
  updatedAt: string
  lastTestResult?: KnowledgeTestResult
}

export interface KnowledgeTestResult {
  success: boolean
  message: string
  timestamp: string
}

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

export interface KnowledgeGraphNode {
  id: string
  label: string
  entityType: string
  /** 摘要（GBrain Compiled Truth 首段等），悬停/侧栏展示 */
  summary?: string
  attrs?: Record<string, unknown>
}

export interface KnowledgeTreeAdapter {
  listBases(source: KnowledgeSource): Promise<KnowledgeNode[]>
  listChildren(source: KnowledgeSource, parentId?: string): Promise<KnowledgeNode[]>
  getDocDetail(source: KnowledgeSource, docId: string): Promise<KnowledgeDocDetail>
  listChunks(source: KnowledgeSource, docId: string, cursor?: string): Promise<KnowledgeChunkPage>
  testConnection(source: KnowledgeSource): Promise<KnowledgeTestResult>
}

export interface KnowledgeTreePage {
  items: KnowledgeNode[]
  nextCursor?: string
  incomplete?: boolean
}

/** 图谱能力：GBrain 完整实现；Bisheng 不实现 */
export interface KnowledgeSearchAdapter {
  search(source: KnowledgeSource, query: string, limit?: number): Promise<KnowledgeSearchResult[]>
}

export interface KnowledgeGraphEdge {
  id: string
  source: string
  target: string
  type: string
}

export interface KnowledgeSubGraph {
  nodes: KnowledgeGraphNode[]
  edges: KnowledgeGraphEdge[]
  truncated?: boolean
}

export interface KnowledgeDocumentWriteInput {
  targetId: string
  title: string
  filename: string
  bytes: Uint8Array<ArrayBuffer>
  content?: string
  url?: string
}

export interface KnowledgeDocumentCreateResult {
  sourceId: string
  targetId: string
  documentId?: string
  title: string
  status: 'processing' | 'completed'
}

/** 既有文档的修改始终绑定来源、文档标识和读取时的版本。 */
export type DocumentAction = 'edit' | 'replace' | 'rename' | 'delete' | 'move' | 'moveFolder'
  | 'reparse' | 'enable' | 'disable' | 'append' | 'archive' | 'unarchive' | 'stop' | 'editChunk'
  | 'deleteChunk' | 'metadata' | 'crosslink' | 'parser' | 'addToLibrary' | 'restore'

interface PageFields {
  metaFields?: string
  parser?: string
  tags?: string[]
  summary?: string
  category?: string
  pageType?: string
  sources?: string[]
}

export interface DocumentState extends PageFields {
  title: string
  version: string
  actions: DocumentAction[]
  children?: { id: string; title: string }[]
  versions?: { id: string; title: string }[]
  content?: string
  path?: string
  reason?: string
  warning?: string
  externalUrl?: string
}

export interface DocumentMutation extends PageFields {
  nodeId: string
  action: DocumentAction
  expectedVersion: string
  chunkId?: string
  title?: string
  content?: string
  filename?: string
  bytes?: Uint8Array<ArrayBuffer>
  targetId?: string
}

export interface MutationResult {
  status: 'completed' | 'processing'
  documentId?: string
  warning?: string
}

// 库管理与单篇维护共用来源授权、暂存和宿主确认。列表只描述当前对象可以执行的操作。
export interface LibraryOption {
  id: string
  title: string
}
export interface LibraryField {
  key: string
  label: string
  kind?: 'text' | 'textarea' | 'json' | 'select' | 'multi' | 'documents' | 'number' | 'files'
  options?: LibraryOption[]
  value?: string
  required?: boolean
  hint?: string
  refresh?: boolean
}
export interface LibraryAction {
  id: string
  label: string
  effect: string
  fields?: LibraryField[]
  group?: string
  requiresSourceFiles?: boolean
  readOnly?: boolean
}
export interface LibraryState {
  title: string
  actions: LibraryAction[]
  reason?: string
}
export interface LibraryInput {
  baseId?: string
  action: string
  values: Record<string, string | string[]>
}
export interface LibraryPlan {
  exportText?: string
  exportBase64?: string
  exportName?: string
  version: string
  summary: string
  details?: string[]
  count?: number
  commit: () => Promise<LibraryResult>
}
export interface LibraryPreview extends Pick<LibraryPlan, 'summary' | 'count' | 'details' | 'exportText' | 'exportBase64' | 'exportName'> {
  title: string
  label: string
  effect: string
  readOnly: boolean
  uploadId?: string
}
export interface LibraryResult {
  status: 'completed' | 'processing' | 'partial'
  message: string
  details?: string[]
}
export interface LibraryManager {
  libraryActions(source: KnowledgeSource, baseId?: string, selection?: LibraryInput): Promise<LibraryState>
  planLibrary(source: KnowledgeSource, input: LibraryInput): Promise<LibraryPlan>
}
