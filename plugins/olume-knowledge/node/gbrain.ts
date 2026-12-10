// Streamable HTTP MCP read adapter adapted from OLume ac41af3ca, gbrain-mcp.ts.

import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type {
  KnowledgeAttr,
  KnowledgeChunk,
  KnowledgeChunkPage,
  KnowledgeDocDetail,
  KnowledgeGraphNode,
  KnowledgeGraphEdge,
  KnowledgeSubGraph,
  KnowledgeDocumentCreateResult,
  KnowledgeDocumentWriteInput,
  KnowledgeNode,
  KnowledgeSearchAdapter,
  KnowledgeSearchResult,
  KnowledgeSource,
  KnowledgeTestResult,
  KnowledgeTreeAdapter,
  KnowledgeTreePage,
} from './types.js'

// ===== GBrain 侧返回数据的结构（按核实结论第 5 条） =====

interface GBrainListPageRow {
  slug: string
  type?: string
  title?: string
  updated_at?: string
}

interface GBrainPage {
  slug: string
  type?: string
  title?: string
  compiled_truth?: string
  timeline?: string
  frontmatter?: Record<string, unknown>
  created_at?: string
  updated_at?: string
  tags?: string[]
}

interface GBrainLinkRow {
  from_slug: string
  to_slug: string
  link_type?: string
  context?: string
}

interface GBrainTraverseNode {
  slug: string
  title?: string
  type?: string
  depth?: number
  links?: { to_slug: string; link_type: string }[]
}

interface GBrainSearchRow {
  slug: string
  title?: string
  type?: string
  chunk_text?: string
  score?: number
}

/** MCP callTool 返回的封装形状（dispatch.ts 保证 text 恒为 JSON 字符串） */
interface McpCallToolResult {
  content?: { type?: string; text?: string }[]
  isError?: boolean
}

class GBrainToolError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'GBrainToolError'
  }
}

/**
 * 客户端抽象：只依赖 callTool/close 两个方法。
 * 默认实现是 @modelcontextprotocol/sdk 的 Client；单测注入 fake 实现（禁真实外呼）。
 */
export interface GBrainMcpClientLike {
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<McpCallToolResult>
  close(): Promise<void>
}

/** 客户端工厂：给定 MCP 端点与认证头，完成 initialize 握手后返回已连接客户端 */
export type GBrainClientFactory = (
  endpoint: string,
  headers: Record<string, string>,
) => Promise<GBrainMcpClientLike>

/** 默认工厂：真实 SDK Client + StreamableHTTPClientTransport，connect() 即 initialize 握手 */
export const createMcpClient = (fetchImpl: typeof fetch): GBrainClientFactory => async (endpoint, headers) => {
  const client = new Client({ name: 'olume-knowledge', version: '1.0.0' }, { capabilities: {} })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers },
    fetch: fetchImpl,
  })
  await client.connect(transport)
  return client as unknown as GBrainMcpClientLike
}

export interface GBrainMcpAdapterOptions {
  /** 测试注入用；默认 defaultClientFactory */
  clientFactory?: GBrainClientFactory
  /** 测试注入用；默认走 knowledge-source-store 的 getDecryptedCredential */
  resolveCredential?: (source: KnowledgeSource) => string
}

const OVERVIEW_LINK_FANOUT_CAP = 30 // overview 时最多对前 N 个节点补边，避免 N+1 失控
const DEFAULT_PAGE_LIMIT = 100 // 服务端 clamp 上限（operations.ts list_pages: clampSearchLimit(?, 50, 100)）
const MAX_PAGE_BATCHES = 50 // 防止异常服务端无止境返回满页，最多读取 5000 页
const CHUNK_PAGE_SIZE = 20

/** slug 前缀型节点 id 约定：base:{seg} / folder:{a/b}；doc id 直接用 slug 原文 */
function baseId(seg: string): string {
  return `base:${seg}`
}
function folderId(prefix: string): string {
  return `folder:${prefix}`
}

function cleanSearchExcerpt(text?: string): string | undefined {
  if (!text) return undefined
  const cleaned = text
    .replace(/^---\s*[\s\S]*?\n---\s*/u, '')
    .replace(/^#{1,6}\s+.*$/gmu, '')
    .replace(/\[\[(?:[^/\]|]+\/)*([^|\]]+)(?:\|([^\]]+))?\]\]/gu, (_, label: string, alias?: string) => alias ?? label)
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned || undefined
}

export class GBrainMcpAdapter implements KnowledgeTreeAdapter, KnowledgeSearchAdapter {
  /** 每 sourceId 一个常驻客户端（懒连接）；存 Promise 以去重并发首连 */
  private clients = new Map<string, Promise<GBrainMcpClientLike>>()
  private clientFactory: GBrainClientFactory
  /** 每次由受信 Worker 调用注入的凭据 */
  private resolveCredential?: (source: KnowledgeSource) => string

  constructor(opts: GBrainMcpAdapterOptions = {}) {
    this.clientFactory = opts.clientFactory ?? createMcpClient(fetch)
    this.resolveCredential = opts.resolveCredential
  }

  /** 释放全部常驻客户端（知识源删除/进程退出前调用） */
  async dispose(): Promise<void> {
    const pending = [...this.clients.values()]
    this.clients.clear()
    for (const p of pending) {
      try {
        const c = await p
        await c.close()
      } catch {
        /* 忽略：失败的连接无需关闭 */
      }
    }
  }

  private endpointFor(source: KnowledgeSource): string {
    return `${source.baseUrl.replace(/\/+$/, '')}/mcp`
  }

  private async headersFor(source: KnowledgeSource): Promise<Record<string, string>> {
    const token = this.resolveCredential?.(source)
    if (!token) {
      throw new Error('知识源凭据为空或解密失败，请在「管理知识源」中重新填写 Token')
    }
    return { Authorization: `Bearer ${token}` }
  }

  private getClient(source: KnowledgeSource): Promise<GBrainMcpClientLike> {
    const cached = this.clients.get(source.id)
    if (cached) return cached
    const pending = (async () => {
      const headers = await this.headersFor(source)
      return this.clientFactory(this.endpointFor(source), headers)
    })()
    // 首连失败：清缓存，下次调用重新握手
    pending.catch(() => this.clients.delete(source.id))
    this.clients.set(source.id, pending)
    return pending
  }

  /** 调一个 MCP 工具并把 text JSON 解出来；isError 时抛出带服务端 message 的 Error */
  private async callTool<T>(source: KnowledgeSource, name: string, args: Record<string, unknown>): Promise<T> {
    const client = await this.getClient(source)
    let res: McpCallToolResult
    try {
      res = await client.callTool({ name, arguments: args })
    } catch (e) {
      // 传输层错误：客户端可能已坏，先 close 再清缓存，避免坏连接/session 残留在服务端
      this.clients.delete(source.id)
      void client.close().catch(() => {})
      throw new Error(`LLMWiki MCP 调用 ${name} 失败：${e instanceof Error ? e.message : String(e)}`)
    }
    const text = res.content?.find((b) => b.type === 'text')?.text ?? ''
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    if (res.isError) {
      const error = parsed as { error?: string; message?: string } | null
      throw new GBrainToolError(error?.message ?? text ?? `LLMWiki 工具 ${name} 返回错误`, error?.error)
    }
    return parsed as T
  }

  // ===== 内部：list_pages 拉取（服务端无 offset，硬顶 100，见核实结论第 5 条） =====

  private async fetchPages(source: KnowledgeSource, limit = DEFAULT_PAGE_LIMIT): Promise<GBrainListPageRow[]> {
    const rows = await this.callTool<GBrainListPageRow[]>(source, 'list_pages', {
      limit: Math.min(limit, DEFAULT_PAGE_LIMIT),
      sort: 'slug',
    })
    return Array.isArray(rows) ? rows : []
  }

  /**
   * tree 需要完整页面集。GBrain 没有 offset/cursor，但支持 updated_after，
   * 因此按更新时间升序分批推进。阈值回退 1ms 可保留批次边界上同一时间戳的页面，
   * 再以 slug 去重；若服务端不推进则主动停止，避免死循环。
   */
  private async fetchAllPages(source: KnowledgeSource, allowPartial: boolean) {
    const pagesBySlug = new Map<string, GBrainListPageRow>()
    let updatedAfter: string | undefined
    let incomplete = true

    for (let batch = 0; batch < MAX_PAGE_BATCHES; batch++) {
      let rows: GBrainListPageRow[]
      try {
        rows = await this.callTool(source, 'list_pages', {
          limit: DEFAULT_PAGE_LIMIT, sort: 'updated_asc',
          ...(updatedAfter ? { updated_after: updatedAfter } : {}),
        })
      } catch (error) {
        if (!allowPartial || pagesBySlug.size === 0) throw error
        break
      }
      const pages = Array.isArray(rows) ? rows : []
      const previousSize = pagesBySlug.size
      for (const page of pages) {
        if (page.slug) pagesBySlug.set(page.slug, page)
      }
      if (pages.length < DEFAULT_PAGE_LIMIT) {
        incomplete = !Array.isArray(rows)
        break
      }

      const lastUpdatedAt = pages.at(-1)?.updated_at
      if (!lastUpdatedAt || pagesBySlug.size === previousSize) break
      const timestamp = Date.parse(lastUpdatedAt)
      if (Number.isNaN(timestamp)) break
      updatedAfter = new Date(timestamp - 1).toISOString()
    }

    return { pages: [...pagesBySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug)), incomplete }
  }

  // ===== tree 能力：slug 前缀聚合 =====

  async listBases(source: KnowledgeSource): Promise<KnowledgeNode[]> {
    return (await this.listTree(source)).items
  }

  async listChildren(source: KnowledgeSource, parentId?: string): Promise<KnowledgeNode[]> {
    return (await this.listTree(source, parentId)).items
  }

  async listTree(source: KnowledgeSource, parentId?: string, allowPartial = false): Promise<KnowledgeTreePage> {
    let prefix: string | undefined
    if (parentId?.startsWith('base:')) prefix = parentId.slice('base:'.length)
    else if (parentId?.startsWith('folder:')) prefix = parentId.slice('folder:'.length)
    else if (parentId) throw new Error(`无法识别的 LLMWiki 目录节点：${parentId}`)
    const { pages, incomplete } = await this.fetchAllPages(source, allowPartial)
    const items = prefix === undefined ? this.treeBases(source, pages) : this.treeChildren(source, pages, prefix, parentId!)
    return { items, incomplete }
  }

  private treeBases(source: KnowledgeSource, pages: GBrainListPageRow[]): KnowledgeNode[] {
    const groups = new Map<string, number>()
    for (const p of pages) {
      const seg = p.slug.split('/')[0]
      if (!seg) continue
      groups.set(seg, (groups.get(seg) ?? 0) + 1)
    }
    return [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'zh-Hans-CN'))
      .map(([seg, count]) => ({
        id: baseId(seg),
        sourceId: source.id,
        kind: 'base' as const,
        title: seg,
        hasChildren: true,
        meta: { pageCount: count },
      }))
  }

  private treeChildren(source: KnowledgeSource, pages: GBrainListPageRow[], prefix: string, parentId: string): KnowledgeNode[] {
    const prefixWithSlash = `${prefix}/`
    const subFolders = new Map<string, number>()
    const docs: KnowledgeNode[] = []
    for (const p of pages) {
      if (!p.slug.startsWith(prefixWithSlash)) continue
      const rest = p.slug.slice(prefixWithSlash.length)
      const slash = rest.indexOf('/')
      if (slash > 0) {
        // 还有更深一层：聚成 folder
        const seg = rest.slice(0, slash)
        const childPrefix = `${prefix}/${seg}`
        subFolders.set(childPrefix, (subFolders.get(childPrefix) ?? 0) + 1)
      } else {
        docs.push({
          id: p.slug,
          sourceId: source.id,
          kind: 'doc',
          title: p.title || rest,
          parentId,
          hasChildren: false,
          meta: p.type ? { entityType: p.type } : undefined,
          updatedAt: p.updated_at,
        })
      }
    }
    const folders: KnowledgeNode[] = [...subFolders.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'zh-Hans-CN'))
      .map(([childPrefix, count]) => ({
        id: folderId(childPrefix),
        sourceId: source.id,
        kind: 'folder' as const,
        title: childPrefix.split('/').pop() ?? childPrefix,
        parentId,
        hasChildren: true,
        meta: { pageCount: count },
      }))
    docs.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'))
    return [...folders, ...docs]
  }

  async getDocDetail(source: KnowledgeSource, docId: string): Promise<KnowledgeDocDetail> {
    const page = await this.callTool<GBrainPage>(source, 'get_page', { slug: docId })
    if (!page || typeof page.slug !== 'string') {
      throw new Error(`LLMWiki 页面不存在：${docId}`)
    }
    const attrs: KnowledgeAttr[] = []
    if (page.type) attrs.push({ key: 'type', label: '实体类型', value: page.type, group: '基本信息' })
    if (page.created_at) attrs.push({ key: 'created_at', label: '创建时间', value: String(page.created_at), group: '基本信息' })
    if (page.updated_at) attrs.push({ key: 'updated_at', label: '更新时间', value: String(page.updated_at), group: '基本信息' })
    for (const [k, v] of Object.entries(page.frontmatter ?? {})) {
      attrs.push({
        key: `fm.${k}`,
        label: k,
        value: typeof v === 'string' ? v : JSON.stringify(v),
        group: 'frontmatter',
      })
    }
    return {
      id: page.slug,
      sourceId: source.id,
      title: page.title || page.slug,
      path: page.slug,
      attrs,
      tags: Array.isArray(page.tags) ? page.tags : [],
      updatedAt: page.updated_at ? String(page.updated_at) : undefined,
    }
  }

  async listChunks(source: KnowledgeSource, docId: string, cursor?: string): Promise<KnowledgeChunkPage> {
    const page = await this.callTool<GBrainPage>(source, 'get_page', { slug: docId })
    if (!page || typeof page.slug !== 'string') {
      throw new Error(`LLMWiki 页面不存在：${docId}`)
    }
    // GBrain 无 RAG 分块概念：用 Compiled Truth 正文按空行切段合成「分块」供预览
    const paragraphs = (page.compiled_truth ?? '')
      .split(/\n\s*\n/)
      .map((t) => t.trim())
      .filter(Boolean)
    const offset = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0
    const slice = paragraphs.slice(offset, offset + CHUNK_PAGE_SIZE)
    const items: KnowledgeChunk[] = slice.map((text, i) => ({
      id: `${docId}#${offset + i}`,
      docId,
      index: offset + i,
      text,
    }))
    const next = offset + CHUNK_PAGE_SIZE
    return { items, nextCursor: next < paragraphs.length ? String(next) : undefined }
  }

  // ===== graph 能力 =====

  async getOverview(source: KnowledgeSource, limit = 50): Promise<KnowledgeSubGraph> {
    const cap = Math.max(1, Math.min(limit, DEFAULT_PAGE_LIMIT))
    const pages = await this.fetchPages(source, cap)
    const nodes: KnowledgeGraphNode[] = pages.map((p) => ({
      id: p.slug,
      label: p.title || p.slug,
      entityType: p.type ?? 'note',
      attrs: p.updated_at ? { updated_at: p.updated_at } : undefined,
    }))
    const inSet = new Set(nodes.map((n) => n.id))
    // 只对前 N 个节点补边（N+1 防护），且仅保留两端都在节点集内的边
    const edgeKeys = new Set<string>()
    const edges: KnowledgeGraphEdge[] = []
    const fanout = pages.slice(0, OVERVIEW_LINK_FANOUT_CAP)
    const linkLists = await Promise.all(
      fanout.map((p) =>
        this.callTool<GBrainLinkRow[]>(source, 'get_links', { slug: p.slug }).catch(() => [] as GBrainLinkRow[]),
      ),
    )
    for (const links of linkLists) {
      for (const l of Array.isArray(links) ? links : []) {
        if (!inSet.has(l.from_slug) || !inSet.has(l.to_slug)) continue
        const type = l.link_type || 'mentions'
        const key = `${l.from_slug}→${l.to_slug}→${type}`
        if (edgeKeys.has(key)) continue
        edgeKeys.add(key)
        edges.push({ id: key, source: l.from_slug, target: l.to_slug, type })
      }
    }
    return { nodes, edges, truncated: pages.length >= cap }
  }

  async expand(source: KnowledgeSource, nodeId: string, depth = 1, limit = 50): Promise<KnowledgeSubGraph> {
    // 不传 link_type/direction → 服务端返回 GraphNode[]（核实结论第 5 条）
    const rows = await this.callTool<GBrainTraverseNode[]>(source, 'traverse_graph', {
      slug: nodeId,
      depth: Math.max(1, depth),
    })
    const list = (Array.isArray(rows) ? rows : []).slice(0, Math.max(1, limit))
    const nodes: KnowledgeGraphNode[] = []
    const seen = new Set<string>()
    for (const r of list) {
      if (!r.slug || seen.has(r.slug)) continue
      seen.add(r.slug)
      nodes.push({
        id: r.slug,
        label: r.title || r.slug,
        entityType: r.type ?? 'note',
        attrs: r.depth !== undefined ? { depth: r.depth } : undefined,
      })
    }
    // 根节点兜底（个别引擎版本可能不含 depth=0 的根）
    if (!seen.has(nodeId)) {
      nodes.unshift({ id: nodeId, label: nodeId, entityType: 'note' })
      seen.add(nodeId)
    }
    const edgeKeys = new Set<string>()
    const edges: KnowledgeGraphEdge[] = []
    for (const r of list) {
      for (const l of r.links ?? []) {
        if (!seen.has(r.slug) || !seen.has(l.to_slug)) continue
        const type = l.link_type || 'mentions'
        const key = `${r.slug}→${l.to_slug}→${type}`
        if (edgeKeys.has(key)) continue
        edgeKeys.add(key)
        edges.push({ id: key, source: r.slug, target: l.to_slug, type })
      }
    }
    return { nodes, edges, truncated: (Array.isArray(rows) ? rows.length : 0) > list.length }
  }

  private async searchNodes(source: KnowledgeSource, keyword: string, limit = 20): Promise<KnowledgeGraphNode[]> {
    const rows = await this.callTool<GBrainSearchRow[]>(source, 'search', {
      query: keyword,
      limit: Math.max(1, limit),
    })
    const seen = new Set<string>()
    const nodes: KnowledgeGraphNode[] = []
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r.slug || seen.has(r.slug)) continue
      seen.add(r.slug)
      nodes.push({
        id: r.slug,
        label: r.title || r.slug,
        entityType: r.type ?? 'note',
        summary: r.chunk_text,
        attrs: r.score !== undefined ? { score: r.score } : undefined,
      })
    }
    return nodes
  }

  async search(source: KnowledgeSource, query: string, limit = 20): Promise<KnowledgeSearchResult[]> {
    const nodes = await this.searchNodes(source, query, limit)
    return nodes.map((node) => ({
      sourceId: source.id,
      sourceName: source.name,
      nodeId: node.id,
      title: node.label,
      kind: 'doc' as const,
      path: node.id,
      excerpt: cleanSearchExcerpt(node.summary),
      score: typeof node.attrs?.score === 'number' ? node.attrs.score : undefined,
    }))
  }

  // ===== 新增文档（只新增，不覆盖） =====

  async createDocument(
    source: KnowledgeSource,
    input: KnowledgeDocumentWriteInput,
  ): Promise<KnowledgeDocumentCreateResult> {
    const title = input.title.trim()
    const content = input.content?.trim()
    if (!title) throw new Error('请输入文档标题')
    if (!content) throw new Error('文档没有可写入 LLMWiki 的文本内容')

    const prefix = this.writePrefix(input.targetId)
    const candidate = `${prefix}/${this.slugSegment(title)}`
    try {
      await this.callTool<GBrainPage>(source, 'get_page', { slug: candidate })
      throw new Error(`LLMWiki 中已存在页面「${candidate}」，本阶段不会覆盖已有内容`)
    } catch (error) {
      if (!(error instanceof GBrainToolError && error.code === 'page_not_found')) throw error
    }

    const slug = `${candidate}-${randomUUID()}`
    const markdown = [
      '---',
      `title: ${JSON.stringify(title)}`,
      'type: document',
      `source_file: ${JSON.stringify(input.filename)}`,
      'created_via: OLume',
      '---',
      '',
      `# ${title}`,
      '',
      content,
      '',
    ].join('\n')
    await this.callTool<Record<string, unknown>>(source, 'put_page', { slug, content: markdown })

    return {
      sourceId: source.id,
      targetId: input.targetId,
      documentId: slug,
      title,
      status: 'completed',
    }
  }

  private writePrefix(targetId: string): string {
    const prefix = targetId
      .replace(/^base:/u, '')
      .replace(/^folder:/u, '')
      .replace(/^\/+|\/+$/gu, '')
    if (!prefix || prefix.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error('请选择有效的 LLMWiki 目录')
    }
    return prefix
  }

  private slugSegment(title: string): string {
    const segment = title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\\/#?%:]+/gu, '-')
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^[.-]+|[.-]+$/gu, '')
    if (!segment) throw new Error('文档标题无法生成有效的 LLMWiki 页面路径')
    return segment
  }

  // ===== 连通性测试：真实 initialize 握手 =====

  async testConnection(source: KnowledgeSource): Promise<KnowledgeTestResult> {
    const timestamp = new Date().toISOString()
    let client: GBrainMcpClientLike | null = null
    try {
      const headers = await this.headersFor(source)
      // 独立短连接（不走缓存）：connect() 即完成 MCP initialize 握手
      client = await this.clientFactory(this.endpointFor(source), headers)
      // 握手成功后再轻量验证一次工具面（list_pages 为只读 op，limit=1 无副作用）
      const response = await client.callTool({ name: 'list_pages', arguments: { limit: 1 } })
      if (response.isError) throw new Error('GBrain does not grant read access')
      return { success: true, message: '连接成功：MCP 握手完成，LLMWiki 服务可用', timestamp }
    } catch (e) {
      return {
        success: false,
        message: `连接失败：${e instanceof Error ? e.message : String(e)}`,
        timestamp,
      }
    } finally {
      if (client) await client.close().catch(() => {})
    }
  }
}
