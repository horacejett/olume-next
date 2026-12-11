// Read contract adapted from OLume ac41af3ca, packages/shared/src/types/knowledge.ts.

export type KnowledgeSourceType = 'bisheng' | 'gbrain'

/** 认证方式：jwt = 账号密码换 token（Bisheng v1）；bearer = 静态令牌（GBrain MCP HTTP） */
export type KnowledgeAuthMode = 'jwt' | 'bearer'

/**
 * 知识源连接配置（持久化于 ~/.olume/knowledge-sources.json）
 * 凭据（密码 / token）经 safeStorage 加密后以 base64 存于 encryptedCredential，
 * 任何日志、IPC 回传、备份导出都不得携带明文。
 */
export interface KnowledgeSource {
  id: string
  name: string
  type: KnowledgeSourceType
  /** 远端服务地址，如 http://bisheng.internal:3001 或 https://gbrain.host:3131 */
  baseUrl: string
  authMode: KnowledgeAuthMode
  /** Bisheng 服务账号用户名（authMode=jwt 时使用） */
  username?: string
  /** safeStorage 加密后的凭据（base64）；加密不可用时为空串并降级 */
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

/** 新增能力：第一阶段只允许创建新文档，适配器不得覆盖已有内容。 */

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
}

export interface KnowledgeDocumentCreateResult {
  sourceId: string
  targetId: string
  documentId?: string
  title: string
  status: 'processing' | 'completed'
}
