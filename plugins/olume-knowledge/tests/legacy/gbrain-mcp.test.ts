// OLume 02ff675e086f95a66136e1ff58354c8422b788c7 · apps/electron/scripts/__tests__/gbrain-mcp.test.ts。
// 工作进程的写入使用用户选择的文件字节，见 ../operations.test.ts 与 ../workbench.mjs。
/**
 * GBrainMcpAdapter 单元测试（bun test）
 *
 * 全程 mock：客户端工厂注入 fake（不发任何真实网络请求）；
 * 凭据经 resolveCredential 构造参数注入（适配器对 knowledge-source-store 是动态
 * import，注入后测试全程不加载 store / electron）。
 * 覆盖：凭据/端点/请求头、错误封装解析、tree 聚合映射、graph 三方法映射、testConnection 握手。
 */
import { afterEach, describe, expect, test } from 'bun:test'
import type { KnowledgeSource } from '../../node/types.ts'

import {
  GBrainMcpAdapter,
  type GBrainClientFactory,
  type GBrainMcpClientLike,
} from '../../node/gbrain.ts'

// ===== 测试基建 =====

interface CapturedCall {
  name: string
  arguments?: Record<string, unknown>
}

interface FakeClient extends GBrainMcpClientLike {
  calls: CapturedCall[]
  closed: boolean
}

type ToolHandler = (args: Record<string, unknown>) => unknown

interface FakeToolError {
  error: string
  message: string
}

function toolError(error: string, message: string): FakeToolError {
  return { error, message }
}

/** 构造 fake MCP 客户端：handlers 返回的对象会按 dispatch.ts 封装成 text JSON；isError 仿真错误封装 */
function makeFactory(
  handlers: Record<string, ToolHandler>,
  opts?: { failConnect?: Error },
): { factory: GBrainClientFactory; clients: FakeClient[]; endpoints: string[]; headersList: Record<string, string>[] } {
  const clients: FakeClient[] = []
  const endpoints: string[] = []
  const headersList: Record<string, string>[] = []
  const factory: GBrainClientFactory = async (endpoint, headers) => {
    endpoints.push(endpoint)
    headersList.push(headers)
    if (opts?.failConnect) throw opts.failConnect
    const client: FakeClient = {
      calls: [],
      closed: false,
      async callTool(params) {
        client.calls.push(params)
        const handler = handlers[params.name]
        if (!handler) {
          return {
            content: [
              { type: 'text', text: JSON.stringify({ error: 'unknown_tool', message: `Unknown tool: ${params.name}` }) },
            ],
            isError: true,
          }
        }
        const result = handler(params.arguments ?? {})
        if (result instanceof Error) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'internal_error', message: result.message }) }],
            isError: true,
          }
        }
        if (
          result
          && typeof result === 'object'
          && typeof (result as Partial<FakeToolError>).error === 'string'
          && typeof (result as Partial<FakeToolError>).message === 'string'
        ) {
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            isError: true,
          }
        }
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      },
      async close() {
        client.closed = true
      },
    }
    clients.push(client)
    return client
  }
  return { factory, clients, endpoints, headersList }
}

const source: KnowledgeSource = {
  id: 'src-gbrain-1',
  name: '公司知识图谱',
  type: 'gbrain',
  baseUrl: 'http://gbrain.test:3131/', // 故意带尾斜杠，验证端点拼接
  authMode: 'bearer',
  encryptedCredential: 'enc-x',
  enabled: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const demoPages = [
  { slug: 'companies/shaanxi-wuzi', type: 'company', title: '陕西煤业化工物资集团', updated_at: '2026-06-01T00:00:00Z' },
  { slug: 'companies/supplier-a', type: 'company', title: '供应商A', updated_at: '2026-06-02T00:00:00Z' },
  { slug: 'people/zhangsan', type: 'person', title: '张三', updated_at: '2026-06-03T00:00:00Z' },
  { slug: 'concepts/jizhong-caigou', type: 'concept', title: '集中采购', updated_at: '2026-06-04T00:00:00Z' },
  { slug: 'concepts/kuangjia-xieyi', type: 'concept', title: '框架协议', updated_at: '2026-06-05T00:00:00Z' },
  { slug: 'concepts/wuzi-bianma/guize-v1', type: 'concept', title: '编码规则v1', updated_at: '2026-06-06T00:00:00Z' },
]

let adapters: GBrainMcpAdapter[] = []
function makeAdapter(factory: GBrainClientFactory, resolveCredential?: (s: KnowledgeSource) => string): GBrainMcpAdapter {
  // 凭据一律经构造参数注入，不走真实 safeStorage 解密链
  const a = new GBrainMcpAdapter({ clientFactory: factory, resolveCredential: resolveCredential ?? (() => 'mock-token') })
  adapters.push(a)
  return a
}

afterEach(async () => {
  for (const a of adapters) await a.dispose()
  adapters = []
})

// ===== 连接与封装 =====

describe('连接与封装', () => {
  test('端点拼接去尾斜杠并加 /mcp，请求头带 Bearer 凭据', async () => {
    const { factory, endpoints, headersList } = makeFactory({ list_pages: () => [] })
    const adapter = makeAdapter(factory)
    await adapter.listBases(source)
    expect(endpoints[0]).toBe('http://gbrain.test:3131/mcp')
    expect(headersList[0]).toEqual({ Authorization: 'Bearer mock-token' })
  })

  test('同一知识源只握手一次（客户端复用）', async () => {
    const { factory, clients } = makeFactory({ list_pages: () => [] })
    const adapter = makeAdapter(factory)
    await adapter.listBases(source)
    await adapter.listBases(source)
    expect(clients.length).toBe(1)
  })

  test('isError 封装抛出服务端 message', async () => {
    const { factory } = makeFactory({
      get_page: () => new Error('Page not found: people/nobody'),
    })
    const adapter = makeAdapter(factory)
    await expect(adapter.getDocDetail(source, 'people/nobody')).rejects.toThrow('Page not found: people/nobody')
  })

  test('凭据为空时给出中文提示且不发请求', async () => {
    const { factory, clients } = makeFactory({})
    const adapter = makeAdapter(factory, () => '')
    await expect(adapter.listBases(source)).rejects.toThrow('凭据为空')
    expect(clients.length).toBe(0)
  })

  test('传输层异常后清除客户端缓存，下次重建连接', async () => {
    let listCalls = 0
    const { factory, clients } = makeFactory({
      list_pages: () => {
        listCalls += 1
        if (listCalls === 1) throw new Error('socket hang up') // callTool 本身 reject
        return []
      },
    })
    const adapter = makeAdapter(factory)
    await expect(adapter.listBases(source)).rejects.toThrow('socket hang up')
    await adapter.listBases(source) // 第二次成功 → 说明重新建了客户端
    expect(clients.length).toBe(2)
  })
})

// ===== tree 能力 =====

describe('tree：slug 前缀聚合', () => {
  const treeHandlers: Record<string, ToolHandler> = {
    list_pages: () => demoPages,
    get_page: (args) => ({
      slug: args.slug,
      type: 'person',
      title: '张三',
      compiled_truth: '张三是采购经理。\n\n负责框架协议谈判。\n\n对接供应商A。',
      frontmatter: { type: 'person', tags: ['采购'], 密级: '内部' },
      created_at: '2026-01-10T00:00:00Z',
      updated_at: '2026-06-03T00:00:00Z',
      tags: ['采购'],
    }),
  }

  test('listBases 按一级 slug 段聚合并带 pageCount', async () => {
    const { factory } = makeFactory(treeHandlers)
    const adapter = makeAdapter(factory)
    const bases = await adapter.listBases(source)
    expect(bases.map((b) => [b.id, b.kind, b.title, b.meta?.pageCount])).toEqual([
      ['base:companies', 'base', 'companies', 2],
      ['base:concepts', 'base', 'concepts', 3],
      ['base:people', 'base', 'people', 1],
    ])
    expect(bases.every((b) => b.hasChildren)).toBe(true)
  })

  test('listBases 对超过100页的数据源使用 updated_after 分批拉取', async () => {
    const manyPages = Array.from({ length: 150 }, (_, index) => ({
      slug: index < 125 ? `notes/page-${String(index).padStart(3, '0')}` : `risks/risk-${String(index).padStart(3, '0')}`,
      type: index < 125 ? 'note' : 'risk',
      title: `页面${index + 1}`,
      updated_at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }))
    const { factory, clients } = makeFactory({
      list_pages: (args) => {
        const updatedAfter = typeof args.updated_after === 'string' ? args.updated_after : undefined
        const limit = typeof args.limit === 'number' ? args.limit : 50
        return manyPages
          .filter((page) => !updatedAfter || page.updated_at > updatedAfter)
          .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
          .slice(0, limit)
      },
    })
    const adapter = makeAdapter(factory)

    const bases = await adapter.listBases(source)

    expect(bases.map((base) => [base.id, base.meta?.pageCount])).toEqual([
      ['base:notes', 125],
      ['base:risks', 25],
    ])
    const listCalls = clients[0].calls.filter((call) => call.name === 'list_pages')
    expect(listCalls.length).toBe(2)
    expect(typeof listCalls[1].arguments?.updated_after).toBe('string')
  })

  test('listChildren 无 parentId 时等同 listBases', async () => {
    const { factory } = makeFactory(treeHandlers)
    const adapter = makeAdapter(factory)
    const roots = await adapter.listChildren(source)
    expect(roots.map((n) => n.id)).toEqual(['base:companies', 'base:concepts', 'base:people'])
  })

  test('listChildren(base:companies) 返回直属 doc', async () => {
    const { factory } = makeFactory(treeHandlers)
    const adapter = makeAdapter(factory)
    const children = await adapter.listChildren(source, 'base:companies')
    // 按标题拼音排序：供应商A（gong）< 陕西煤业化工物资集团（shan）
    expect(children.map((c) => [c.id, c.kind, c.title])).toEqual([
      ['companies/supplier-a', 'doc', '供应商A'],
      ['companies/shaanxi-wuzi', 'doc', '陕西煤业化工物资集团'],
    ])
    expect(children.every((c) => !c.hasChildren)).toBe(true)
  })

  test('listChildren(base:concepts) 深层页面聚成 folder + 直属 doc', async () => {
    const { factory } = makeFactory(treeHandlers)
    const adapter = makeAdapter(factory)
    const children = await adapter.listChildren(source, 'base:concepts')
    expect(children.map((c) => [c.id, c.kind])).toEqual([
      ['folder:concepts/wuzi-bianma', 'folder'],
      ['concepts/jizhong-caigou', 'doc'],
      ['concepts/kuangjia-xieyi', 'doc'],
    ])
    const folder = children[0]
    expect(folder.meta?.pageCount).toBe(1)

    const sub = await adapter.listChildren(source, folder.id)
    expect(sub.map((c) => [c.id, c.kind, c.title])).toEqual([
      ['concepts/wuzi-bianma/guize-v1', 'doc', '编码规则v1'],
    ])
  })

  test('getDocDetail 映射 attrs（基本信息 + frontmatter 分组）、tags、path', async () => {
    const { factory } = makeFactory(treeHandlers)
    const adapter = makeAdapter(factory)
    const detail = await adapter.getDocDetail(source, 'people/zhangsan')
    expect(detail.title).toBe('张三')
    expect(detail.path).toBe('people/zhangsan')
    expect(detail.tags).toEqual(['采购'])
    const byKey = Object.fromEntries(detail.attrs.map((a) => [a.key, a]))
    expect(byKey.type).toMatchObject({ label: '实体类型', value: 'person', group: '基本信息' })
    expect(byKey['fm.密级']).toMatchObject({ value: '内部', group: 'frontmatter' })
    expect(detail.previewUrl).toBeUndefined()
  })

  test('listChunks 按空行切分 Compiled Truth 并支持 cursor 翻页', async () => {
    const { factory } = makeFactory(treeHandlers)
    const adapter = makeAdapter(factory)
    const page1 = await adapter.listChunks(source, 'people/zhangsan')
    expect(page1.items.length).toBe(3)
    expect(page1.items[0]).toMatchObject({ docId: 'people/zhangsan', index: 0, text: '张三是采购经理。' })
    expect(page1.nextCursor).toBeUndefined()
  })

  test('listChunks 超过一页时返回 nextCursor', async () => {
    const many = Array.from({ length: 25 }, (_, i) => `第${i + 1}段。`).join('\n\n')
    const { factory } = makeFactory({
      get_page: (args) => ({ slug: args.slug, type: 'note', title: '长文', compiled_truth: many, tags: [] }),
    })
    const adapter = makeAdapter(factory)
    const p1 = await adapter.listChunks(source, 'notes/long')
    expect(p1.items.length).toBe(20)
    expect(p1.nextCursor).toBe('20')
    const p2 = await adapter.listChunks(source, 'notes/long', p1.nextCursor)
    expect(p2.items.length).toBe(5)
    expect(p2.items[0].index).toBe(20)
    expect(p2.nextCursor).toBeUndefined()
  })
})

// ===== graph 能力 =====

describe('graph：overview / expand / search', () => {
  test('getOverview：节点来自 list_pages，边只保留集内且去重，truncated 标记', async () => {
    const { factory, clients } = makeFactory({
      list_pages: () => demoPages.slice(0, 3), // 只有 companies*2 + people*1
      get_links: (args) => {
        if (args.slug === 'people/zhangsan') {
          return [
            { from_slug: 'people/zhangsan', to_slug: 'companies/shaanxi-wuzi', link_type: 'works_at' },
            { from_slug: 'people/zhangsan', to_slug: 'companies/shaanxi-wuzi', link_type: 'works_at' }, // 重复，应去重
            { from_slug: 'people/zhangsan', to_slug: 'concepts/jizhong-caigou', link_type: 'mentions' }, // 目标不在集内，应丢弃
          ]
        }
        return []
      },
    })
    const adapter = makeAdapter(factory)
    const g = await adapter.getOverview(source, 3)
    expect(g.nodes.length).toBe(3)
    expect(g.nodes.map((n) => [n.id, n.entityType])).toContainEqual(['people/zhangsan', 'person'])
    expect(g.edges).toEqual([
      { id: 'people/zhangsan→companies/shaanxi-wuzi→works_at', source: 'people/zhangsan', target: 'companies/shaanxi-wuzi', type: 'works_at' },
    ])
    expect(g.truncated).toBe(true) // 3 条 == limit，服务端可能还有更多
    // 只对前 30 个节点发 get_links（这里 3 个都发了）
    expect(clients[0].calls.filter((c) => c.name === 'get_links').length).toBe(3)
  })

  test('expand：traverse_graph GraphNode[] 映射为节点与有向边，根节点兜底', async () => {
    const { factory, clients } = makeFactory({
      traverse_graph: (args) => {
        expect(args).toMatchObject({ slug: 'people/zhangsan', depth: 2 })
        return [
          { slug: 'companies/shaanxi-wuzi', title: '陕西煤业化工物资集团', type: 'company', depth: 1, links: [] },
          { slug: 'people/zhangsan', title: '张三', type: 'person', depth: 0, links: [{ to_slug: 'companies/shaanxi-wuzi', link_type: 'works_at' }] },
          { slug: 'companies/shaanxi-wuzi', title: '重复节点', type: 'company', depth: 2, links: [] }, // 应去重
        ]
      },
    })
    const adapter = makeAdapter(factory)
    const g = await adapter.expand(source, 'people/zhangsan', 2)
    expect(g.nodes.length).toBe(2)
    expect(g.nodes.map((n) => n.id)).toEqual(['companies/shaanxi-wuzi', 'people/zhangsan'])
    expect(g.edges).toEqual([
      { id: 'people/zhangsan→companies/shaanxi-wuzi→works_at', source: 'people/zhangsan', target: 'companies/shaanxi-wuzi', type: 'works_at' },
    ])
    // 未传 link_type/direction（服务端据此返回 GraphNode[]）
    const call = clients[0].calls.find((c) => c.name === 'traverse_graph')
    expect(call?.arguments?.link_type).toBeUndefined()
    expect(call?.arguments?.direction).toBeUndefined()
  })

  test('expand：traverse_graph 未含根节点时自动补根', async () => {
    const { factory } = makeFactory({
      traverse_graph: () => [
        { slug: 'companies/supplier-a', title: '供应商A', type: 'company', depth: 1, links: [] },
      ],
    })
    const adapter = makeAdapter(factory)
    const g = await adapter.expand(source, 'companies/shaanxi-wuzi')
    expect(g.nodes[0].id).toBe('companies/shaanxi-wuzi')
    expect(g.nodes.length).toBe(2)
  })

  test('searchNodes：search 结果按 slug 去重并映射 summary', async () => {
    const { factory, clients } = makeFactory({
      search: () => [
        { slug: 'concepts/jizhong-caigou', title: '集中采购', type: 'concept', chunk_text: '集中采购是指……', score: 0.91 },
        { slug: 'concepts/jizhong-caigou', title: '集中采购', type: 'concept', chunk_text: '另一分块……', score: 0.80 },
        { slug: 'companies/shaanxi-wuzi', title: '陕西煤业化工物资集团', type: 'company', chunk_text: '集团实行集中采购。', score: 0.77 },
      ],
    })
    const adapter = makeAdapter(factory)
    const nodes = await adapter.searchNodes(source, '集中采购', 10)
    expect(nodes.length).toBe(2)
    expect(nodes[0]).toMatchObject({
      id: 'concepts/jizhong-caigou',
      label: '集中采购',
      entityType: 'concept',
      summary: '集中采购是指……',
    })
    const call = clients[0].calls.find((c) => c.name === 'search')
    expect(call?.arguments).toMatchObject({ query: '集中采购', limit: 10 })
  })

  test('search：把图谱搜索结果规范化为 Agent 可引用文档', async () => {
    const { factory } = makeFactory({
      search: () => [
        {
          slug: 'concepts/jizhong-caigou',
          title: '集中采购',
          type: 'concept',
          chunk_text: '---\ntype: concept\ntags: [采购模式]\n---\n# 集中采购\n集中采购是集团的基本模式，详见 [[concepts/kuangjia-xieyi|框架协议]]。',
          score: 0.91,
        },
      ],
    })
    const adapter = makeAdapter(factory)
    const results = await adapter.search(source, '集中采购', 5)
    expect(results).toEqual([
      {
        sourceId: source.id,
        sourceName: source.name,
        nodeId: 'concepts/jizhong-caigou',
        title: '集中采购',
        kind: 'doc',
        path: 'concepts/jizhong-caigou',
        excerpt: '集中采购是集团的基本模式，详见 框架协议。',
        score: 0.91,
      },
    ])
  })
})

// ===== 新增文档（第一阶段：只新增、不覆盖） =====

describe('testConnection', () => {
  test('成功：完成握手 + 只读探测后关闭客户端', async () => {
    const { factory, clients, endpoints, headersList } = makeFactory({ list_pages: () => [] })
    const adapter = makeAdapter(factory)
    const result = await adapter.testConnection(source)
    expect(result.success).toBe(true)
    expect(result.message).toContain('连接成功')
    expect(result.timestamp).toBeTruthy()
    expect(endpoints[0]).toBe('http://gbrain.test:3131/mcp')
    expect(headersList[0]).toEqual({ Authorization: 'Bearer mock-token' })
    // 独立短连接：用后即关，不进缓存
    expect(clients[0].closed).toBe(true)
    // 握手后有只读探测调用
    expect(clients[0].calls.some((c) => c.name === 'list_pages')).toBe(true)
  })

  test('失败：握手异常返回 success:false 与中文消息，不抛错', async () => {
    const { factory } = makeFactory({}, { failConnect: new Error('401 Unauthorized: missing_auth') })
    const adapter = makeAdapter(factory)
    const result = await adapter.testConnection(source)
    expect(result.success).toBe(false)
    expect(result.message).toContain('连接失败')
    expect(result.message).toContain('401')
  })

  test('失败：凭据为空返回 success:false 且不发请求', async () => {
    const { factory, clients } = makeFactory({})
    const adapter = makeAdapter(factory, () => '')
    const result = await adapter.testConnection(source)
    expect(result.success).toBe(false)
    expect(result.message).toContain('凭据为空')
    expect(clients.length).toBe(0)
  })
})
