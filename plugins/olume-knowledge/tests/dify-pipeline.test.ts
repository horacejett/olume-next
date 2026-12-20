import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execute } from '../node/operations.js'
import { test } from 'node:test'
import { manageLibrary, stageLibrary } from '../node/library-management.js'
import { createRagAdapter } from '../node/rag-apis.js'
import type { KnowledgeSource, LibraryInput } from '../node/types.js'
import { recordManagement } from './library-coverage.js'

type Values = LibraryInput['values']
type Row = Record<string, unknown>
const id = 'sample'
const base = '/datasets/' + id
const published = { version: 'published' }
const drive = { ...published, node: 'drive', inputs: '{"query":"城市"}' }
const local = { ...published, node: 'file', items: '[{"reference":"uploaded","name":"手册.txt"}]' }
const files = JSON.stringify([{ name: '手册.txt', base64: Buffer.from('中文').toString('base64') }])

// 对应上游 test_rag_pipeline_workflow.py。HTTP 端隔离，真实 SDK 构造请求、解析 SSE，再由管理协议二次预演和提交。
function fixture() {
  const apiKey = randomUUID()
  const secret = randomUUID()
  const credential = randomUUID()
  const source: KnowledgeSource = { id: 'ks_' + 'a'.repeat(24), name: '测试', type: 'dify', baseUrl: 'https://kb.example/proxy',
    authMode: 'bearer', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '' }
  const access = { id: credential, name: '资料部', type: 'api-key', is_default: true, token: secret }
  const model = {
    info: { id, name: '测试库', pipeline_id: 'p1', provider: 'vendor', indexing_technique: 'economy',
      retrieval_model_dict: { search_method: 'full_text_search', reranking_enable: false, top_k: 6, score_threshold_enabled: false } },
    access, status: 'active', failure: '', writes: [] as { path: string; data: Row }[], pages: [] as string[],
    get last() { return this.writes.at(-1)?.data },
  }
  function clean(data: unknown) {
    const text = JSON.stringify(data)
    for (const value of [apiKey, credential, model.access.id, secret]) ok(!text.includes(value), '凭据及原始响应不可返回给页面')
    return text
  }
  const fetcher: typeof fetch = async (target, init) => {
    const url = new URL(String(target))
    equal(url.origin, 'https://kb.example')
    equal(init?.redirect, 'error')
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + apiKey)
    ok(url.pathname.startsWith('/proxy/v1/'))
    const path = url.pathname.slice('/proxy/v1'.length)
    if (init?.method === 'GET') {
      if (path === base) return Response.json(model.info)
      if (path === base + '/pipeline/datasource-plugins') {
        const title = url.searchParams.get('is_published') === 'true' ? '正式' : '草稿'
        if (model.failure === 'denied') return new Response(null, { status: 403 })
        return Response.json([
          { node_id: 'drive', datasource_type: 'online_drive', title, provider_name: 'drive', plugin_id: 'tools/docs',
            user_input_variables: [{ variable: 'query', default: secret },
              { variable: 'max_keys', type: 'number', label: '每页数量' }, { variable: 'format', type: 'select', options: ['文章', '网页'] }], credentials: [model.access] },
          { node_id: 'docs', datasource_type: 'online_document', title: '在线文档', credentials: [model.access] },
          { node_id: 'file', datasource_type: 'local_file', title: '上传' },
          { node_id: 'web', datasource_type: 'website_crawl', title: '采集' },
        ])
      }
      if (path.startsWith('/workspaces/current/models/model-types/')) return Response.json({ data: [
        { provider: 'example/provider', status: 'active', tenant_id: secret, models: [
          { model: '中文模型', status: model.status, credentials: secret }, { model: '离线', status: 'disabled' },
        ] },
      ] })
      if (path.endsWith('/indexing-status')) {
        model.pages.push(path)
        return Response.json({ data: [{ id: 'article', indexing_status: 'indexing', completed_segments: 2, total_segments: 6,
          error: secret }] })
      }
      throw new Error('意外的查询路径 ' + path)
    }
    if (init?.body instanceof FormData) {
      equal(path, '/datasets/pipeline/file-upload')
      const file = init.body.get('file')
      ok(file instanceof File)
      equal(await file.text(), '中文')
      model.writes.push({ path, data: { name: file.name } })
      if (model.failure === 'second' && model.writes.length > 1) return new Response(null, { status: 403 })
      return Response.json({ id: 'uploaded', size: file.size, name: file.name, created_by: secret }, { status: 201 })
    }
    const data = JSON.parse(String(init?.body))
    model.writes.push({ path, data })
    if (path === base) {
      equal(init?.method, 'PATCH')
      return Response.json({ id, ...data, retrieval_model_dict: data.retrieval_model })
    }
    equal(init?.method, 'POST')
    if (path === base + '/pipeline/datasource/nodes/docs/run' || model.failure.startsWith('page')) {
      const docs = data.datasource_type === 'online_document'
      const next = docs ? data.inputs.cursor : data.inputs.next_page_parameters?.continuation
      if (next) equal(next, secret)
      const more = (!next || model.failure === 'pageLoop')
      const id = next ? 'two' : 'one'
      const payload = docs ? { workspace_id: 'ws', pages: [{ type: 'doc', page_id: id }], next_cursor: more ? secret : null }
        : { bucket: '共享', files: [{ id, type: 'file', name: id }], is_truncated: more, next_page_parameters: more ? { continuation: secret } : null }
      return new Response('data: ' + JSON.stringify({ event: 'datasource_completed', data: [payload] }) + '\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (path === base + '/pipeline/datasource/nodes/drive/run') {
      const events: Row[] = [{ event: 'datasource_processing' }]
      if (model.failure !== 'empty') events.push({ event: 'datasource_completed', data: [
        { bucket: '公共', files: [{ id: 'doc1', name: '入门.pdf', type: 'file', remote_metadata: { token: secret } }] },
      ] })
      if (model.failure === 'stream') events.push({ event: 'datasource_error', error: secret })
      return new Response(events.map(item => 'data: ' + JSON.stringify(item) + '\n\n').join(''),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
    }
    equal(path, base + '/pipeline/run')
    if (!data.is_published) return Response.json({ workflow_run_id: 'run1', data: { status: 'succeeded', outputs: secret } })
    return Response.json({ batch: '20261218002345', dataset: { id: model.failure === 'scope' ? 'no' : id },
      documents: [{ id: 'doc1', name: '入门.pdf', data_source_info: { access_token: secret } }] })
  }
  const adapter = createRagAdapter('dify', fetcher, apiKey)
  async function fields(action: string, values: Values = {}) {
    const result = await adapter.libraryActions(source, id, { action, values, baseId: id })
    clean(result)
    return result.actions.find(item => item.id === action)?.fields ?? []
  }
  async function choose(action: string, key: string, values: Values = {}) {
    const options = (await fields(action, values)).find(field => field.key === key)?.options
    ok(options?.length === 1)
    return options[0].id
  }
  async function prepare(action: string, values: Values, root = false) {
    const stage = stageLibrary({ baseId: root ? undefined : id, action })
    const bytes = Buffer.from(JSON.stringify(values))
    const before = model.writes.length
    const preview = await manageLibrary(adapter, source, stage, bytes, 'preview', false)
    ok('readOnly' in preview)
    equal(model.writes.length, before)
    clean(preview)
    if (preview.readOnly) recordManagement('dify', action)
    return { preview, commit: async () => {
      const reply = await manageLibrary(adapter, source, stage, bytes, 'commit', false)
      ok('status' in reply)
      clean(reply)
      if (reply.status !== 'partial') recordManagement('dify', action)
      return reply
    } }
  }
  return { model, fields, choose, prepare }
}

test('只以可见账号执行已发布或草稿来源，SSE 输出仅保留可选网盘条目', async () => {
  const { prepare, fields, choose, model } = fixture()
  for (const version of ['published', 'draft']) {
    const { preview, commit } = await prepare('pipelineSources', { version })
    match(JSON.stringify(preview), version === 'draft' ? /草稿/u : /正式/u)
    await rejects(commit(), /invalidRequest/)
  }
  const nodes = (await fields('pipelineNode', published)).find(f => f.key === 'node')?.options
  ok(nodes && !nodes.some(item => item.id === 'file'))
  const account = await choose('pipelineNode', 'account', drive)
  const result = await (await prepare('pipelineNode', { ...drive, account })).commit()
  equal(result.status, 'completed')
  deepEqual(JSON.parse(result.details![0]), [{ bucket: '公共', id: 'doc1', name: '入门.pdf', type: 'file' }])
  deepEqual(model.last, { inputs: { query: '城市' }, datasource_type: 'online_drive', credential_id: model.access.id, is_published: true })
})

test('第三方账号替换、撤权、伪造和外部库均不能越过预演校验', async () => {
  const { prepare, fields, choose, model } = fixture()
  const account = await choose('pipelineNode', 'account', drive)
  const change = await prepare('pipelineNode', { ...drive, account })
  await rejects(prepare('pipelineNode', { ...drive, account: model.access.id }), /documentChanged/)
  await rejects(prepare('pipelineNode', { ...drive, account, inputs: '{"credential_id":"other"}' }), /invalidRequest/)
  model.access.id = randomUUID()
  await rejects(change.commit(), /documentChanged/)
  model.failure = 'denied'
  await rejects(prepare('pipelineSources', published), /writeDenied/)
  model.info.provider = 'external'
  equal((await fields('pipelineRun')).length, 0)
  await rejects(prepare('pipelineRun', local), /writeDenied/)
  equal(model.writes.length, 0)
})

test('HTTP 200 的失败或未完成事件、跨库回执都不能报成功，也不重试', async () => {
  const { prepare, choose, model } = fixture()
  const account = await choose('pipelineNode', 'account', drive)
  for (const failure of ['stream', 'empty']) {
    model.failure = failure
    await rejects((await prepare('pipelineNode', { ...drive, account })).commit(), /writeUncertain/)
  }
  model.failure = 'scope'
  await rejects((await prepare('pipelineRun', local)).commit(), /writeUncertain/)
  equal(model.writes.length, 3)
})

test('单文件上传保留中文，使用上传编号实际触发本地文件流水线，并按批查询进度', async () => {
  const { prepare, model } = fixture()
  const uploaded = await (await prepare('pipelineUpload', { files }, true)).commit()
  const items = uploaded.details![0]
  deepEqual(JSON.parse(items), JSON.parse(local.items))
  const reply = await (await prepare('pipelineRun', { ...local, items })).commit()
  equal(reply.status, 'processing')
  match(reply.details![0], /20261218002345/)
  deepEqual(model.last, { start_node_id: 'file', inputs: {}, datasource_info_list: JSON.parse(local.items),
    datasource_type: 'local_file', is_published: true, response_mode: 'blocking' })
  const status = await prepare('pipelineStatus', { batches: '20261218002345\nsecond' })
  match(JSON.stringify(status.preview), /已处理 2 \/ 6 段/u)
  deepEqual(model.pages, ['20261218002345', 'second'].map(id => base + '/documents/' + id + '/indexing-status'))
  await rejects(prepare('pipelineStatus', { batches: '../other' }), /invalidRequest/)
  await rejects(prepare('pipelineUpload', { files: files.replace('手册', '../手册') }), /invalidRequest/)
})

test('多文件中途失败时保留成功文件编号，不重放，不提交后续文件', async () => {
  const { prepare, model } = fixture()
  model.failure = 'second'
  const list = JSON.stringify(['甲', '乙', '丙'].map(name => ({ ...JSON.parse(files)[0], name: name + '.txt' })))
  const result = await (await prepare('pipelineUpload', { files: list })).commit()
  equal(result.status, 'partial')
  equal(model.writes.length, 2)
  match(result.details![0], /uploaded/)
})

test('在线文档和网盘仅注入所选账号，网页拒绝内网并隐藏查询参数，草稿验证执行状态', async () => {
  const { prepare, model, choose } = fixture()
  for (const [node, item] of [
    ['docs', { workspace_id: 'ws', page: { type: 'doc', page_id: 'page', page_name: '入门' } }],
    ['drive', { id: 'doc1', type: 'folder', name: '目录' }],
  ] as const) {
    const values = { ...published, node, items: JSON.stringify([item]) }
    const account = await choose('pipelineRun', 'account', values)
    await (await prepare('pipelineRun', { ...values, account })).commit()
    deepEqual(model.last?.datasource_info_list, [{ ...item, credential_id: model.access.id }])
    const items = JSON.stringify([{ ...item, credential_id: 'other' }])
    await rejects(prepare('pipelineRun', { ...values, account, items }), /invalidRequest/)
  }
  const web = { version: 'draft', node: 'web', items: '[{"url":"http://127.0.0.1/a"}]' }
  await rejects(prepare('pipelineRun', web), /invalidWebUrl/)
  web.items = '[{"url":"https://example.org/a?sig=private","title":"测试"}]'
  const change = await prepare('pipelineRun', web)
  ok(!JSON.stringify(change.preview).includes('private'))
  const result = await change.commit()
  equal(model.last?.is_published, false)
  equal(result.status, 'completed')
  match(JSON.stringify(result.details), /run1/)
})

test('工作区模型和本库设置使用同源 SDK，核验禁用状态，保留其他检索配置', async () => {
  const { model, prepare, choose } = fixture()
  const list = await prepare('workspaceModels', { type: 'text-embedding' }, true)
  equal(list.preview.count, 2)
  const embedding = await choose('selectEmbeddingModel', 'model')
  await (await prepare('selectEmbeddingModel', { model: embedding })).commit()
  deepEqual(model.last, { indexing_technique: 'high_quality', embedding_model: '中文模型', embedding_model_provider: 'example/provider' })
  const rerank = await choose('selectRerankModel', 'model')
  await (await prepare('selectRerankModel', { model: rerank })).commit()
  deepEqual(model.writes.at(-1)?.data.retrieval_model, { ...model.info.retrieval_model_dict, reranking_enable: true,
    reranking_mode: 'reranking_model', reranking_model: { reranking_model_name: '中文模型', reranking_provider_name: 'example/provider' } })
  const change = await prepare('selectRerankModel', { model: rerank })
  model.info.retrieval_model_dict.top_k++
  await rejects(change.commit(), /documentChanged/)
  model.status = 'disabled'
  await rejects(prepare('selectEmbeddingModel', { model: embedding }), /documentChanged/)
  equal(model.writes.length, 2)
})

test('Worker 本地回环以密封凭据运行 SSE 节点，确认前无写入，回执不可重放', async () => {
  const token = randomUUID()
  const writes: Row[] = []
  const route = '/proxy/v1' + base
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end()
    if (req.url === route) return res.end(JSON.stringify({ id, name: '示范库', pipeline_id: 'source' }))
    if (req.url === route + '/pipeline/datasource-plugins?is_published=true') {
      return res.end(JSON.stringify([{ node_id: 'web', datasource_type: 'website_crawl', title: '网页来源' }]))
    }
    if (req.method !== 'POST' || req.url !== route + '/pipeline/datasource/nodes/web/run') return res.writeHead(404).end()
    let body = ''
    for await (const chunk of req) body += chunk
    writes.push(JSON.parse(body))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"event":"datasource_processing"}\n\n')
    const event = { event: 'datasource_completed', data: [{ source_url: 'https://example.org/news?sig=' + token,
      title: '中文页面', content: '不应暴露正文' }] }
    return res.end('data: ' + JSON.stringify(event) + '\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    ok(address && typeof address === 'object')
    const privateOrigin = 'http://127.0.0.1:' + address.port
    const auth = { source: 'ks_' + '9'.repeat(24), generation: randomUUID() }
    const vault_key = randomBytes(32).toString('hex')
    const vault_input = JSON.stringify({ version: 2, revision: auth.generation, source: auth.source, privateOrigin,
      kind: 'dify', url: privateOrigin + '/proxy', credential: token, name: '流水线验收' })
    const reply = await execute({ method: 'vault/seal', params: auth, cindy: { secrets: { vault_key, vault_input } } })
    ok(reply.ok)
    const { sealed } = reply.value as { sealed: string }
    const call = async (op: string, params: Row) => {
      const result = await execute({ method: 'vault/' + op, params: { ...auth, sealed, ...params }, cindy: { secrets: { vault_key } } })
      ok(result.ok, JSON.stringify(result))
      ok(!JSON.stringify(result.value).includes(token))
      return result.value as Row
    }
    const bytes = Buffer.from(JSON.stringify({ version: 'published', node: 'web', inputs: '{"query":"中文"}' }))
    const { uploadId } = await call('mutateDocument', { phase: 'libraryBegin', baseId: id, action: 'pipelineNode', size: bytes.length })
    await call('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') })
    const change = (phase: string, challenge?: unknown) => call('mutateDocument', { uploadId, phase, challenge })
    await change('libraryPreview')
    const review = await change('review')
    match(String(review.body), /网页来源/u)
    await rejects(change('commit', randomUUID()), /invalidRequest/)
    equal(writes.length, 0)
    const result = await change('commit', review.challenge)
    equal(result.status, 'completed')
    match(JSON.stringify(result.details), /中文页面/u)
    ok(!JSON.stringify(result.details).includes('不应暴露正文'))
    await rejects(change('commit', review.challenge), /invalidRequest/)
    deepEqual(writes, [{ inputs: { query: '中文' }, datasource_type: 'website_crawl', is_published: true }])
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('网盘和在线文档使用同一账号及变量读完后续页面，游标只在 SDK 内传递', async () => {
  for (const node of ['drive', 'docs']) {
    const { prepare, model, choose, fields } = fixture()
    model.failure = 'page'
    const values = { ...published, node }
    const account = await choose('pipelineNode', 'account', values)
    const variables: Values = node === 'drive' ? { var_max_keys: '50', var_query: '测试', var_format: '文章' } : {}
    if (node === 'drive') {
      match(JSON.stringify(await fields('pipelineNode', values)), /每页数量/u)
      await rejects(prepare('pipelineNode', { ...drive, ...variables, account }), /invalidRequest/)
    }
    const result = await (await prepare('pipelineNode', { ...values, ...variables, account })).commit()
    equal(result.status, 'completed')
    equal(JSON.parse(result.details![0]).length, 2)
    equal(model.writes.length, 2)
    for (const { data } of model.writes) equal(data.credential_id, model.access.id)
    if (node === 'drive') deepEqual(model.writes[0].data.inputs, { max_keys: 50, query: '测试', format: '文章' })
  }
})

test('网盘重复返回同一游标时报告不完整，不继续请求', async () => {
  const { prepare, model, choose } = fixture()
  model.failure = 'pageLoop'
  const account = await choose('pipelineNode', 'account', drive)
  equal((await (await prepare('pipelineNode', { ...drive, account })).commit()).status, 'partial')
  equal(model.writes.length, 2)
})

test('同次确认上传本机文件并运行，上传后运行不确定时保留文件编号，不重试', async () => {
  const { prepare, model } = fixture()
  const values = { ...published, node: 'file', files }
  await rejects(prepare('pipelineRun', { ...local, files }), /invalidRequest/)
  equal((await (await prepare('pipelineRun', values)).commit()).status, 'processing')
  deepEqual(model.last?.datasource_info_list, JSON.parse(local.items))
  model.failure = 'scope'
  const result = await (await prepare('pipelineRun', values)).commit()
  equal(result.status, 'partial')
  match(result.details![0], /uploaded/)
  equal(model.writes.length, 4)
})
