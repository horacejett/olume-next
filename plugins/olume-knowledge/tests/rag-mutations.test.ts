import { coverage } from './document-coverage.js';
import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { execute } from '../node/operations.js'
import { test } from 'node:test'
import { createRagAdapter } from '../node/rag-apis.js'
import type { DocumentAction, DocumentMutation, KnowledgeSource } from '../node/types.js'

const dataset = 'kb-1'
const document = 'doc-1'
const nodeId = dataset + ':' + document
const name = '设备手册.md'
const base = '/datasets/' + dataset
const docs = base + '/documents'
const path = docs + '/' + document
const chunkId = 'chunk-1'
const chunkPath = path + '/chunks/' + chunkId
const segmentPath = path + '/segments/' + chunkId
const token = randomUUID()
type Kind = 'dify' | 'ragflow'
type Fields = Record<string, unknown>
function source(type: Kind, baseUrl = 'https://kb.example/proxy'): KnowledgeSource {
  return { id: 'ks_' + '1'.repeat(24), type, name: '示例库', baseUrl, authMode: 'bearer',
    encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '' }
}

function fixture(type: Kind) {
  const dify = type === 'dify'
  const current = source(type, 'https://kb.example/proxy' + (dify ? '/v1' : '/api/v1/mcp'))
  const info: Fields = { id: dataset, provider: 'vendor', doc_metadata: [{ id: 'field', name: '负责人', type: 'string' }] }
  const doc: Fields = { id: document, dataset_id: dataset, name, updated_at: 77, enabled: true, indexing_status: 'completed',
    doc_language: 'Chinese', doc_form: 'text_model', doc_metadata: [{ name: '负责人', value: '张三' }],
    status: '1', operator_permission: 8, ingestion_status: 'DONE', meta_fields: { 区域: ['华南'] },
    chunk_method: 'naive', parser_config: { 'Chunker:0': { delimiter: '\n' } } }
  const chunk: Fields = dify ? { id: chunkId, document_id: document, enabled: true, content: '完整分块' }
    : { id: chunkId, doc_id: document, content_with_weight: '完整分块', available_int: 1, version_int: 3 }
  const requests: { action: string; value: unknown }[] = []
  const model = {
    doc, chunk, info, requests, names: [] as Fields[], code: 200, reply: {} as unknown,
    get last() { return requests.at(-1) },
  }
  const transport: typeof fetch = async (input, init) => {
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + token)
    equal(init?.redirect, 'error')
    const url = new URL(String(input))
    const prefix = '/proxy' + (dify ? '/v1' : '/api/v1')
    ok(url.pathname.startsWith(prefix + '/datasets/') || url.pathname === prefix + '/documents/ingest')
    const route = url.pathname.slice(prefix.length)
    const wrap = (data: unknown) => Response.json(dify ? data : { code: 0, data })
    if (init?.method === 'GET') {
      if (route === base && dify) return wrap(info)
      if (route === path && dify) return wrap(doc)
      if (route === docs && url.searchParams.has('id')) {
        equal(url.searchParams.get('id'), document)
        return wrap({ docs: [doc] })
      }
      if (route === docs) return wrap(dify ? { data: model.names } : { docs: model.names })
      if (route === (dify ? segmentPath : chunkPath)) return wrap(dify ? { data: chunk } : chunk)
      if (route === path + (dify ? '/segments' : '/chunks')) {
        const summary = [{ id: chunkId, document_id: document, content: '截断' }]
        return wrap(dify ? { data: summary } : { chunks: summary })
      }
      throw new Error('未预期的读取路径 ' + route)
    }
    const value: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
    requests.push({ action: init?.method + ' ' + route, value })
    if (model.code !== 200) return new Response(null, { status: model.code })
    return wrap(model.reply)
  }
  const adapter = createRagAdapter(type, transport, token)
  const state = (chunk?: string) => adapter.inspectDocument(current, nodeId, chunk)
  const mutate = async (action: DocumentAction, input: Partial<DocumentMutation> = {}) => {
    const expectedVersion = input.expectedVersion ?? (await state(input.chunkId)).version
    const result = await adapter.mutateDocument(current, { nodeId, action, expectedVersion, ...input })
    covered(type, action)
    return result
  }
  return { adapter, current, state, mutate, model }
}

// 改编 Dify test_name_only_update_uses_metadata_rename_without_indexing 和 test_update_by_text_delegates_document_identity。
test('Dify 改名不上传正文，覆盖全文保持原 ID 和语言，重解析不上传虚构文件', async () => {
  const { state, mutate, model } = fixture('dify')
  const initial = await state()
  equal(initial.content, undefined)
  const title = '手册更新.md'
  model.reply = { document: { id: document, name: title }, batch: '' }
  await mutate('rename', { title })
  deepEqual(model.last, { action: 'POST ' + path + '/update_by_text', value: { name: title } })
  model.reply = { document: { id: document, name }, batch: 'batch' }
  const raw = '汉'.repeat(50000)
  const settings = { name, doc_form: 'text_model', doc_language: 'Chinese' }
  deepEqual(await mutate('edit', { content: raw }), { status: 'processing', documentId: nodeId })
  deepEqual(model.last, { action: 'POST ' + path + '/update_by_text', value: { ...settings, text: raw } })
  const bytes = Uint8Array.from([0, 98, 254, 255])
  await mutate('replace', { filename: '原件.pdf', bytes })
  equal(model.last?.action, 'POST ' + path + '/update_by_file')
  const form = model.last?.value
  ok(form instanceof FormData)
  const file = form.get('file')
  ok(file instanceof Blob)
  equal((file as File).name, '原件.pdf')
  deepEqual(new Uint8Array(await file.arrayBuffer()), bytes)
  deepEqual(JSON.parse(String(form.get('data'))), settings)
  await mutate('reparse')
  const reparse = model.last?.value
  ok(reparse instanceof FormData)
  equal(reparse.has('file'), false)
  deepEqual(JSON.parse(String(reparse.get('data'))), settings)
  equal(model.requests.length, 4)
})

test('Dify 原文档归档、恢复、启停和元数据仅作用于选定 ID', async () => {
  const { state, mutate, model } = fixture('dify')
  model.reply = { result: 'success' }
  deepEqual(JSON.parse((await state()).metaFields ?? ''), { 负责人: '张三' })
  await mutate('metadata', { metaFields: '{"负责人":"李四"}' })
  deepEqual(model.last, { action: 'POST ' + docs + '/metadata', value: { operation_data: [{ document_id: document,
    metadata_list: [{ id: 'field', name: '负责人', value: '李四' }], partial_update: false }] } })
  await rejects(mutate('metadata', { metaFields: '{"不存在":"李四"}' }), /invalidRequest/)
  for (const action of ['archive', 'unarchive', 'disable', 'enable'] as const) {
    model.doc.archived = action === 'unarchive'
    model.doc.enabled = action !== 'enable'
    if (model.doc.archived) await rejects(mutate('delete'), /unsupportedAction/)
    await mutate(action)
    deepEqual(model.last, { action: 'PATCH ' + docs + '/status/' + (action === 'unarchive' ? 'un_archive' : action),
      value: { document_ids: [document] } })
  }
  equal(model.requests.length, 5)
})

test('Dify 问答分块分离问答并保留关键词，停用单独提交，删除只带一个原生 ID', async () => {
  const { state, mutate, model } = fixture('dify')
  model.doc.doc_form = 'qa_model'
  Object.assign(model.chunk, { content: '问题', answer: '完整回答', keywords: ['保留'] })
  model.reply = { data: model.chunk }
  equal((await state(chunkId)).content, '问题\n\n完整回答')
  match((await state(chunkId)).reason ?? '', /空行/)
  await rejects(mutate('editChunk', { chunkId, content: '只有问题' }), /invalidRequest/)
  const content = '新问题\n\n新答案\n\n第二段'
  const segment = { content: '新问题', answer: '新答案\n\n第二段' }
  await mutate('editChunk', { chunkId, content })
  deepEqual(model.last, { action: 'POST ' + segmentPath, value: { segment } })
  await mutate('disable', { chunkId })
  deepEqual(model.last, { action: 'POST ' + segmentPath, value: { segment: { enabled: false } } })
  model.reply = { data: [model.chunk] }
  await mutate('append', { content })
  deepEqual(model.last, { action: 'POST ' + path + '/segments', value: { segments: [segment] } })
  model.code = 204
  await mutate('deleteChunk', { chunkId })
  deepEqual(model.last, { action: 'DELETE ' + segmentPath, value: undefined })
})

test('Dify 父分块下增改删除子分块，拒绝跨父节点 ID', async () => {
  const { state, mutate, model } = fixture('dify')
  model.doc.doc_form = 'hierarchical_model'
  const child = { id: 'child', segment_id: chunkId, content: '子分块完整内容' }
  model.chunk.child_chunks = [child]
  const key = chunkId + ':child'
  const route = segmentPath + '/child_chunks'
  equal((await state(chunkId)).children?.[0].id, key)
  equal((await state(key)).content, child.content)
  model.reply = { data: child }
  await mutate('append', { chunkId, content: '新增' })
  deepEqual(model.last, { action: 'POST ' + route, value: { content: '新增' } })
  await mutate('editChunk', { chunkId: key, content: '更正' })
  deepEqual(model.last, { action: 'PATCH ' + route + '/child', value: { content: '更正' } })
  model.code = 204
  await mutate('deleteChunk', { chunkId: key })
  equal(model.last?.action, 'DELETE ' + route + '/child')
  child.segment_id = 'other'
  await rejects(state(key), /documentChanged/)
  equal(model.requests.length, 3)
})

test('RAGFlow 文档 PATCH 只发送用户选择的字段，不用删除后重建替代覆盖', async () => {
  const { state, mutate, model } = fixture('ragflow')
  const initial = await state()
  ok(!initial.actions.includes('replace'))
  await rejects(mutate('replace'), /unsupportedAction/)
  await rejects(mutate('rename', { title: '文档.pdf' }), /formatUnsupported/)
  const title = '新名称.md'
  model.reply = { id: document, dataset_id: dataset, name: title }
  await mutate('rename', { title })
  deepEqual(model.last, { action: 'PATCH ' + path, value: { name: title } })
  await mutate('disable')
  deepEqual(model.last, { action: 'PATCH ' + path, value: { enabled: 0 } })
  model.doc.enabled = false
  await mutate('enable')
  deepEqual(model.last, { action: 'PATCH ' + path, value: { enabled: 1 } })
  const meta = { 区域: ['华东', '西北'], 版次: 3 }
  await mutate('metadata', { metaFields: JSON.stringify(meta) })
  deepEqual(model.last, { action: 'PATCH ' + path, value: { meta_fields: meta } })
  const settings = JSON.parse(initial.parser ?? '')
  settings.chunk_method = 'book'
  await mutate('parser', { parser: JSON.stringify(settings) })
  deepEqual(model.last, { action: 'PATCH ' + path, value: { chunk_method: 'book' } })
  await rejects(mutate('parser', { parser: '{"enabled":0}' }), /invalidRequest/)
  equal(model.requests.length, 5)
})

test('RAGFlow 管线重跑显式清除旧解析结果，普通重跑和停止仅指定当前文档', async () => {
  const { state, mutate, model } = fixture('ragflow')
  model.reply = null
  equal((await mutate('reparse')).status, 'processing')
  const value = { document_ids: [document] }
  deepEqual(model.last, { action: 'POST ' + base + '/chunks', value })
  model.doc.pipeline_id = '管线'
  await mutate('reparse')
  deepEqual(model.last, { action: 'POST /documents/ingest', value: { doc_ids: [document], run: '1', delete: true } })
  model.doc.ingestion_status = 'RUNNING'
  ok(!(await state()).actions.includes('reparse'))
  await mutate('stop')
  deepEqual(model.last, { action: 'DELETE ' + base + '/chunks', value })
})

// 改编 RAGFlow TestChunkRemoveUsesRouteIDs、TestChunkHandlerUpdateChunkUsesPathIDs 和异步响应测试。
test('RAGFlow 社区版权限占位 0 交由上游授权，分块编辑不发送企业版锁参数', async () => {
  const { mutate, model } = fixture('ragflow')
  model.doc.operator_permission = 0
  model.reply = { status: 'processing' }
  const content = '社区版改动'
  equal((await mutate('editChunk', { chunkId, content })).status, 'processing')
  deepEqual(model.last, { action: 'PATCH ' + chunkPath, value: { content } })
})

test('RAGFlow 分块修改提交原版本，异步回执不报完成，零条删除不报成功', async () => {
  const { mutate, model } = fixture('ragflow')
  model.reply = { status: 'processing' }
  const content = '更新内容'
  equal((await mutate('editChunk', { chunkId, content })).status, 'processing')
  deepEqual(model.last, { action: 'PATCH ' + chunkPath, value: { content, expected_version: 3 } })
  await mutate('disable', { chunkId })
  deepEqual(model.last, { action: 'PATCH ' + chunkPath, value: { available: false, expected_version: 3 } })
  model.reply = { status: 'processing', chunk: { id: 'new', document_id: document, dataset_id: dataset } }
  equal((await mutate('append', { content })).status, 'processing')
  deepEqual(model.last, { action: 'POST ' + path + '/chunks', value: { content } })
  model.reply = { deleted_count: 0 }
  await rejects(mutate('deleteChunk', { chunkId }), /writeUncertain/)
  model.reply = { deleted_count: 1 }
  await mutate('deleteChunk', { chunkId })
  deepEqual(model.last, { action: 'DELETE ' + path + '/chunks', value: { chunk_ids: [chunkId] } })
})

for (const kind of ['ragflow', 'dify'] as const) {
  const dify = kind === 'dify'
  test(kind + ' 使用原生分块 ID，按 ID 回读全文，校验归属，正文变化或文档变化后拒绝提交', async () => {
    const { adapter, current, state, mutate, model } = fixture(kind)
    const items = (await adapter.listChunks(current, nodeId)).items
    equal(items[0].id, chunkId)
    const chunk = await state(items[0].id)
    equal(chunk.content, '完整分块')
    model.chunk[dify ? 'content' : 'content_with_weight'] = '同时修改'
    await rejects(mutate('deleteChunk', { chunkId, expectedVersion: chunk.version }), /documentChanged/)
    model.chunk[dify ? 'document_id' : 'doc_id'] = 'other'
    await rejects(state(chunkId), /documentChanged/)
    await rejects(state('../other'))
    const doc = await state()
    await rejects(mutate('deleteChunk'), /unsupportedAction/)
    await rejects(mutate('delete', { chunkId: '' }))
    model.doc.updated_at = 78
    await rejects(mutate('delete', { expectedVersion: doc.version }), /documentChanged/)
    model.doc.dataset_id = 'other'
    await rejects(mutate('delete'), /documentChanged/)
    equal(model.requests.length, 0)
  })

  test(kind + ' 同名、撤权、拒绝、非预期回执与超时均不重复写入', async () => {
    const { state, mutate, model } = fixture(kind)
    const title = '已存在.md'
    model.names = [{ id: 'other', name: title }]
    await rejects(mutate('rename', { title }), /documentExists/)
    const { version } = await state()
    if (dify) model.info.provider = 'external'
    else model.doc.operator_permission = 1
    await rejects(mutate('delete', { expectedVersion: version }), /writeDenied/)
    equal(model.requests.length, 0)
    if (dify) model.info.provider = 'vendor'
    else model.doc.operator_permission = 8
    model.code = 403
    await rejects(mutate('delete'), /writeDenied/)
    model.code = 504
    await rejects(mutate('delete'), /writeUncertain/)
    model.code = 200
    model.reply = dify ? { result: 'not-deleted' } : { deleted: 0 }
    await rejects(mutate('delete'), /writeUncertain/)
    model.reply = dify ? { document: { id: 'other', name } } : { id: 'other', name }
    await rejects(mutate('rename', { title: name }), /writeUncertain/)
    equal(model.requests.length, 4)
  })

  test(kind + ' 实际 Worker 与受限 HTTP 验证密封凭据、确认绑定、防重放、精确 DELETE 和空回执', async () => {
    const writes: { route: string; data: string }[] = []
    const server = createServer(async (req, res) => {
      const route = new URL(req.url ?? '', 'http://localhost').pathname
      if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end()
      if (req.method === 'GET') {
        const doc = { id: document, dataset_id: dataset, name, status: '1', enabled: true, indexing_status: 'completed' }
        return res.end(JSON.stringify(dify ? (route === '/v1' + base ? { id: dataset } : doc)
          : { code: 0, data: { docs: [doc] } }))
      }
      let data = ''
      for await (const block of req) data += block
      writes.push({ route: req.method + ' ' + route, data })
      if (dify) return res.writeHead(204).end()
      return res.end(JSON.stringify({ code: 0, data: { deleted: 1 } }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      ok(address && typeof address !== 'string')
      const origin = 'http://127.0.0.1:' + address.port
      const auth = { source: source(kind).id, generation: randomUUID() }
      const vault_key = randomBytes(32).toString('hex')
      const vault_input = JSON.stringify({ source: auth.source, version: 2, revision: auth.generation, kind,
        name: '示例库', privateOrigin: origin, url: origin, credential: token })
      const reply = await execute({ method: 'vault/seal', params: auth, cindy: { secrets: { vault_key, vault_input } } })
      ok(reply.ok)
      const { sealed } = reply.value as { sealed: string }
      const run = (operation: string, params: Fields) => execute({ method: 'vault/' + operation,
        params: { ...auth, sealed, ...params }, cindy: { secrets: { vault_key } } })
      const change = (phase: string, params: Fields) => run('mutateDocument', { phase, ...params })
      const inspect = await run('inspectDocument', { nodeId })
      ok(inspect.ok)
      const { version } = inspect.value as { version: string }
      const begin = await change('begin', { nodeId, action: 'delete', expectedVersion: version, size: 0 })
      ok(begin.ok)
      const { uploadId } = begin.value as { uploadId: string }
      const review = await change('review', { uploadId })
      ok(review.ok)
      const { challenge, body } = review.value as { challenge: string; body: string }
      ok(body.includes(name) && !body.includes(token))
      equal((await change('commit', { uploadId, challenge: randomUUID() })).ok, false)
      equal(writes.length, 0)
      const result = await change('commit', { uploadId, challenge })
      ok(result.ok)
      deepEqual(result.value, { status: 'completed', documentId: nodeId })
      equal((await change('commit', { uploadId, challenge })).ok, false)
      covered(kind, 'delete')
      deepEqual(writes, [{ route: 'DELETE ' + (dify ? '/v1' + path : '/api/v1' + docs),
        data: dify ? '' : JSON.stringify({ ids: [document] }) }])
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
}

const covered = coverage('dify', 'ragflow');
