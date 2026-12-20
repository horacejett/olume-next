// 来源和授权映射见 docs/upstream-parity/legacy-plugins-20261217/knowledge-rag-apis.md。
import { Readable } from 'node:stream'
import { HttpClient, type KnowledgeBaseClient } from 'dify-client'
import { spaceAllowed, spaceStream } from './rag-library-dify-fs-routes.js'
import { DifyDatasetClient } from './rag-library-dify-client.js'
import { titledFilename } from './document-text.js'
import { createMcpClient, type McpClientLike } from './mcp.js'
import { collectPages, row as record, rows, type Row } from './provider-read.js'
import { ingestionTasksPath } from './rag-library-tasks.js'
import { createRagLibrary } from './rag-library.js'
import { createRagMutations } from './rag-mutations.js'
import type {
  DocumentMutation, DocumentState, LibraryManager, MutationResult,
  KnowledgeAttr, KnowledgeDocumentCreateResult, KnowledgeDocumentWriteInput,
  KnowledgeNode, KnowledgeSearchAdapter, KnowledgeSearchResult, KnowledgeSource,
  KnowledgeTreeAdapter, KnowledgeTreePage,
} from './types.js'

interface RagAdapter extends KnowledgeTreeAdapter, KnowledgeSearchAdapter, LibraryManager {
  listTreePage(source: KnowledgeSource, parentId?: string, cursor?: string): Promise<KnowledgeTreePage>
  listWriteTargets(source: KnowledgeSource): Promise<KnowledgeNode[]>
  createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult>
  inspectDocument(source: KnowledgeSource, nodeId: string, chunkId?: string): Promise<DocumentState>
  mutateDocument(source: KnowledgeSource, input: DocumentMutation): Promise<MutationResult>
  dispose(): Promise<void>
}

const LIST_SIZE = 30
const CHUNK_SIZE = 20

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

// Dify SDK 直接将标识插入路径。外部返回的标识和从历史任务读回的标识均需验证。
function part(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(id)) throw new Error('无效的知识库或文档标识')
  return id
}

function splitDoc(key: string) {
  const pieces = key.split(':')
  if (pieces.length !== 2) throw new Error('无效的文档引用')
  return { dataset: part(pieces[0]), document: part(pieces[1]) }
}

function pageNumber(cursor?: string) {
  if (cursor === undefined) return 1
  const number = Number(cursor)
  if (!/^[1-9]\d*$/u.test(cursor) || !Number.isSafeInteger(number * LIST_SIZE)) throw new Error('无效的页码')
  return number
}

// 部署端可能下调每页上限，不能用请求大小推算累计条目。短页后在纯数字游标中携带实际偏移量。
// “0 + 9 位页码 + 偏移量”兼容文档分段游标的 20 位上限，普通连续页沿用原页码。
function position(cursor: string | undefined, size: number, dify: boolean) {
  const match = !dify && cursor?.match(/^0(\d{9})([1-9]\d{0,9})$/u)
  if (match) {
    const page = Number(match[1])
    const offset = Number(match[2])
    if (page < 2 || offset < page - 1 || offset >= (page - 1) * size) throw new Error('无效的页码')
    return { page, offset }
  }
  const page = pageNumber(cursor)
  return { page, offset: (page - 1) * size }
}

function continuation(body: Row, page: number, size: number, count: number, offset: number, dify: boolean) {
  // v1.1.0 文档列表返回 total，较早的接口示例也使用过 total_datasets。
  const total = body.total ?? body.total_datasets
  let more = count === size
  if (typeof total === 'number') more = offset + count < total
  if (typeof body.has_more === 'boolean') more = body.has_more
  if (!more) return undefined
  if (!count) throw new Error('知识库返回了空的中间页')
  if (!dify && offset + count < page * size) {
    if (page >= 999999999 || offset + count >= 10000000000) throw new Error('无效的页码')
    return '0' + String(page + 1).padStart(9, '0') + (offset + count)
  }
  return String(page + 1)
}

function content(chunk: Row) {
  if (typeof chunk.content !== 'string') throw new Error('没有可读取的分块正文')
  return text(chunk.answer) ? `${chunk.content}\n\n${chunk.answer}` : chunk.content
}

function status(row: Row) {
  switch (String(row.ingestion_status ?? row.run ?? row.indexing_status).toLowerCase()) {
    case 'done': case '3': case 'completed': return { code: 'parsed', label: '已解析' }
    case 'fail': case 'failed': case '4': case 'error': return { code: 'failed', label: '解析失败' }
    case 'running': case '1': case 'parsing': case 'cleaning': case 'splitting': case 'indexing':
      return { code: 'parsing', label: '解析中' }
    case 'unstart': case '0': case 'schedule': case 'scheduled': case '5': case 'waiting': return { label: '待解析' }
    case 'cancel': case 'stopped': case '2': return { label: '已取消' }
    case 'paused': return { label: '已暂停' }
    default: return {}
  }
}

function updated(row: Row) {
  const epoch = row.update_time ?? row.updated_at
  if (typeof epoch !== 'number' || epoch <= 0) return
  const date = new Date(row.update_time != null ? epoch : epoch * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

// 交由 providerFetch 生成 multipart 边界，保留请求预算、地址和响应大小校验。
async function providerResponse(fetch: typeof globalThis.fetch, url: URL, token: string, body: unknown, method: string, headers: Record<string, string> = {}) {
  const multipart = body instanceof FormData
  const response = await fetch(url.href, {
    method, redirect: 'error',
    headers: { ...headers, Authorization: `Bearer ${token}`, ...(body === undefined || multipart ? {} : { 'Content-Type': 'application/json' }) },
    body: multipart ? body : JSON.stringify(body),
  })
  if (response.status === 401 || response.status === 403) throw new Error('writeDenied')
  if (response.status === 404) throw new Error('documentChanged')
  if (response.status === 409) throw new Error(method === 'PATCH' || method === 'DELETE' ? 'documentChanged' : 'documentExists')
  if (response.status === 413) throw new Error('uploadTooLarge')
  if (response.status === 415) throw new Error('formatUnsupported')
  if (method === 'GET' && response.status === 500 && /\/api\/v1\/connectors\/[\w-]+$/u.test(url.pathname)) {
    // 仅识别上游明确的解密失败，绝不把服务端的凭据错误原文带入预演。
    const problem: unknown = await response.json().catch(() => null)
    const message = problem && typeof problem === 'object' && 'message' in problem ? problem.message : undefined
    if (typeof message === 'string' && /^(connector credentials are encrypted but RAGFLOW_CONNECTOR_KEY is not set|cannot decrypt connector credentials:)/u.test(message)) {
      throw new Error('connectorKeyUnavailable')
    }
  }
  if (!response.ok) throw new Error('知识库请求失败')
  return response
}

async function queryJson(fetch: typeof globalThis.fetch, url: URL, token: string, body?: unknown,
  method = body === undefined ? 'GET' : 'POST', headers?: Record<string, string>) {
  const response = await providerResponse(fetch, url, token, body, method, headers)
  // Dify 的标签和流水线来源列表均返回顶层数组。
  const result: unknown = response.status === 204 && method !== 'GET' ? {} : await response.json()
  const data = Array.isArray(result) && url.pathname.endsWith('/pipeline/datasource-plugins') ? { data: result }
    : Array.isArray(result) && url.pathname.endsWith('/datasets/tags') ? { tags: result } : record(result)
  return { data, status: response.status, headers: {}, url: url.href }
}

type SdkRequest = Parameters<HttpClient['requestRaw']>[0]
type SdkFormat = NonNullable<SdkRequest['responseType']>

// dify-client 3.1.0 允许注入 HttpClient，默认传输直接使用全局 fetch。
// 仅允许插件已接入的 SDK 路由。库和文档共用受限传输，不自动重试。
function difyMethodAllowed(method: string, path: string) {
  if (path.startsWith('/knowledge-fs/')) return spaceAllowed(method, path)
  if (method === 'GET') return true
  if (path === '/datasets' || path === '/datasets/pipeline/file-upload') return method === 'POST'
  if (path === '/datasets/tags') return ['POST', 'PATCH', 'DELETE'].includes(method)
  if (path === '/datasets/tags/binding' || path === '/datasets/tags/unbinding') return method === 'POST'
  if (/^\/datasets\/[\w-]+$/u.test(path)) return method === 'PATCH' || method === 'DELETE'
  if (/^\/datasets\/[\w-]+\/metadata\/[\w-]+$/u.test(path)) return method === 'PATCH' || method === 'DELETE'
  const route = path.replace(/^\/datasets\/[\w-]+\//u, '')
  if (route === path) return false
  switch (method) {
    case 'POST':
      return /^metadata(?:\/built-in\/(?:enable|disable))?$/u.test(route)
        || /^pipeline\/(?:run|datasource\/nodes\/[\w-]+\/run)$/u.test(route)
        || /^(?:retrieve|document\/create_by_(?:file|text)|documents\/metadata)$/u.test(route)
        || /^documents\/[\w-]+\/(?:update_by_text|update_by_file|segments(?:\/[\w-]+(?:\/child_chunks)?)?)$/u.test(route)
    case 'PATCH':
      return /^documents\/status\/(?:enable|disable|archive|un_archive)$/u.test(route)
        || /^documents\/[\w-]+\/segments\/[\w-]+\/child_chunks\/[\w-]+$/u.test(route)
    case 'DELETE':
      return /^documents\/[\w-]+(?:\/segments\/[\w-]+(?:\/child_chunks\/[\w-]+)?)?$/u.test(route)
    default: return false
  }
}

class DifyTransport extends HttpClient {
  constructor(baseUrl: string, apiKey: string, private readonly transport: typeof globalThis.fetch) {
    super({ baseUrl, apiKey, enableLogging: false, maxRetries: 0 })
  }

  override async requestRaw<T extends SdkFormat = 'json'>(options: SdkRequest) {
    const stream = options.responseType === 'stream' && options.method === 'POST'
      && (options.path === spaceStream || /^\/datasets\/[\w-]+\/pipeline\/datasource\/nodes\/[\w-]+\/run$/u.test(options.path))
    if (options.responseType && options.responseType !== 'json' && !stream) throw new Error('知识库响应格式异常')
    const { apiKey, baseUrl } = this.getSettings()
    const { method, path, query, data } = options
    if (!difyMethodAllowed(method, path)) throw new Error('invalidRequest')
    const url = new URL(baseUrl + path)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    // 工作区密钥不可用于问答事件流。临时授权只交给同源、固定的问答路径，不信任上游返回的 URL。
    const headers: Record<string, string> = {}
    let authorization = apiKey
    if (path === spaceStream) {
      const trace = options.headers?.['X-Trace-ID']
      const capability = options.headers?.Authorization
      if (!stream || !trace || !capability || !/^Bearer [^\s]+$/u.test(capability) || /[\r\n\0]/u.test(trace)) throw new Error('invalidRequest')
      headers['X-Trace-ID'] = trace
      authorization = capability.slice(7)
    } else if (path.startsWith('/knowledge-fs/') && options.headers?.['Idempotency-Key']) {
      headers['Idempotency-Key'] = options.headers['Idempotency-Key']
    }
    if (stream) {
      const result = await providerResponse(this.transport, url, authorization, data, method, headers)
      if (!result.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) throw new Error('writeUncertain')
      const response = { status: result.status, headers: {}, url: url.href, data: Readable.from([Buffer.from(await result.arrayBuffer())]) }
      return response as Awaited<ReturnType<typeof HttpClient.prototype.requestRaw<T>>>
    }
    const response = await queryJson(this.transport, url, authorization, data, method, headers)
    return response as Awaited<ReturnType<typeof HttpClient.prototype.requestRaw<T>>>
  }
}

function uploadForm(input: KnowledgeDocumentWriteInput, name: string) {
  const form = new FormData()
  if (input.url) {
    form.set('name', name)
    form.set('url', input.url)
  } else {
    form.set('file', new Blob([input.bytes]), name)
  }
  return form
}

async function createDifyDocument(sdk: KnowledgeBaseClient, input: KnowledgeDocumentWriteInput, name: string) {
  const dataset = input.targetId
  const { data: info } = await sdk.getDataset(dataset)
  if (info.id !== dataset || info.provider === 'external') throw new Error('writeDenied')
  // Dify 1.21 的文本接口会丢弃 duplicate=false，服务默认替换同名文档。
  // 使用官方文件入口发送原件或 UTF-8 Markdown，保留库的分段规则和模型。
  const form = uploadForm(input, name)
  form.set('data', JSON.stringify({
    duplicate: false,
    indexing_technique: text(info.indexing_technique) ?? 'economy',
    doc_language: 'Chinese',
  }))
  return record((await sdk.createDocumentByFile(dataset, form)).data.document)
}

export function createRagAdapter(kind: 'ragflow' | 'dify', fetch: typeof globalThis.fetch, token: string): RagAdapter {
  const dify = kind === 'dify'
  const usesMcp = (source: KnowledgeSource) => !dify && /\/api\/v1\/mcp\/?$/u.test(source.baseUrl)
  const apiRoot = (source: KnowledgeSource) => {
    const base = source.baseUrl.replace(/\/+$/u, '')
    if (dify) return base.endsWith('/v1') ? base : base + '/v1'
    if (usesMcp(source)) return base.slice(0, -4)
    return base.endsWith('/api/v1') ? base : base + '/api/v1'
  }
  const client = (source: KnowledgeSource) => new DifyDatasetClient(new DifyTransport(apiRoot(source), token, fetch))

  // SDK 3.1.0 不含 Dify 的批量 ZIP 入口。用同一受限传输，不访问服务返回的外部签名 URL。
  async function originals(source: KnowledgeSource, dataset: string | undefined, ids: string[]) {
    if (!ids.length || ids.length > (dify ? 100 : 1) || (dify && !dataset)) throw new Error('invalidRequest')
    const documents = ids.map(part)
    const path = dataset === undefined ? '/files/' + documents[0]
      : '/datasets/' + part(dataset) + '/documents/' + (dify ? 'download-zip' : documents[0])
    const response = await fetch(apiRoot(source) + path, {
      method: dify ? 'POST' : 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, ...(dify ? { 'Content-Type': 'application/json' } : {}) },
      body: dify ? JSON.stringify({ document_ids: documents }) : undefined,
    })
    if (response.status === 403 || response.status === 401) throw new Error('writeDenied')
    if (response.status !== 200) throw new Error('documentChanged')
    if (!dify && !/^attachment\b/iu.test(response.headers.get('content-disposition') ?? '')) throw new Error('formatUnsupported')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (dify && (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50)) throw new Error('formatUnsupported')
    return bytes
  }

  async function ragflow(source: KnowledgeSource, path: string, body?: Row | FormData, method?: 'GET' | 'DELETE' | 'PATCH' | 'PUT') {
    const url = new URL(apiRoot(source) + path)
    const { data } = await queryJson(fetch, url, token, body, method)
    if (data.code === 108 || data.code === 109 || data.code === 401 || data.code === 403) throw new Error('writeDenied')
    if (data.code === 404 || data.code === 409) throw new Error('documentChanged')
    if (data.code !== 0 && data.message === 'duplicated document name in the same dataset') throw new Error('documentExists')
    if (data.code !== 0) throw new Error('RAGFlow 请求失败')
    return data
  }

  function resource(source: KnowledgeSource, path: string, head = false) {
    return providerResponse(fetch, new URL(apiRoot(source) + path), token, undefined, head ? 'HEAD' : 'GET')
  }

  async function listIngestionTasks(source: KnowledgeSource, dataset: string) {
    const query = dataset ? { dataset_id: part(dataset) } : {}
    return (await ragflow(source, ingestionTasksPath, query, 'GET')).data
  }

  // 每个适配器仅服务于一次 Worker 操作，目录翻页或检索时复用同一个 MCP 会话。
  let session: Promise<McpClientLike> | undefined
  async function mcp(source: KnowledgeSource, name: 'ragflow_list_datasets' | 'ragflow_retrieval', args: Row) {
    session ??= createMcpClient(fetch)(source.baseUrl, { Authorization: `Bearer ${token}` })
    const result = await (await session).callTool({ name, arguments: args })
    const value = result.content?.find(item => item.type === 'text')?.text
    if (result.isError || typeof value !== 'string') throw new Error('RAGFlow 工具没有返回有效结果')
    return value.trim()
  }

  async function directory(source: KnowledgeSource, page: number, dataset?: string, keyword?: string) {
    if (dify) {
      const sdk = client(source)
      const options = { page, limit: LIST_SIZE, keyword }
      const { data } = dataset ? await sdk.listDocuments(dataset, options) : await sdk.listDatasets(options)
      return { body: data, entries: rows(data.data) }
    }
    if (!dataset && usesMcp(source)) {
      const result = await mcp(source, 'ragflow_list_datasets', { page, page_size: LIST_SIZE })
      return { body: {}, entries: result ? result.split(/\r?\n/u).map(line => record(JSON.parse(line))) : [] }
    }
    const path = dataset ? `/datasets/${dataset}/documents` : '/datasets'
    const query = new URLSearchParams({ page: String(page), page_size: String(LIST_SIZE) })
    if (keyword) query.set('keywords', keyword)
    const result = await ragflow(source, path + '?' + query)
    const body = dataset ? record(result.data) : result
    return { body, entries: rows(dataset ? body.docs : body.data) }
  }

  async function listTreePage(source: KnowledgeSource, parentId?: string, cursor?: string, keyword?: string): Promise<KnowledgeTreePage> {
    const { page, offset } = position(cursor, LIST_SIZE, dify)
    const dataset = parentId === undefined ? undefined : part(parentId)
    const { body, entries } = await directory(source, page, dataset, keyword)
    const items = entries.map((row): KnowledgeNode => {
      const id = part(row.id)
      const common = { sourceId: source.id, updatedAt: updated(row) }
      if (!dataset) return { ...common, id, kind: 'base', title: text(row.name) ?? `知识库 ${id}`, hasChildren: true,
        meta: dify && row.provider === 'external' ? { external: true } : undefined }
      return { ...common, id: `${dataset}:${id}`, kind: 'doc', parentId: dataset, hasChildren: false,
        title: text(row.name) ?? `文档 ${id}`, meta: { statusText: status(row).label } }
    })
    return { items, nextCursor: continuation(body, page, LIST_SIZE, items.length, offset, dify) }
  }

  function listChildren(source: KnowledgeSource, parentId?: string) {
    return collectPages(cursor => listTreePage(source, parentId, cursor))
  }

  async function createRagflowDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput, name: string) {
    const path = `/datasets/${input.targetId}/documents` + (input.url ? '?type=web' : '')
    const { data } = await ragflow(source, path, uploadForm(input, name))
    // 上传一个文件返回单元素数组，抓取一个网址返回单对象。
    if (input.url) return record(data)
    const documents = rows(data)
    if (documents.length !== 1) throw new Error('writeUncertain')
    return documents[0]
  }

  async function startParsing(source: KnowledgeSource, dataset: string, id: string, doc: Row, rerun = false) {
    // 使用文档自身绑定的解析管线，不改库配置，不重跑已启动的任务。
    const result = text(doc.pipeline_id)
      ? await ragflow(source, '/documents/ingest', { doc_ids: [id], run: '1', delete: rerun })
      : await ragflow(source, `/datasets/${dataset}/chunks`, { document_ids: [id] })
    const count = result.data && record(result.data).success_count
    if (count != null && count !== 1) throw new Error('indexingFailed')
  }

  async function createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult> {
    const targetId = part(input.targetId)
    if (input.url && dify) throw new Error('invalidRequest')
    const name = input.url ? input.title : titledFilename(input.title, input.filename)
    if (name.length > 255 || !name.trim() || /[\\/\u0000-\u001f\u007f]/u.test(name)) throw new Error('invalidRequest')

    // RAGFlow 会按抓取结果给无扩展名的网页标题追加 .html 或 .pdf。
    const existing = await collectPages(cursor => listTreePage(source, targetId, cursor, name))
    const names = input.url ? [name, name + '.html', name + '.pdf'] : [name]
    if (existing.some(item => names.includes(item.title))) throw new Error('documentExists')
    const doc = dify ? await createDifyDocument(client(source), input, name)
      : await createRagflowDocument(source, input, name)
    // Dify 创建响应可省略库 ID。RAGFlow 后续要触发解析，必须先确认库归属。
    const owner = doc.dataset_id ?? doc.kb_id
    if ((!dify || owner !== undefined) && owner !== targetId) throw new Error('writeUncertain')
    const id = part(doc.id)
    if (existing.some(item => item.id === `${targetId}:${id}`)) throw new Error('writeUncertain')
    const state = status(doc)
    if (state.code === 'failed') throw new Error('indexingFailed')
    const ingestion = String(doc.ingestion_status ?? doc.run ?? 'UNSTART').toUpperCase()
    if (!dify && (ingestion === 'UNSTART' || ingestion === '0')) {
      try { await startParsing(source, targetId, id, doc) } catch { throw new Error('indexingFailed') }
    }
    return { sourceId: source.id, targetId, documentId: `${targetId}:${id}`, title: input.title,
      status: state.code === 'parsed' ? 'completed' : 'processing' }
  }

  async function readDocument(source: KnowledgeSource, dataset: string, document: string) {
    if (dify) return (await client(source).getDocument(dataset, document)).data
    const result = await ragflow(source, `/datasets/${dataset}/documents?id=${document}&page=1&page_size=1`)
    return rows(record(result.data).docs).find(entry => entry.id === document)
  }

  async function retrieve(source: KnowledgeSource, dataset: string, query: string, limit: number) {
    if (dify) {
      // 保留知识库自己的关键词、向量或混合检索配置。
      const { data } = await client(source).retrieve(dataset, { query })
      return rows(data.records).flatMap(hit => {
        // 外部知识源可能只返回摘要，没有可按 ID 回读的原文。
        if (!hit.segment) return []
        const segment = record(hit.segment)
        const doc = record(segment.document)
        if (doc.id !== segment.document_id) throw new Error('文档标识不一致')
        return [{ document: part(doc.id), title: text(doc.name), excerpt: content(segment), score: hit.score }]
      })
    }
    const params = { dataset_ids: [dataset], question: query, page: 1, page_size: limit }
    const body = usesMcp(source)
      ? record(JSON.parse(await mcp(source, 'ragflow_retrieval', params)))
      : record((await ragflow(source, '/retrieval', params)).data)
    return rows(body.chunks).flatMap(hit => {
      if ((hit.dataset_id ?? hit.kb_id) !== dataset || !hit.document_id) return []
      return [{ document: part(hit.document_id), title: text(hit.document_name) ?? text(hit.document_keyword),
        excerpt: content(hit), score: hit.similarity }]
    })
  }

  const listChunks: KnowledgeTreeAdapter['listChunks'] = async (source, docId, cursor) => {
    const { dataset, document } = splitDoc(docId)
    const { page, offset } = position(cursor, CHUNK_SIZE, dify)
    const path = `/datasets/${dataset}/documents/${document}/chunks?page=${page}&page_size=${CHUNK_SIZE}`
    const body = dify ? (await client(source).listSegments(dataset, document, { page, limit: CHUNK_SIZE })).data
      : record((await ragflow(source, path)).data)
    const items = rows(dify ? body.data : body.chunks).map((chunk, i) => {
      if ((chunk.document_id ?? chunk.doc_id ?? document) !== document || (chunk.dataset_id ?? dataset) !== dataset) {
        throw new Error('分块与文档不匹配')
      }
      const index = offset + i
      const id = chunk.id == null ? undefined : part(chunk.id)
      return { id: id ?? `${docId}#${index}`, docId, index, text: content(chunk), ...(!id ? { excerpt: true } : {}) }
    })
    return { items, nextCursor: continuation(body, page, CHUNK_SIZE, items.length, offset, dify) }
  }
  const { inspectForBatch, ...mutations } = createRagMutations({ dify, client, ragflow, readDocument, startParsing, splitDoc, part,
    findName: (source, dataset, name) => collectPages(cursor => listTreePage(source, dataset, cursor, name)) })
  return {
    listTreePage, listChildren, createDocument, listChunks,
    ...mutations,
    ...createRagLibrary({ dify, client, ragflow, resource, listIngestionTasks, readDocument, part, splitDoc, listChildren, listChunks, inspectForBatch, createDocument, originals, ...mutations }),
    listBases: source => listChildren(source),
    listWriteTargets: async source => (await listChildren(source)).filter(node => !node.meta?.external),
    async testConnection(source) {
      const timestamp = new Date().toISOString()
      try {
        await listTreePage(source)
        return { timestamp, success: true, message: '已连接知识库' }
      } catch {
        return { timestamp, success: false, message: '无法读取知识库，请检查服务地址、密钥和访问权限。' }
      }
    },
    async getDocDetail(source, id) {
      const { dataset, document } = splitDoc(id)
      const row = await readDocument(source, dataset, document)
      if (!row || row.id !== document || row.dataset_id != null && row.dataset_id !== dataset) {
        throw new Error('文档不存在或已无权访问')
      }
      const attrs: KnowledgeAttr[] = [
        { key: 'dataset', label: '知识库标识', value: dataset }, { key: 'document', label: '文档标识', value: document },
      ]
      const count = row.segment_count ?? row.chunk_count
      if (typeof count === 'number') attrs.push({ key: 'count', label: '分块数', value: String(count) })
      const state = status(row)
      return { sourceId: source.id, id, title: text(row.name) ?? `文档 ${document}`, attrs, tags: [],
        status: state.code ?? state.label, updatedAt: updated(row) }
    },
    async search(source, query, limit = 20) {
      if (!query.trim() || limit < 1) return []
      const bases = await listChildren(source)
      const hits = new Map<string, KnowledgeSearchResult>()
      let failure = false
      // 按库检索以兼容不同嵌入模型，沿用 bisheng 同时查四个库的策略。
      for (let start = 0; start < bases.length; start += 4) {
        const batch = bases.slice(start, start + 4)
        const results = await Promise.allSettled(batch.map(base => retrieve(source, base.id, query, limit)))
        for (const [i, result] of results.entries()) {
          if (result.status === 'rejected') {
            failure = true
            continue
          }
          const base = batch[i]
          for (const hit of result.value) {
            const nodeId = `${base.id}:${hit.document}`
            const score = typeof hit.score === 'number' ? hit.score : undefined
            if (hits.has(nodeId) && (hits.get(nodeId)?.score ?? 0) >= (score ?? 0)) continue
            hits.set(nodeId, { nodeId, sourceId: source.id, sourceName: source.name, kind: 'doc', path: base.title,
              title: hit.title ?? `文档 ${hit.document}`, excerpt: hit.excerpt, score })
          }
        }
      }
      if (!hits.size && failure) throw new Error('知识库检索失败')
      return [...hits.values()].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limit)
    },
    async dispose() {
      if (!session) return
      const current = session
      session = undefined
      await current.then(client => client.close()).catch(() => undefined)
    },
  }
}
