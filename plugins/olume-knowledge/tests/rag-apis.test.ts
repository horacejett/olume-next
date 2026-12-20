import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { test } from 'node:test'
import { execute } from '../node/operations.js'
import { createRagAdapter } from '../node/rag-apis.js'
import type { KnowledgeSource } from '../node/types.js'

const dataset = 'db785ae1-0632-49c9-8e00-ac1ceea86669'
const document = '03c56e20-027d-4006-9efc-a5b61da2b9de'
const nodeId = dataset + ':' + document
const name = '设备手册'
const base = { id: dataset, name: '维修资料' }
const query = '如何检查？'
const key = randomBytes(16).toString('hex')
const sourceId = 'ks_' + '1'.repeat(24)
const apiSource = (type: 'dify' | 'ragflow', path = ''): KnowledgeSource => ({
  type, id: sourceId, name: '示例', baseUrl: 'https://kb.example' + path, authMode: 'bearer',
  encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '',
})

// 来自 Dify test_hit_testing.py 的嵌套 segment、RAGFlow test_chunk_sdk_contract.py 的检索分块。
// 只保留适配器使用的字段，采用合成的问答和标识。
const segment = { id: 's1', document_id: document, document: { id: document, name }, content: query, answer: '检查密封。' }
const chunk = { id: 'c1', dataset_id: dataset, document_id: document, document_keyword: name, content: '检查密封。', similarity: 0.75 }

for (const kind of ['dify', 'ragflow'] as const) {
  const dify = kind === 'dify'
  const prefix = '/proxy' + (dify ? '/v1' : '/api/v1')

  async function connect(server: Server, path: string) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    ok(address && typeof address === 'object')
    const privateOrigin = 'http://127.0.0.1:' + address.port
    const generation = randomUUID()
    const vault_key = randomBytes(32).toString('hex')
    const vault_input = JSON.stringify({ source: sourceId, version: 2, revision: generation, kind, name: '示例库',
      privateOrigin, url: privateOrigin + path, credential: key })
    const reply = await execute({ method: 'vault/seal', params: { source: sourceId, generation }, cindy: { secrets: { vault_key, vault_input } } })
    ok(reply.ok)
    const { sealed } = reply.value as { sealed: string }
    return (operation: string, params = {}) => execute({
      method: 'vault/' + operation, params: { source: sourceId, generation, sealed, url: 'https://untrusted.invalid', ...params },
      cindy: { secrets: { vault_key } },
    })
  }

  test(kind + ' 通过真实 Worker 路径、加密凭据和受限本机 HTTP 完成分页、搜索和引用回读', async () => {
    const requests: string[] = []
    const errors: unknown[] = []
    const server = createServer(async (req, res) => {
      try {
        equal(req.headers.authorization, 'Bearer ' + key)
        const url = new URL(req.url ?? '', 'http://localhost')
        ok(url.pathname.startsWith(prefix))
        ok(!url.href.includes(key))
        const route = url.pathname.slice(prefix.length)
        requests.push(req.method + ' ' + route)
        const send = (data: object) => {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(dify ? data : { code: 0, data }))
        }
        const size = url.searchParams.get(dify ? 'limit' : 'page_size')
        if (route === (dify ? `/datasets/${dataset}/retrieve` : '/retrieval')) {
          equal(req.method, 'POST')
          let body = ''
          for await (const block of req) body += block
          deepEqual(JSON.parse(body), dify ? { query } : { question: query, dataset_ids: [dataset], page: 1, page_size: 20 })
          return send(dify ? { records: [{ segment, score: 0.8 }, { segment, score: 0.9 }] } : { chunks: [chunk, chunk] })
        }
        equal(req.method, 'GET')
        if (route === '/datasets') {
          equal(size, '30')
          return send(dify ? { data: [base], has_more: false } : [base])
        }
        const docs = `/datasets/${dataset}/documents`
        if (route === docs) {
          if (dify) return send({ data: [{ id: document, name, indexing_status: 'completed' }], has_more: false })
          if (url.searchParams.has('id')) equal(url.searchParams.get('id'), document)
          return send({ docs: [{ id: document, dataset_id: dataset, name, ingestion_status: 'DONE', chunk_count: 21 }], total: 1 })
        }
        if (dify && route === docs + '/' + document) return send({ id: document, name, indexing_status: 'completed', segment_count: 21 })
        equal(route, docs + '/' + document + (dify ? '/segments' : '/chunks'))
        equal(size, '20')
        const first = url.searchParams.get('page') === '1'
        const items = Array.from({ length: first ? 20 : 1 }, () => dify ? segment : chunk)
        return send(dify ? { data: items, has_more: first, total: 21 } : { chunks: items, total: 21 })
      } catch (error) {
        errors.push(error)
        res.writeHead(500).end()
      }
    })
    try {
      const run = await connect(server, dify ? prefix : '/proxy')
      deepEqual(await run('probe'), { ok: true, value: true })
      const bases = await run('bases', { paged: true })
      ok(bases.ok)
      match(JSON.stringify(bases.value), /维修资料/u)
      const docs = await run('browse', { paged: true, parentId: dataset })
      ok(docs.ok)
      match(JSON.stringify(docs.value), /已解析/u)
      const hits = await run('search', { query })
      ok(hits.ok)
      const excerpt = dify ? query + '\n\n检查密封。' : '检查密封。'
      deepEqual(hits.value, [{ source: sourceId, nodeId, title: name, path: base.name, excerpt }])
      const read = await run('read', { nodeId })
      ok(read.ok)
      const doc = read.value as { citation: string; content: string; nextCursor: string; status: string }
      equal(doc.citation, '[示例库 · 设备手册]')
      equal(doc.status, 'parsed')
      equal(doc.content, Array(20).fill(excerpt).join('\n\n'))
      equal(doc.nextCursor, '2')
      const next = await run('chunks', { nodeId, cursor: doc.nextCursor, structured: true })
      ok(next.ok)
      const remaining = next.value as { items: { text: string; index: number }[]; nextCursor?: string }
      equal(remaining.nextCursor, undefined)
      equal(remaining.items[0].index, 20)
      equal(remaining.items[0].text, excerpt)
      ok(!JSON.stringify([hits, next, read, docs, bases]).includes(key))
      const before = requests.length
      deepEqual(await run('createBegin'), { ok: false, error: 'invalidRequest' })
      deepEqual(await run('read', { nodeId: dataset + ':../other' }), { ok: false, error: 'operationFailed' })
      equal(requests.length, before)
      equal(requests.filter(item => item.startsWith('POST')).length, 1)
    } finally {
      server.closeAllConnections()
      server.close()
      deepEqual(errors, [])
    }
  })

  test(kind + ' 使用密封凭据向选定知识库上传原件、保存中文正文，并按服务协议创建索引', async () => {
    const errors: unknown[] = []
    const posts: string[] = []
    const pdf = new Uint8Array([0, 23, 10, 255, 11])
    const body = '中文正文\n\n第一章'
    const address = 'https://example.com/path'
    const api = '/datasets/' + dataset
    const server = createServer(async (req, res) => {
      try {
        equal(req.headers.authorization, 'Bearer ' + key)
        const url = new URL(req.url ?? '', 'http://localhost')
        ok(url.pathname.startsWith(prefix))
        const route = url.pathname.slice(prefix.length)
        const send = (data: unknown) => res.end(JSON.stringify(dify ? data : { code: 0, data }))
        if (req.method === 'GET') {
          if (dify && route === api) return send({ ...base, indexing_technique: 'high_quality' })
          equal(route, api + '/documents')
          ok(url.searchParams.has(dify ? 'keyword' : 'keywords'))
          return send(dify ? { data: [] } : { docs: [], total: 0 })
        }
        equal(req.method, 'POST')
        posts.push(route + url.search)
        const blocks: Buffer[] = []
        for await (const block of req) blocks.push(block)
        const response = new Response(Buffer.concat(blocks), { headers: { 'Content-Type': req.headers['content-type'] ?? '' } })
        if (route === api + '/chunks') {
          ok(!dify)
          deepEqual(await response.json(), { document_ids: [document] })
          return send({ success_count: 1 })
        }
        const doc = { id: document, dataset_id: dataset }
        const form = await response.formData()
        if (dify) deepEqual(JSON.parse(String(form.get('data'))), {
          indexing_technique: 'high_quality', doc_language: 'Chinese', duplicate: false,
        })
        equal(route, api + (dify ? '/document/create_by_file' : '/documents'))
        if (url.searchParams.get('type') === 'web') {
          equal(form.get('name'), name)
          equal(form.get('url'), address)
          equal(form.has('file'), false)
          return send({ ...doc, ingestion_status: 'RUNNING' })
        }
        const file = form.get('file')
        ok(file instanceof File)
        if (file.name === name + '.pdf') deepEqual(new Uint8Array(await file.arrayBuffer()), pdf)
        else {
          equal(file.name, name + '.md')
          equal(await file.text(), body)
        }
        return send(dify ? { document: doc, batch: 'task' } : [{ ...doc, ingestion_status: 'UNSTART' }])
      } catch (error) {
        errors.push(error)
        res.writeHead(500).end()
      }
    })
    try {
      const run = await connect(server, prefix + (dify ? '' : '/mcp'))
      for (const mode of dify ? ['file', 'text'] : ['file', 'text', 'url']) {
        const bytes = Buffer.from(mode === 'file' ? pdf : new TextEncoder().encode(mode === 'text' ? body : address))
        const begin = await run('createBegin', { mode, targetId: dataset, title: name, size: bytes.length,
          filename: mode === 'file' ? '手册.pdf' : name + '.md' })
        ok(begin.ok)
        const { uploadId } = begin.value as { uploadId: string }
        ok((await run('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') })).ok)
        deepEqual(await run('createFinish', { uploadId }), { ok: true, value: {
          sourceId, targetId: dataset, documentId: nodeId, title: name, status: 'processing',
        } })
        deepEqual(await run('createFinish', { uploadId }), { ok: false, error: 'invalidRequest' })
      }
      deepEqual(posts, dify
        ? [api + '/document/create_by_file', api + '/document/create_by_file']
        : [api + '/documents', api + '/chunks', api + '/documents', api + '/chunks', api + '/documents?type=web'])
    } finally {
      server.closeAllConnections()
      server.close()
      deepEqual(errors, [])
    }
  })

  test(kind + ' 路径末尾已有 API 版本时保留反向代理目录，按服务端游标读取超过一页的数据集', async () => {
    const source = apiSource(kind, prefix + '/')
    const requests: number[] = []
    const adapter = createRagAdapter(kind, async (input, options) => {
      const url = new URL(String(input))
      equal(url.pathname, prefix + '/datasets')
      equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + key)
      const page = Number(url.searchParams.get('page'))
      requests.push(page)
      const data = page === 1 ? Array.from({ length: 30 }, (_, i) => ({ id: 'item-' + i })) : [base]
      return Response.json(dify ? { data, has_more: page === 1 } : { code: 0, data, total: 31 })
    }, key)
    const bases = await adapter.listBases(source)
    equal(bases.length, 31)
    equal(bases.at(-1)?.title, base.name)
    deepEqual(requests, [1, 2])
  })

  test(kind + ' 拒绝主机和路径注入、不合法目录和跨文档分块', async () => {
    const source = apiSource(kind)
    let requests = 0
    const adapter = createRagAdapter(kind, async () => {
      requests++
      const mismatch = [{ content: '不应返回', document_id: 'other' }]
      return Response.json(dify ? { data: mismatch } : { code: 0, data: { chunks: mismatch } })
    }, key)
    for (const id of ['..', '../a', '%2f', '\\a', 'x?x=1', 'https://bad.invalid', 'a:b']) {
      await rejects(adapter.listTreePage(source, id))
      await rejects(adapter.getDocDetail(source, dataset + ':' + id))
    }
    await rejects(adapter.listTreePage(source, undefined, '0'))
    await rejects(adapter.listChunks(source, nodeId, '2&limit=99'))
    equal(requests, 0)
    await rejects(adapter.listChunks(source, nodeId), /不匹配/u)
    equal(requests, 1)
  })

  test(kind + ' 无权限、错误信封和非列表响应不会被当成空库或泄露原始错误', async () => {
    for (const status of [401, 200]) {
      const adapter = createRagAdapter(kind, async () => Response.json({ code: 102, message: key }, { status }), key)
      const probe = await adapter.testConnection(apiSource(kind))
      equal(probe.success, false)
      ok(!probe.message.includes(key))
    }
    const response = dify ? { data: [base], has_more: true } : { code: 0, data: [base], total: 10000 }
    const adapter = createRagAdapter(kind, async () => Response.json(response), key)
    await rejects(adapter.listBases(apiSource(kind)), /重复/u)
  })
}

test('RAGFlow 通过官方 SDK 握手和 MCP 两种文本格式检索，原文回读复用同源 API', async () => {
  const source = apiSource('ragflow', '/kb/api/v1/mcp')
  const calls: string[] = []
  const adapter = createRagAdapter('ragflow', async (input, init) => {
    const url = new URL(String(input))
    equal(url.origin, 'https://kb.example')
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key)
    if (url.pathname !== '/kb/api/v1/mcp') {
      equal(url.pathname, `/kb/api/v1/datasets/${dataset}/documents/${document}/chunks`)
      return Response.json({ code: 0, data: { chunks: [chunk], total: 1 } })
    }
    if (init?.method !== 'POST') return new Response(null, { status: 405 })
    const request = JSON.parse(String(init?.body))
    const respond = (result: unknown) => Response.json({ jsonrpc: '2.0', id: request.id, result })
    if (request.method === 'initialize') {
      return respond({ protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'ragflow', version: '1.1.0' } })
    }
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 })
    equal(request.method, 'tools/call')
    const { name, arguments: args } = request.params
    calls.push(name)
    const asText = (text: string) => respond({ content: [{ type: 'text', text }] })
    if (name === 'ragflow_list_datasets') {
      return asText(JSON.stringify(base) + '\n' + JSON.stringify({ id: 'another', name: '其他资料' }))
    }
    equal(name, 'ragflow_retrieval')
    equal(args.question, query)
    const hit = { ...chunk, document_keyword: undefined, document_name: chunk.document_keyword }
    return asText(JSON.stringify({ chunks: args.dataset_ids[0] === dataset ? [hit] : [] }))
  }, key)
  try {
    const [hit] = await adapter.search(source, query)
    equal(hit.nodeId, nodeId)
    equal(hit.title, name)
    equal((await adapter.listChunks(source, hit.nodeId)).items[0].text, chunk.content)
    deepEqual(calls, ['ragflow_list_datasets', 'ragflow_retrieval', 'ragflow_retrieval'])
  } finally {
    await adapter.dispose()
  }
})

test('Dify 仅返回可引用的命中，一库失败仍保留其他知识库的有效结果', async () => {
  const adapter = createRagAdapter('dify', async input => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/datasets') return Response.json({ data: [base, { id: 'failed' }], has_more: false })
    if (url.pathname === '/v1/datasets/failed/retrieve') return new Response(null, { status: 503 })
    equal(url.pathname, '/v1/datasets/' + dataset + '/retrieve')
    return Response.json({ records: [{ segment }, { title: '外部摘要', content: '没有可回读文档', score: 1 }] })
  }, key)
  const hits = await adapter.search(apiSource('dify'), query)
  deepEqual(hits.map(hit => hit.nodeId), [nodeId])
})

const writeInput = { targetId: dataset, title: name, filename: name + '.md', bytes: new Uint8Array([97]) }

// 复用上游 sdks/nodejs-client/src/client/knowledge-base.test.ts 的长度边界。
for (const length of [10000, 10001, 50000]) {
  test(`Dify 空库保留完整 ${length} 字符并且只发起一次文本写入`, async () => {
    const content = '文'.repeat(length)
    let writes = 0
    const adapter = createRagAdapter('dify', async (input, options) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/documents')) return Response.json({ data: [] })
      if (options?.method === 'GET') return Response.json({ ...base, indexing_technique: null })
      writes++
      equal(url.pathname, '/v1/datasets/' + dataset + '/document/create_by_file')
      const form = options?.body
      ok(form instanceof FormData)
      const file = form.get('file')
      ok(file instanceof File)
      equal(file.name, name + '.md')
      equal(await file.text(), content)
      const data = JSON.parse(String(form.get('data')))
      equal(data.duplicate, false)
      equal(data.indexing_technique, 'economy')
      ok(!('original_document_id' in data))
      return Response.json({ document: { id: document, indexing_status: 'completed' }, batch: 'batch-id' })
    }, key)
    const result = await adapter.createDocument(apiSource('dify'), { ...writeInput, content, bytes: new TextEncoder().encode(content) })
    equal(result.status, 'completed')
    equal(writes, 1)
  })
}

test('Dify 外部库保留浏览，不可选为写入目标，伪造目标也无法写入', async () => {
  const external = { ...base, provider: 'external' }
  const adapter = createRagAdapter('dify', async (input, options) => {
    equal(options?.method, 'GET')
    const path = new URL(String(input)).pathname
    if (path.endsWith('/documents')) return Response.json({ data: [] })
    if (path.endsWith('/datasets')) return Response.json({ data: [external] })
    return Response.json(external)
  }, key)
  const source = apiSource('dify')
  equal((await adapter.listBases(source)).length, 1)
  deepEqual(await adapter.listWriteTargets(source), [])
  await rejects(adapter.createDocument(source, writeInput), /writeDenied/u)
})

for (const kind of ['dify', 'ragflow'] as const) {
  test(kind + ' 检查目标标识、同名、拒写、未知写入结果，禁止自动重试或覆盖', async () => {
    let writes = 0
    let phase = 'duplicate'
    const adapter = createRagAdapter(kind, async (input, options) => {
      if (options?.method === 'GET') {
        if (new URL(String(input)).pathname.endsWith(dataset)) return Response.json(base)
        const docs = phase === 'duplicate' ? [{ id: document, name: name + '.md' }] : []
        return Response.json(kind === 'dify' ? { data: docs } : { code: 0, data: { docs } })
      }
      writes++
      if (phase === 'denied') return kind === 'dify'
        ? new Response(null, { status: 403 }) : Response.json({ code: 108, message: key })
      if (phase === 'network') throw new Error('请求已提交，连接意外断开')
      const other = { id: document, dataset_id: 'other' }
      return Response.json(kind === 'dify' ? { document: other } : { code: 0, data: [other] })
    }, key)
    const source = apiSource(kind)
    await rejects(adapter.createDocument(source, { ...writeInput, targetId: '../somewhere' }))
    await rejects(adapter.createDocument(source, writeInput), /documentExists/u)
    equal(writes, 0)
    phase = 'denied'
    await rejects(adapter.createDocument(source, writeInput), /writeDenied/u)
    phase = 'network'
    await rejects(adapter.createDocument(source, writeInput))
    phase = 'differentDataset'
    await rejects(adapter.createDocument(source, writeInput), /writeUncertain/u)
    equal(writes, 3)
  })
}

test('RAGFlow 使用文档绑定的管线，解析失败或上传结果不明确时不重新上传', async () => {
  const source = apiSource('ragflow')
  for (const phase of ['pipeline', 'failed', 'partial']) {
    const posts: string[] = []
    const adapter = createRagAdapter('ragflow', async (input, options) => {
      const path = new URL(String(input)).pathname
      if (options?.method === 'GET') return Response.json({ code: 0, data: { docs: [] } })
      posts.push(path)
      if (path.endsWith('/documents')) {
        const doc = { id: document, dataset_id: dataset, run: 'UNSTART', pipeline_id: phase === 'pipeline' ? 'pipeline' : '' }
        return Response.json({ code: phase === 'partial' ? 500 : 0, data: [doc] })
      }
      if (phase === 'pipeline') {
        equal(path, '/api/v1/documents/ingest')
        deepEqual(JSON.parse(String(options?.body)), { doc_ids: [document], run: '1', delete: false })
        return Response.json({ code: 0 })
      }
      equal(path, '/api/v1/datasets/' + dataset + '/chunks')
      return Response.json({ code: 0, data: { success_count: 0 } })
    }, key)
    const result = adapter.createDocument(source, writeInput)
    if (phase === 'pipeline') equal((await result).status, 'processing')
    if (phase === 'failed') await rejects(result, /indexingFailed/u)
    if (phase === 'partial') await rejects(result)
    equal(posts.length, phase === 'partial' ? 1 : 2)
    equal(posts.filter(path => path.endsWith('/documents')).length, 1)
  }
})

test('RAGFlow 部署端压缩每页数量后，目录和分块按真实累计偏移量读到末页', async () => {
  const source = apiSource('ragflow')
  const adapter = createRagAdapter('ragflow', async input => {
    const url = new URL(String(input))
    const page = Number(url.searchParams.get('page'))
    ok(page <= 3)
    const data = url.pathname.endsWith('/chunks')
      ? { chunks: [{ ...chunk, id: 'chunk-' + page }], total: 3 }
      : { docs: [{ id: 'doc-' + page, dataset_id: dataset, name }], total: 3 }
    return Response.json({ code: 0, data })
  }, key)
  equal((await adapter.listChildren(source, dataset)).length, 3)
  let cursor: string | undefined
  for (let i = 0; i < 3; i++) {
    const page = await adapter.listChunks(source, nodeId, cursor)
    equal(page.items[0].index, i)
    cursor = page.nextCursor
  }
  equal(cursor, undefined)
})
