// OLume 02ff675e086f95a66136e1ff58354c8422b788c7 · apps/electron/scripts/__tests__/bisheng-rest.test.ts。
// 工作进程的写入使用用户选择的文件字节，见 ../operations.test.ts 与 ../workbench.mjs。
/**
 * BishengRestAdapter 单元测试（bun test）
 *
 * 全程 mock：fetchFn 注入本地假实现（不发任何真实网络请求）；
 * 凭据经 resolveCredential 构造参数注入（适配器对 knowledge-source-store 是动态
 * import，注入后测试全程不加载 store / electron）。
 * 覆盖：登录换 token（明文/RSA 两条路径）、双认证头、统一包裹解析、
 * 401 重登重试、树四方法字段映射、testConnection 成败两路。
 */
import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import type { KnowledgeSource } from '../../node/types.ts'

import { BishengRestAdapter } from '../../node/bisheng.ts'

// ===== 测试基建 =====

/** 伪造的最小 Response（适配器只用 ok/status/text/json） */
function makeResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => JSON.parse(text),
  } as unknown as Response
}

/** 统一响应包裹（按核实结论：{ status_code, status_message, data }） */
function envelope(data: unknown, code = 200, message = 'SUCCESS') {
  return { status_code: code, status_message: message, data }
}

interface CapturedRequest {
  url: string
  method: string
  headers: Record<string, string>
  body?: unknown
  rawBody?: BodyInit | null
}

type Handler = (req: CapturedRequest) => Response | undefined

/** 构造可记录的 fetch：handlers 按注册顺序首个命中生效；未命中抛错（防真实外呼） */
function makeFetch(...handlers: Handler[]) {
  const requests: CapturedRequest[] = []
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    const req: CapturedRequest = {
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      rawBody: init?.body,
    }
    requests.push(req)
    for (const h of handlers) {
      const res = h(req)
      if (res) return res
    }
    throw new Error(`测试未拦截的请求（禁止真实外呼）：${req.method} ${url}`)
  }
  return { fetchFn, requests }
}

const TEST_PASSWORD = '明文密码-123'

function makeSource(id: string): KnowledgeSource {
  return {
    id,
    name: `测试源 ${id}`,
    type: 'bisheng',
    baseUrl: 'http://bisheng.test:3001',
    authMode: 'jwt',
    username: 'admin',
    encryptedCredential: 'unused-in-tests',
    enabled: true,
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-01T00:00:00Z',
  }
}

function makeAdapter(fetchFn: (url: string, init?: RequestInit) => Promise<Response>) {
  return new BishengRestAdapter({ fetchFn, resolveCredential: () => TEST_PASSWORD })
}

/** 默认放行 public_key 404（走明文登录）+ login 返回固定 token */
function authHandlers(token: string): Handler[] {
  return [
    (req) => (req.url.endsWith('/api/v1/user/public_key') ? makeResponse(404, {}) : undefined),
    (req) =>
      req.url.endsWith('/api/v1/user/login') && req.method === 'POST'
        ? makeResponse(200, envelope({ access_token: token }))
        : undefined,
  ]
}

// ===== 登录与认证 =====

describe('登录换 token', () => {
  test('public_key 不可用时按明文登录，业务请求同时携带 Bearer 与 Cookie', async () => {
    const { fetchFn, requests } = makeFetch(
      ...authHandlers('jwt-token-1'),
      (req) =>
        req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')
          ? makeResponse(200, envelope({ data: [], has_more: false, next_cursor: null }))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    const bases = await adapter.listBases(makeSource('src-auth-1'))
    expect(bases).toEqual([])

    const loginReq = requests.find((r) => r.url.endsWith('/api/v1/user/login'))
    expect(loginReq?.body).toEqual({ user_name: 'admin', password: TEST_PASSWORD })

    const bizReq = requests.find((r) => r.url.includes('/api/v1/knowledge?'))
    expect(bizReq?.headers.Authorization).toBe('Bearer jwt-token-1')
    expect(bizReq?.headers.Cookie).toBe('access_token_cookie=jwt-token-1')
  })

  test('服务端下发 RSA 公钥时用公钥加密密码（512 位 PKCS#1 往返验证）', async () => {
    // 与 Bisheng 服务端同参数：rsa.newkeys(512) → PKCS#1 PEM
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 512,
      publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    })
    const { fetchFn, requests } = makeFetch(
      (req) =>
        req.url.endsWith('/api/v1/user/public_key')
          ? makeResponse(200, envelope({ public_key: publicKey }))
          : undefined,
      (req) =>
        req.url.endsWith('/api/v1/user/login') && req.method === 'POST'
          ? makeResponse(200, envelope({ access_token: 'jwt-rsa' }))
          : undefined,
      (req) =>
        req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')
          ? makeResponse(200, envelope({ data: [], has_more: false }))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    await adapter.listBases(makeSource('src-auth-rsa'))

    const loginReq = requests.find((r) => r.url.endsWith('/api/v1/user/login'))
    const wirePassword = (loginReq?.body as { password: string }).password
    expect(wirePassword).not.toBe(TEST_PASSWORD)

    // 用私钥解密回来，验证加密实现正确（PKCS#1 v1.5：0x00 0x02 PS 0x00 M）
    const der = Uint8Array.from(atob(privateKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) =>
      c.charCodeAt(0),
    )
    let off = 0
    const readInt = (): bigint => {
      off++ // tag
      let len = der[off++]
      if (len & 0x80) {
        const n = len & 0x7f
        len = 0
        for (let i = 0; i < n; i++) len = (len << 8) | der[off++]
      }
      let v = 0n
      for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(der[off++])
      return v
    }
    off++ // 外层 SEQUENCE tag
    let seqLen = der[off++]
    if (seqLen & 0x80) {
      const n = seqLen & 0x7f
      seqLen = 0
      for (let i = 0; i < n; i++) seqLen = (seqLen << 8) | der[off++]
    }
    readInt() // version
    const n = readInt()
    readInt() // e
    const d = readInt()
    let c = 0n
    for (const b of Uint8Array.from(atob(wirePassword), (ch) => ch.charCodeAt(0))) c = (c << 8n) | BigInt(b)
    let m = 1n
    let base = c % n
    let exp = d
    while (exp > 0n) {
      if (exp & 1n) m = (m * base) % n
      base = (base * base) % n
      exp >>= 1n
    }
    const em: number[] = []
    while (m > 0n) {
      em.unshift(Number(m & 0xffn))
      m >>= 8n
    }
    const zeroSep = em.indexOf(0, 2)
    const plain = new TextDecoder().decode(new Uint8Array(em.slice(zeroSep + 1)))
    expect(plain).toBe(TEST_PASSWORD)
  })

  test('登录业务失败（包裹码非 200）抛出服务端原文', async () => {
    const { fetchFn } = makeFetch(
      (req) => (req.url.endsWith('/api/v1/user/public_key') ? makeResponse(404, {}) : undefined),
      (req) =>
        req.url.endsWith('/api/v1/user/login') && req.method === 'POST'
          ? makeResponse(200, envelope(null, 10602, '账号或密码错误'))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    await expect(adapter.listBases(makeSource('src-auth-bad'))).rejects.toThrow('账号或密码错误')
  })
})

describe('401 重登重试', () => {
  test('首个业务请求 401 → 重新登录一次并重试成功', async () => {
    let loginCount = 0
    let knowledgeCalls = 0
    const { fetchFn, requests } = makeFetch(
      (req) => (req.url.endsWith('/api/v1/user/public_key') ? makeResponse(404, {}) : undefined),
      (req) => {
        if (req.url.endsWith('/api/v1/user/login') && req.method === 'POST') {
          loginCount++
          return makeResponse(200, envelope({ access_token: `jwt-${loginCount}` }))
        }
        return undefined
      },
      (req) => {
        if (req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')) {
          knowledgeCalls++
          // 第一次（旧 token）401，重试（新 token）放行
          if (req.headers.Authorization === 'Bearer jwt-1') return makeResponse(401, { detail: 'token expired' })
          return makeResponse(
            200,
            envelope({
              data: [{ id: 3, name: '物资采购知识库', description: '采购制度与流程', update_time: '2026-07-10 08:00:00' }],
              has_more: false,
              next_cursor: null,
            }),
          )
        }
        return undefined
      },
    )
    const adapter = makeAdapter(fetchFn)
    const bases = await adapter.listBases(makeSource('src-retry-1'))
    expect(loginCount).toBe(2)
    expect(knowledgeCalls).toBe(2)
    expect(bases).toHaveLength(1)
    expect(bases[0]).toMatchObject({ id: '3', kind: 'base', title: '物资采购知识库', hasChildren: true })
  })

  test('重登后仍 401 → 抛认证失败，不再无限重试', async () => {
    let loginCount = 0
    const { fetchFn } = makeFetch(
      (req) => (req.url.endsWith('/api/v1/user/public_key') ? makeResponse(404, {}) : undefined),
      (req) => {
        if (req.url.endsWith('/api/v1/user/login') && req.method === 'POST') {
          loginCount++
          return makeResponse(200, envelope({ access_token: `jwt-${loginCount}` }))
        }
        return undefined
      },
      (req) =>
        req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')
          ? makeResponse(401, { detail: 'unauthorized' })
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    await expect(adapter.listBases(makeSource('src-retry-2'))).rejects.toThrow('认证失败（401）')
    expect(loginCount).toBe(2)
  })
})

// ===== 树方法映射 =====

describe('listBases', () => {
  test('游标分页翻页 + 字段映射', async () => {
    const { fetchFn, requests } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) => {
        if (!req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')) return undefined
        const url = new URL(req.url)
        if (url.searchParams.get('cursor') === 'cursor-2') {
          return makeResponse(
            200,
            envelope({
              data: [{ id: 2, name: '设备技术文档', description: '', update_time: '2026-07-09 10:00:00' }],
              has_more: false,
              next_cursor: null,
            }),
          )
        }
        return makeResponse(
          200,
          envelope({
            data: [{ id: 1, name: '物资采购知识库', description: '采购制度与供应商管理', update_time: '2026-07-11 09:30:00' }],
            has_more: true,
            next_cursor: 'cursor-2',
          }),
        )
      },
    )
    const adapter = makeAdapter(fetchFn)
    const bases = await adapter.listBases(makeSource('src-bases-1'))
    expect(bases).toHaveLength(2)
    expect(bases[0]).toMatchObject({
      id: '1',
      sourceId: 'src-bases-1',
      kind: 'base',
      title: '物资采购知识库',
      hasChildren: true,
      updatedAt: '2026-07-11 09:30:00',
    })
    expect(bases[0].meta?.description).toBe('采购制度与供应商管理')
    expect(bases[1]).toMatchObject({ id: '2', title: '设备技术文档' })
    const knowledgeReqs = requests.filter((r) => r.url.includes('/api/v1/knowledge?'))
    expect(knowledgeReqs).toHaveLength(2)
    expect(knowledgeReqs[1].url).toContain('cursor=cursor-2')
  })
})

describe('listChildren', () => {
  test('parentId 为空 → 等同 listBases', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) =>
        req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')
          ? makeResponse(
              200,
              envelope({ data: [{ id: 9, name: '知识库甲' }], has_more: false, next_cursor: null }),
            )
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    const nodes = await adapter.listChildren(makeSource('src-children-0'))
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ id: '9', kind: 'base' })
  })

  test('知识库 → 文件分页映射（page_num 递增直至 total）', async () => {
    const { fetchFn, requests } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) => {
        if (!req.url.includes('/api/v1/knowledge/file_list/7?')) return undefined
        const pageNum = new URL(req.url).searchParams.get('page_num')
        if (pageNum === '1') {
          return makeResponse(
            200,
            envelope({
              data: [
                { id: 101, file_name: '采购管理办法.docx', status: 2, file_size: 20480, update_time: '2026-07-10 08:00:00' },
                { id: 102, file_name: '供应商准入流程.pdf', status: 1, file_size: 1024, update_time: '2026-07-10 09:00:00' },
              ],
              total: 3,
              writeable: false,
            }),
          )
        }
        return makeResponse(
          200,
          envelope({
            data: [{ id: 103, file_name: '合同模板汇编.docx', status: 3, file_size: 512, update_time: '2026-07-11 08:00:00' }],
            total: 3,
            writeable: false,
          }),
        )
      },
    )
    const adapter = makeAdapter(fetchFn)
    const nodes = await adapter.listChildren(makeSource('src-children-1'), '7')
    expect(nodes).toHaveLength(3)
    expect(nodes[0]).toMatchObject({
      id: '7:101',
      kind: 'doc',
      title: '采购管理办法.docx',
      parentId: '7',
      hasChildren: false,
    })
    expect(nodes[0].meta).toMatchObject({ status: 'parsed', fileStatus: 2, statusText: '解析成功' })
    expect(nodes[1].meta).toMatchObject({ status: 'parsing', statusText: '解析中' })
    expect(nodes[2].meta).toMatchObject({ status: 'failed', statusText: '解析失败' })
    const fileReqs = requests.filter((r) => r.url.includes('/file_list/7?'))
    expect(fileReqs.map((r) => new URL(r.url).searchParams.get('page_num'))).toEqual(['1', '2'])
  })

  test('doc 节点无子树（分块走 listChunks）', async () => {
    const { fetchFn } = makeFetch(...authHandlers('jwt-t'))
    const adapter = makeAdapter(fetchFn)
    expect(await adapter.listChildren(makeSource('src-children-2'), '7:101')).toEqual([])
  })
})

describe('getDocDetail', () => {
  test('属性、标签和状态映射，预览地址仅在点击时请求', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) => {
        if (req.url.includes('/api/v1/knowledge/file_list/7?')) {
          expect(new URL(req.url).searchParams.get('file_ids')).toBe('101')
          return makeResponse(
            200,
            envelope({
              data: [
                {
                  id: 101,
                  file_name: '物资编码规则 v3.docx',
                  status: 2,
                  file_size: 15360,
                  parse_type: 'local',
                  user_name: '张三',
                  updater_name: '李四',
                  create_time: '2026-07-01 10:00:00',
                  update_time: '2026-07-12 10:00:00',
                  remark: '编码规则正式版',
                  abstract: '规定物资编码的分段结构与审核要点',
                  user_metadata: { 密级: '内部', 责任人: '王五' },
                  tags: [{ id: 1, name: '编码' }, '制度'],
                },
              ],
              total: 1,
              writeable: false,
            }),
          )
        }
        if (req.url.includes('/api/v1/knowledge/file_share?')) {
          expect(new URL(req.url).searchParams.get('file_id')).toBe('101')
          return makeResponse(200, envelope({ original_url: 'http://minio.internal/x.docx', preview_url: '/res/preview/101' }))
        }
        return undefined
      },
    )
    const adapter = makeAdapter(fetchFn)
    const detail = await adapter.getDocDetail(makeSource('src-detail-1'), '7:101')
    expect(detail).toMatchObject({
      id: '7:101',
      sourceId: 'src-detail-1',
      title: '物资编码规则 v3.docx',
      status: 'parsed',
      updatedAt: '2026-07-12 10:00:00',
    })
    expect(detail.previewUrl).toBeUndefined()
    expect(await adapter.getPreviewUrl(makeSource('src-detail-1'), '7:101')).toBe('/res/preview/101')
    expect(detail.tags).toEqual(['编码', '制度'])
    const byKey = Object.fromEntries(detail.attrs.map((a) => [a.key, a]))
    expect(byKey.status?.value).toBe('解析成功')
    expect(byKey.file_size?.value).toBe('15.0 KB')
    expect(byKey.uploader?.value).toBe('张三')
    expect(byKey['meta_密级']).toMatchObject({ label: '密级', value: '内部', group: '自定义元数据' })
    expect(byKey['meta_责任人']?.group).toBe('自定义元数据')
  })

  test('file_share 失败不阻断详情（previewUrl 省略）', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) => {
        if (req.url.includes('/api/v1/knowledge/file_list/7?')) {
          return makeResponse(200, envelope({ data: [{ id: 101, file_name: 'a.docx', status: 5 }], total: 1 }))
        }
        if (req.url.includes('/api/v1/knowledge/file_share?')) {
          return makeResponse(500, { detail: 'minio down' })
        }
        return undefined
      },
    )
    const adapter = makeAdapter(fetchFn)
    const detail = await adapter.getDocDetail(makeSource('src-detail-2'), '7:101')
    expect(detail.previewUrl).toBeUndefined()
    expect(detail.status).toBe('parsing')
  })

  test('文档不存在 → 抛错', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) =>
        req.url.includes('/api/v1/knowledge/file_list/7?')
          ? makeResponse(200, envelope({ data: [], total: 0 }))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    await expect(adapter.getDocDetail(makeSource('src-detail-3'), '7:999')).rejects.toThrow('不存在')
  })
})

describe('listChunks', () => {
  const chunk = (idx: number, text: string) => ({
    text,
    parse_type: 'local',
    metadata: { document_id: 101, document_name: 'a.docx', chunk_index: idx },
  })

  test('分页与 nextCursor（按 total 推算）+ chunk_index 映射', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) => {
        if (!req.url.includes('/api/v1/knowledge/chunk?')) return undefined
        const url = new URL(req.url)
        expect(url.searchParams.get('knowledge_id')).toBe('7')
        expect(url.searchParams.get('file_ids')).toBe('101')
        const page = url.searchParams.get('page')
        if (page === '1') {
          return makeResponse(200, envelope({ data: [chunk(0, '第一章 总则'), chunk(1, '第二章 编码结构')], total: 25 }))
        }
        return makeResponse(200, envelope({ data: [chunk(20, '第二十一章 附则')], total: 25 }))
      },
    )
    const adapter = makeAdapter(fetchFn)
    const page1 = await adapter.listChunks(makeSource('src-chunks-1'), '7:101')
    expect(page1.items).toHaveLength(2)
    expect(page1.items[0]).toMatchObject({ id: '7:101#0', docId: '7:101', index: 0, text: '第一章 总则' })
    expect(page1.nextCursor).toBe('2') // 1*20 < 25

    const page2 = await adapter.listChunks(makeSource('src-chunks-1'), '7:101', page1.nextCursor)
    expect(page2.items[0]).toMatchObject({ index: 20, text: '第二十一章 附则' })
    expect(page2.nextCursor).toBeUndefined() // 2*20 >= 25
  })

  test('业务包裹码非 200 → 抛服务端原文', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) =>
        req.url.includes('/api/v1/knowledge/chunk?')
          ? makeResponse(200, envelope(null, 500, '分块索引读取失败'))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    await expect(adapter.listChunks(makeSource('src-chunks-2'), '7:101')).rejects.toThrow('分块索引读取失败')
  })
})

describe('search', () => {
  test('同时检索文件名与分块正文，并按文档去重为可引用结果', async () => {
    const { fetchFn, requests } = makeFetch(
      ...authHandlers('jwt-search'),
      (req) =>
        req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')
          ? makeResponse(200, envelope({
              data: [{ id: 7, name: '采购制度库' }],
              has_more: false,
              next_cursor: null,
            }))
          : undefined,
      (req) =>
        req.url.includes('/api/v1/knowledge/file_list/7?')
          ? makeResponse(200, envelope({
              data: [{ id: 101, file_name: '采购管理办法.docx', abstract: '集团采购制度摘要' }],
              total: 1,
            }))
          : undefined,
      (req) =>
        req.url.includes('/api/v1/knowledge/chunk?')
          ? makeResponse(200, envelope({
              data: [
                { text: '采购项目应履行审批程序。', metadata: { document_id: 101, document_name: '采购管理办法.docx' } },
                { text: '供应商准入需要完成资质审查。', metadata: { document_id: 102, document_name: '供应商准入细则.pdf' } },
              ],
              total: 2,
            }))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    const results = await adapter.search(makeSource('src-search'), '采购', 10)

    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      sourceId: 'src-search',
      sourceName: '测试源 src-search',
      nodeId: '7:101',
      title: '采购管理办法.docx',
      path: '采购制度库',
      excerpt: '采购项目应履行审批程序。',
    })
    expect(results[1]).toMatchObject({
      nodeId: '7:102',
      title: '供应商准入细则.pdf',
      excerpt: '供应商准入需要完成资质审查。',
    })
    const fileRequest = requests.find((req) => req.url.includes('/file_list/7?'))
    expect(new URL(fileRequest!.url).searchParams.get('file_name')).toBe('采购')
    const chunkRequest = requests.find((req) => req.url.includes('/knowledge/chunk?'))
    expect(new URL(chunkRequest!.url).searchParams.get('keyword')).toBe('采购')
  })

  test('标题命中占满配额时，仍优先返回后续知识库的正文命中', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-content-first'),
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === '/api/v1/knowledge') {
          const data = [1, 2, 3, 4, 5].map((id) => ({ id, name: `制度库 ${id}` }))
          return makeResponse(200, envelope({ data, has_more: false }))
        }
        if (url.pathname.startsWith('/api/v1/knowledge/file_list/')) {
          return makeResponse(200, envelope({ data: [{ id: 1, file_name: '巡检日程.docx' }] }))
        }
        if (url.pathname === '/api/v1/knowledge/chunk') {
          const data = url.searchParams.get('knowledge_id') === '5'
            ? [{ text: '巡检频次由安全规程规定。', metadata: { document_id: 42, document_name: '安全规程.pdf' } }]
            : []
          return makeResponse(200, envelope({ data }))
        }
        return undefined
      },
    )
    const results = await makeAdapter(fetchFn).search(makeSource('src-content-first'), '巡检', 1)

    expect(results).toEqual([expect.objectContaining({ nodeId: '5:42', excerpt: '巡检频次由安全规程规定。' })])
  })

  test('区分检索失败和确实没有匹配结果，也保留可用端点的结果', async () => {
    const listBases: Handler = (req) => new URL(req.url).pathname === '/api/v1/knowledge'
      ? makeResponse(200, envelope({ data: [{ id: 7, name: '制度库' }], has_more: false }))
      : undefined
    const emptyResult = makeResponse(200, envelope({ data: [] }))
    const unavailable = makeResponse(503, '检索服务暂不可用')
    const byEndpoints = (files: Response, chunks: Response) => makeFetch(
      ...authHandlers('jwt-search-status'),
      listBases,
      (req) => req.url.includes('/file_list/7?') ? files : undefined,
      (req) => req.url.includes('/chunk?') ? chunks : undefined,
    ).fetchFn

    const empty = makeAdapter(byEndpoints(emptyResult, emptyResult))
    await expect(empty.search(makeSource('src-empty'), '巡检')).resolves.toEqual([])

    const failed = makeAdapter(byEndpoints(emptyResult, unavailable))
    await expect(failed.search(makeSource('src-failed'), '巡检')).rejects.toThrow('知识库检索未完成')

    const fileMatch = makeResponse(200, envelope({ data: [{ id: 1, file_name: '巡检日程.docx' }] }))
    const partial = makeAdapter(byEndpoints(fileMatch, unavailable))
    await expect(partial.search(makeSource('src-partial'), '巡检')).resolves.toEqual([
      expect.objectContaining({ nodeId: '7:1' }),
    ])
  })
})

// ===== 新增文档（第一阶段：只新增、不覆盖） =====

describe('testConnection', () => {
  test('登录 + 知识库列表探测成功', async () => {
    const { fetchFn } = makeFetch(
      ...authHandlers('jwt-t'),
      (req) =>
        req.url.startsWith('http://bisheng.test:3001/api/v1/knowledge?')
          ? makeResponse(200, envelope({ data: [{ id: 1, name: '物资采购知识库' }], has_more: false }))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    const result = await adapter.testConnection(makeSource('src-test-1'))
    expect(result.success).toBe(true)
    expect(result.message).toContain('连接成功')
    expect(result.timestamp).toBeTruthy()
  })

  test('登录失败 → success=false 且不抛错', async () => {
    const { fetchFn } = makeFetch(
      (req) => (req.url.endsWith('/api/v1/user/public_key') ? makeResponse(404, {}) : undefined),
      (req) =>
        req.url.endsWith('/api/v1/user/login') && req.method === 'POST'
          ? makeResponse(200, envelope(null, 10602, '账号或密码错误'))
          : undefined,
    )
    const adapter = makeAdapter(fetchFn)
    const result = await adapter.testConnection(makeSource('src-test-2'))
    expect(result.success).toBe(false)
    expect(result.message).toContain('账号或密码错误')
  })

  test('网络不可达 → success=false 报连接失败', async () => {
    const fetchFn = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    const adapter = makeAdapter(fetchFn as never)
    const result = await adapter.testConnection(makeSource('src-test-3'))
    expect(result.success).toBe(false)
    expect(result.message).toMatch(/连接失败|无法连接/)
  })

  test('缺用户名 → 直接失败提示', async () => {
    const adapter = makeAdapter(async () => {
      throw new Error('不应发起请求')
    })
    const result = await adapter.testConnection({ ...makeSource('src-test-4'), username: '' })
    expect(result.success).toBe(false)
    expect(result.message).toContain('用户名')
  })
})
