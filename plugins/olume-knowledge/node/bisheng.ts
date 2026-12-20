// REST V1 read adapter adapted from OLume ac41af3ca, bisheng-rest.ts.

import { constants, createHash, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto'
import { titledFilename } from './document-text.js'
import type {
  KnowledgeAttr,
  KnowledgeChunk,
  KnowledgeChunkPage,
  KnowledgeDocDetail,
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

// ===== Bisheng 侧返回数据的结构（按上方核实结论） =====

/** v1 统一响应包裹 */
interface BishengEnvelope<T = unknown> {
  status_code?: number
  status_message?: string
  data?: T
}

interface BishengKnowledgeRead {
  id: number
  name: string
  description?: string | null
  type?: number
  state?: number
  user_name?: string | null
  create_time?: string | null
  update_time?: string | null
}

interface BishengKnowledgeListData {
  data?: BishengKnowledgeRead[]
  has_more?: boolean
  next_cursor?: string | null
}

interface BishengKnowledgeFile {
  id: number
  knowledge_id?: number
  file_name?: string
  file_size?: number | null
  status?: number | null
  abstract?: string | null
  remark?: string | null
  parse_type?: string | null
  user_metadata?: Record<string, unknown> | null
  user_name?: string | null
  updater_name?: string | null
  create_time?: string | null
  update_time?: string | null
  title?: string
  tags?: Array<{ id?: number; name?: string } | string> | null
}

interface BishengFileListData {
  data?: BishengKnowledgeFile[]
  total?: number
  writeable?: boolean
}

interface BishengFileChunk {
  text?: string
  parse_type?: string | null
  metadata?: {
    document_id?: number
    document_name?: string
    chunk_index?: number
    bbox?: string
    page?: number
  }
}

interface BishengUploadData {
  file_path?: string
  file_name?: string
  repeat?: boolean
  repeat_file_name?: string
}

interface BishengChunkListData {
  data?: BishengFileChunk[]
  total?: number
}

// ===== 常量与小工具 =====

const BASE_PAGE_SIZE = 100
const FILE_PAGE_SIZE = 100
const CHUNK_PAGE_SIZE = 20
/** 防御性翻页上限，避免服务端分页异常时死循环 */
const MAX_PAGES = 50
const REQUEST_TIMEOUT_MS = 15_000

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface BishengRestAdapterOptions {
  /** 测试注入用；默认全局 fetch */
  fetchFn?: FetchLike
  /** 经用户确认的公网 HTTP 必须使用毕昇的 RSA 登录协议。 */
  requireRsa?: boolean
  /** Resolver supplied by the trusted Worker for this call. */
  resolveCredential?: (source: KnowledgeSource) => string | Promise<string>
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/** 文件解析状态 → 契约 status（parsed / parsing / failed） */
function mapFileStatus(status: number | null | undefined): string | undefined {
  switch (status) {
    case 2:
      return 'parsed'
    case 1:
    case 4:
    case 5:
      return 'parsing'
    case 3:
    case 6:
    case 7:
      return 'failed'
    default:
      return undefined
  }
}

const FILE_STATUS_TEXT: Record<number, string> = {
  1: '解析中',
  2: '解析成功',
  3: '解析失败',
  4: '重建中',
  5: '排队中',
  6: '解析超时',
  7: '内容违规',
}

function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// ===== RSA PKCS#1 v1.5 加密（BigInt 手实现；Bisheng 公钥为 512 位 PKCS#1） =====

/** 极简 DER 读取：PKCS#1 RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER } */
function parsePkcs1PublicKey(der: Uint8Array): { n: bigint; e: bigint } {
  let off = 0
  const readByte = (): number => {
    const b = der[off++]
    if (b === undefined) throw new Error('DER 长度越界')
    return b
  }
  const readLen = (): number => {
    let len = readByte()
    if (len & 0x80) {
      const nBytes = len & 0x7f
      len = 0
      for (let i = 0; i < nBytes; i++) len = (len << 8) | readByte()
    }
    return len
  }
  const readTlv = (expectTag: number): Uint8Array => {
    if (readByte() !== expectTag) throw new Error('DER 结构不符')
    const len = readLen()
    const out = der.slice(off, off + len)
    off += len
    return out
  }
  // 外层 SEQUENCE 只下钻（读 tag+len），不跳过内容
  if (readByte() !== 0x30) throw new Error('DER 结构不符')
  readLen()
  const toBigInt = (bytes: Uint8Array): bigint => {
    let v = 0n
    for (const b of bytes) v = (v << 8n) | BigInt(b)
    return v
  }
  const n = toBigInt(readTlv(0x02))
  const e = toBigInt(readTlv(0x02))
  if (n === 0n || e === 0n) throw new Error('DER 整数为空')
  return { n, e }
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

/** 用 Bisheng public_key 加密密码，返回 base64 密文（与服务端 rsa.decrypt 对应） */
export function rsaEncryptPassword(publicKeyPem: string, plaintext: string): string {
  const b64 = publicKeyPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const der = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const { n, e } = parsePkcs1PublicKey(der)
  const keyBytes = Math.ceil(n.toString(2).length / 8)
  const msg = new TextEncoder().encode(plaintext)
  if (msg.length > keyBytes - 11) throw new Error('密码过长，无法用服务端公钥加密')
  // EME-PKCS1-v1_5: 0x00 || 0x02 || PS(非零随机，>=8字节) || 0x00 || M
  const ps = randomBytes(keyBytes - msg.length - 3)
  for (let i = 0; i < ps.length; i++) if (ps[i] === 0) ps[i] = 1
  const em = new Uint8Array(keyBytes)
  em[1] = 0x02
  em.set(ps, 2)
  em.set(msg, keyBytes - msg.length)
  let m = 0n
  for (const b of em) m = (m << 8n) | BigInt(b)
  const c = modPow(m, e, n)
  const out = new Uint8Array(keyBytes)
  let tmp = c
  for (let i = keyBytes - 1; i >= 0; i--) {
    out[i] = Number(tmp & 0xffn)
    tmp >>= 8n
  }
  let bin = ''
  for (const b of out) bin += String.fromCharCode(b)
  return btoa(bin)
}

// 公网 HTTP 用 Node 验证并加密毕昇公钥，不把未经校验的 DER 数据交给旧版解析器。
function encryptPublicLogin(pem: string, password: string): string {
  if (!/^-----BEGIN (?:RSA )?PUBLIC KEY-----/u.test(pem.trim())) throw new Error('公钥格式错误')
  const key = createPublicKey(pem.trim())
  const exponent = key.asymmetricKeyDetails?.publicExponent ?? 0n
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 512 ||
      exponent < 3n || exponent % 2n === 0n) throw new Error('无效的 RSA 公钥')
  return publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(password)).toString('base64')
}

// ===== 本次 Worker 调用的 token 缓存 =====

interface TokenEntry {
  /** sha256(`${username}\n${password}`)，凭据变更则旧 token 作废 */
  fingerprint: string
  token: string
}


function credentialFingerprint(username: string, password: string): string {
  return createHash('sha256').update(`${username}\n${password}`).digest('hex')
}

// ===== 适配器 =====

export class BishengRestAdapter implements KnowledgeTreeAdapter, KnowledgeSearchAdapter {
  private tokenCache = new Map<string, TokenEntry>()
  private fetchFn: FetchLike
  private readonly requireRsa: boolean
  private resolveCredential?: (source: KnowledgeSource) => string | Promise<string>

  constructor(opts: BishengRestAdapterOptions = {}) {
    this.fetchFn = opts.fetchFn ?? ((url, init) => globalThis.fetch(url, init))
    this.requireRsa = opts.requireRsa === true
    this.resolveCredential = opts.resolveCredential
  }

  // ----- 树能力 -----

  async listBases(source: KnowledgeSource): Promise<KnowledgeNode[]> {
    return this.collectPages(source)
  }

  async listChildren(source: KnowledgeSource, parentId?: string): Promise<KnowledgeNode[]> {
    return this.collectPages(source, parentId)
  }

  private async collectPages(source: KnowledgeSource, parentId?: string): Promise<KnowledgeNode[]> {
    const nodes: KnowledgeNode[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const next = await this.listTreePage(source, parentId, cursor)
      nodes.push(...next.items)
      if (!next.nextCursor) break
      cursor = next.nextCursor
    }
    return nodes
  }

  /** 单次交互只读取服务商实际提供的一页。 */
  async listTreePage(source: KnowledgeSource, parentId?: string, cursor?: string): Promise<KnowledgeTreePage> {
    if (!parentId) {
      const data = await this.request<BishengKnowledgeListData>(source, '/api/v1/knowledge', {
        page_size: String(BASE_PAGE_SIZE), type: '0', sort_by: 'update_time', ...(cursor ? { cursor } : {}),
      })
      const items = (data.data ?? []).map(kb => ({
        id: String(kb.id), sourceId: source.id, kind: 'base' as const, title: kb.name || `知识库 ${kb.id}`,
        hasChildren: true, meta: { description: kb.description ?? '', owner: kb.user_name ?? '' },
        updatedAt: kb.update_time ?? undefined,
      }))
      if (!data.has_more) return { items }
      const next = data.next_cursor
      return typeof next === 'string' && next.length > 0 && next.length <= 512 && next !== cursor
        ? { items, nextCursor: next } : { items, incomplete: true }
    }

    if (this.parseDocId(parentId)) return { items: [] }
    const page = cursor === undefined ? 1 : Number(cursor)
    if (!Number.isSafeInteger(page) || page < 1 || page >= Number.MAX_SAFE_INTEGER / FILE_PAGE_SIZE) {
      throw new Error('无效的目录页码')
    }
    const data = await this.request<BishengFileListData>(source,
      `/api/v1/knowledge/file_list/${encodeURIComponent(parentId)}`,
      { page_size: String(FILE_PAGE_SIZE), page_num: String(page) },
    )
    const items = (data.data ?? []).map(f => ({
      id: `${parentId}:${f.id}`, sourceId: source.id, kind: 'doc' as const, title: f.file_name || `文件 ${f.id}`,
      parentId, hasChildren: false,
      meta: {
        status: mapFileStatus(f.status),
        fileStatus: f.status ?? null,
        statusText: f.status != null ? FILE_STATUS_TEXT[f.status] ?? '' : '',
        fileSize: f.file_size ?? null,
        remark: f.remark ?? '',
      },
      updatedAt: f.update_time ?? undefined,
    }))
    const totalKnown = typeof data.total === 'number' && Number.isSafeInteger(data.total) && data.total >= 0
    const seen = (page - 1) * FILE_PAGE_SIZE + items.length
    const hasMore = totalKnown ? seen < data.total! : items.length === FILE_PAGE_SIZE
    if (!hasMore) return { items }
    return items.length ? { items, nextCursor: String(page + 1) } : { items, incomplete: true }
  }

  async getDocDetail(source: KnowledgeSource, docId: string): Promise<KnowledgeDocDetail> {
    const file = await this.getAuthorizedFile(source, docId);

    const attrs: KnowledgeAttr[] = []
    const push = (key: string, label: string, value: unknown, group = '基本信息') => {
      const text = value == null ? '' : String(value)
      if (text) attrs.push({ key, label, value: text, group })
    }
    push('file_name', '文件名', file.file_name)
    push('status', '解析状态', file.status != null ? FILE_STATUS_TEXT[file.status] : undefined)
    push('file_size', '文件大小', formatFileSize(file.file_size))
    push('parse_type', '解析方式', file.parse_type)
    push('uploader', '上传者', file.user_name)
    push('updater', '最近更新人', file.updater_name)
    push('create_time', '上传时间', file.create_time)
    push('update_time', '更新时间', file.update_time)
    push('remark', '备注', file.remark)
    push('abstract', '摘要', file.abstract)
    for (const [k, v] of Object.entries(file.user_metadata ?? {})) {
      // user_metadata 值为 { field_value, field_type } 结构（knowledge_file.py），需取 field_value 拍平
      const raw = (v as { field_value?: unknown } | null)?.field_value ?? v
      push(`meta_${k}`, k, raw, '自定义元数据')
    }

    const tags = (file.tags ?? [])
      .map((t) => (typeof t === 'string' ? t : (t?.name ?? '')))
      .filter(Boolean)

    return {
      id: docId,
      sourceId: source.id,
      title: file.file_name || `文件 ${file.id}`,
      attrs,
      tags,
      status: mapFileStatus(file.status),
      updatedAt: file.update_time ?? undefined,
    }
  }

  async getPreviewUrl(source: KnowledgeSource, docId: string): Promise<string | undefined> {
    const file = await this.getAuthorizedFile(source, docId);
    const share = await this.request<{ original_url?: string; preview_url?: string }>(
      source, '/api/v1/knowledge/file_share', { file_id: String(file.id) },
    );
    return share.preview_url || share.original_url;
  }

  private async getAuthorizedFile(source: KnowledgeSource, docId: string) {
    const ids = this.parseDocId(docId);
    if (!ids) throw new Error('无法识别的文档 id');
    const list = await this.request<BishengFileListData>(
      source,
      `/api/v1/knowledge/file_list/${encodeURIComponent(ids.knowledgeId)}`,
      { page_size: '1', page_num: '1', file_ids: ids.fileId },
    );
    const file = (list.data ?? []).find(item => String(item.id) === ids.fileId);
    if (!file) throw new Error('文档不存在或当前账号无权访问');
    return file;
  }

  async listChunks(source: KnowledgeSource, docId: string, cursor?: string): Promise<KnowledgeChunkPage> {
    const ids = this.parseDocId(docId)
    if (!ids) throw new Error(`无法识别的文档 id：${docId}`)
    const page = cursor ? Number.parseInt(cursor, 10) || 1 : 1
    const data = await this.request<BishengChunkListData>(source, '/api/v1/knowledge/chunk', {
      knowledge_id: ids.knowledgeId,
      file_ids: ids.fileId,
      page: String(page),
      limit: String(CHUNK_PAGE_SIZE),
    })
    const items: KnowledgeChunk[] = (data.data ?? []).map((c, i) => {
      const index = c.metadata?.chunk_index ?? (page - 1) * CHUNK_PAGE_SIZE + i
      return {
        id: `${docId}#${index}`,
        docId,
        index,
        text: c.text ?? '',
      }
    })
    const total = data.total ?? items.length
    const hasMore = page * CHUNK_PAGE_SIZE < total
    return { items, nextCursor: hasMore ? String(page + 1) : undefined }
  }

  // ----- Agent / 输入框全文检索 -----

  async search(source: KnowledgeSource, query: string, limit = 20): Promise<KnowledgeSearchResult[]> {
    const keyword = query.trim()
    if (!keyword) return []
    const cap = Math.max(1, Math.min(limit, 50))
    const bases = await this.listBases(source)
    const fileMatches = new Map<string, KnowledgeSearchResult>()
    const contentMatches = new Map<string, KnowledgeSearchResult>()
    let searchFailure: PromiseRejectedResult | undefined

    // Bisheng 的文件名与分块检索都按 knowledge_id 分库执行。
    // 分批并发既避免串行等待，也不在企业知识库较多时瞬间打满远端服务。
    for (let offset = 0; offset < bases.length && contentMatches.size < cap; offset += 4) {
      const batch = bases.slice(offset, offset + 4)
      const pages = await Promise.all(
        batch.map(async (base) => {
          const perBaseLimit = Math.max(1, Math.min(cap, 20))
          const [filesResult, chunksResult] = await Promise.allSettled([
            this.request<BishengFileListData>(
              source,
              `/api/v1/knowledge/file_list/${encodeURIComponent(base.id)}`,
              {
                page_size: String(perBaseLimit),
                page_num: '1',
                file_name: keyword,
              },
            ),
            this.request<BishengChunkListData>(source, '/api/v1/knowledge/chunk', {
              knowledge_id: base.id,
              keyword,
              page: '1',
              limit: String(perBaseLimit),
            }),
          ])
          return { base, filesResult, chunksResult }
        }),
      )

      for (const { base, filesResult, chunksResult } of pages) {
        if (filesResult.status === 'fulfilled') {
          for (const file of filesResult.value.data ?? []) {
            const nodeId = `${base.id}:${file.id}`
            fileMatches.set(nodeId, {
              sourceId: source.id,
              sourceName: source.name,
              nodeId,
              title: file.file_name || `文件 ${file.id}`,
              kind: 'doc',
              path: base.title,
              excerpt: file.abstract?.trim() || file.remark?.trim() || undefined,
              updatedAt: file.update_time ?? undefined,
            })
          }
        } else {
          searchFailure ??= filesResult
        }

        if (chunksResult.status === 'fulfilled') {
          for (const chunk of chunksResult.value.data ?? []) {
            const documentId = chunk.metadata?.document_id
            if (documentId == null) continue
            const nodeId = `${base.id}:${documentId}`
            if (contentMatches.has(nodeId)) continue
            const existing = fileMatches.get(nodeId)
            contentMatches.set(nodeId, {
              sourceId: source.id,
              sourceName: source.name,
              nodeId,
              title: chunk.metadata?.document_name || existing?.title || `文件 ${documentId}`,
              kind: 'doc',
              path: base.title,
              excerpt: chunk.text?.trim() || existing?.excerpt,
              updatedAt: existing?.updatedAt,
            })
          }
        } else {
          searchFailure = chunksResult
        }
      }
    }

    // 标题匹配只能补充正文命中，不能提前占满结果或阻止检索后续知识库。
    const results = [...contentMatches.values()]
    for (const [nodeId, match] of fileMatches) {
      if (results.length >= cap) break
      if (!contentMatches.has(nodeId)) results.push(match)
    }
    if (results.length === 0 && searchFailure) {
      throw new Error('知识库检索未完成', { cause: searchFailure.reason })
    }
    return results.slice(0, cap)
  }

  // ----- 新增文档（只新增，不覆盖） -----

  async createDocument(
    source: KnowledgeSource,
    input: KnowledgeDocumentWriteInput,
  ): Promise<KnowledgeDocumentCreateResult> {
    const knowledgeId = Number.parseInt(input.targetId, 10)
    if (!Number.isSafeInteger(knowledgeId) || knowledgeId <= 0) {
      throw new Error('请选择有效的 RAG 知识库')
    }
    const title = input.title.trim()
    if (!title) throw new Error('请输入文档标题')

    const uploadName = titledFilename(title, input.filename)
    const form = new FormData()
    form.append('file', new Blob([input.bytes]), uploadName)

    const uploaded = await this.authenticatedRequest<BishengUploadData>(
      source,
      `${this.baseUrl(source)}/api/v1/knowledge/upload/${encodeURIComponent(String(knowledgeId))}`,
      { method: 'POST', body: form },
    )
    if (uploaded.repeat) {
      throw new Error(`知识库中已存在相同文档「${uploaded.repeat_file_name || uploadName}」，本阶段不会覆盖已有内容`)
    }
    if (!uploaded.file_path) throw new Error('RAG 上传成功，但响应中未返回文件路径')

    await this.authenticatedRequest<Record<string, unknown>>(
      source,
      `${this.baseUrl(source)}/api/v1/knowledge/process`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          knowledge_id: knowledgeId,
          file_list: [{ file_path: uploaded.file_path }],
        }),
      },
    )

    return {
      sourceId: source.id,
      targetId: input.targetId,
      title,
      status: 'processing',
    }
  }

  // ----- 连通性测试 -----

  async testConnection(source: KnowledgeSource): Promise<KnowledgeTestResult> {
    const timestamp = new Date().toISOString()
    try {
      if (!source.baseUrl?.trim()) throw new Error('未填写服务地址（baseUrl）')
      if (!source.username?.trim()) throw new Error('未填写用户名')
      // 强制重新登录，验证当前凭据真实可用
      const password = await this.getPassword(source)
      const token = await this.login(source, source.username.trim(), password)
      this.tokenCache.set(source.id, { fingerprint: credentialFingerprint(source.username.trim(), password), token })
      const probe = await this.request<BishengKnowledgeListData>(source, '/api/v1/knowledge', {
        page_size: '1',
        type: '0',
      })
      const sample = (probe.data ?? []).length
      return {
        success: true,
        message: `连接成功：登录认证通过，知识库列表可访问${sample > 0 ? `（示例返回 ${sample} 个知识库）` : ''}`,
        timestamp,
      }
    } catch (e) {
      return { success: false, message: `连接失败：${(e as Error)?.message ?? e}`, timestamp }
    }
  }

  // ----- 内部：认证与请求 -----

  private async getPassword(source: KnowledgeSource): Promise<string> {
    const password = await this.resolveCredential?.(source)
    if (!password) throw new Error('凭据为空或解密失败，请在知识源设置中重新填写密码')
    return password
  }

  private baseUrl(source: KnowledgeSource): string {
    const base = source.baseUrl?.trim().replace(/\/+$/, '')
    if (!base) throw new Error('未填写服务地址（baseUrl）')
    return base
  }

  /** 公网 HTTP 只提交密文。局域网与 HTTPS 保留旧版的公钥兼容逻辑。 */
  private async login(source: KnowledgeSource, username: string, password: string): Promise<string> {
    const base = this.baseUrl(source)
    let wirePassword: string | undefined
    try {
      const res = await this.fetchFn(`${base}/api/v1/user/public_key`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (res.ok) {
        const env = (await res.json()) as BishengEnvelope<{ public_key?: string }>
        const pem = env?.data?.public_key
        if (env?.status_code === 200 && typeof pem === 'string' && pem) {
          wirePassword = this.requireRsa ? encryptPublicLogin(pem, password) : rsaEncryptPassword(pem, password)
        }
      }
    } catch {
      // 公钥缺失、无效、网络异常和密码超长统一按下方策略处理。
    }
    if (!wirePassword) {
      if (this.requireRsa) throw new Error('公网 HTTP 连接需要有效的 RSA 公钥，已停止登录')
      wirePassword = password
    }

    const res = await this.fetchFn(`${base}/api/v1/user/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_name: username, password: wirePassword }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`登录请求失败（HTTP ${res.status}）：${text.slice(0, 200)}`)
    const env = JSON.parse(text) as BishengEnvelope<{ access_token?: string }>
    if (env?.status_code !== 200 || !env?.data?.access_token) {
      throw new Error(`登录失败：${env?.status_message || '响应中未包含 access_token'}`)
    }
    return env.data.access_token
  }

  /** 取有效 token：优先使用当前调用的缓存（指纹匹配），否则重新登录 */
  private async ensureToken(source: KnowledgeSource): Promise<string> {
    const username = source.username?.trim()
    if (!username) throw new Error('未填写用户名')
    const password = await this.getPassword(source)
    const fingerprint = credentialFingerprint(username, password)
    const cached = this.tokenCache.get(source.id)
    if (cached && cached.fingerprint === fingerprint) return cached.token
    const token = await this.login(source, username, password)
    this.tokenCache.set(source.id, { fingerprint, token })
    return token
  }

  /**
   * 认证请求：统一包裹解析 + 401 重登一次重试。
   * 成功返回包裹内 data；业务码非 200 或 HTTP 非 ok 均抛错（错误信息带服务端原文）。
   */
  private async request<T>(
    source: KnowledgeSource,
    path: string,
    query?: Record<string, string>,
    retried = false,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl(source)}${path}`)
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v)

    return this.authenticatedRequest<T>(source, url.toString(), undefined, retried)
  }

  /** 带双认证头的统一请求；401 时刷新登录态并仅重试一次。 */
  private async authenticatedRequest<T>(
    source: KnowledgeSource,
    url: string,
    init: RequestInit = {},
    retried = false,
  ): Promise<T> {
    const token = await this.ensureToken(source)
    const extraHeaders = (init.headers ?? {}) as Record<string, string>

    let res: Response
    try {
      res = await this.fetchFn(url, {
        ...init,
        headers: {
          ...extraHeaders,
          // 两种认证头都带：cookie 兼容 main 分支端点依赖，Bearer 兼容旧版本/中间件（头注释第 3 条）
          Authorization: `Bearer ${token}`,
          Cookie: `access_token_cookie=${token}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (e) {
      throw new Error(`无法连接 RAG 服务（${this.baseUrl(source)}）：${(e as Error)?.message ?? e}`)
    }

    if (res.status === 401) {
      if (retried || (init.method && init.method !== 'GET')) throw new Error('认证失败（401）：登录态已失效，重新登录后仍被拒绝')
      this.tokenCache.delete(source.id)
      return this.authenticatedRequest<T>(source, url, init, true)
    }

    const text = await res.text()
    if (!res.ok) throw new Error(`请求失败（HTTP ${res.status}）：${text.slice(0, 200)}`)

    let env: BishengEnvelope<T>
    try {
      env = JSON.parse(text) as BishengEnvelope<T>
    } catch {
      throw new Error(`响应不是合法 JSON：${text.slice(0, 120)}`)
    }
    if (env?.status_code !== 200) {
      throw new Error(env?.status_message || `业务错误（status_code=${env?.status_code}）`)
    }
    return (env.data ?? ({} as T)) as T
  }

  /** doc 节点 id ⇄ { knowledgeId, fileId }（id 形如 "12:345"） */
  private parseDocId(docId: string): { knowledgeId: string; fileId: string } | null {
    const m = /^(\d+):(\d+)$/.exec(docId)
    const [, knowledgeId, fileId] = m ?? []
    return knowledgeId && fileId ? { knowledgeId, fileId } : null
  }
}
