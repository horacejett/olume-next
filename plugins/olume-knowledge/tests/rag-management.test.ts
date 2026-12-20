import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execute } from '../node/operations.js'
import { test } from 'node:test'
import JSZip from 'jszip'
import { libraryCatalog, manageLibrary, stageLibrary } from '../node/library-management.js'
import { createRagAdapter } from '../node/rag-apis.js'
import type { KnowledgeSource, LibraryInput } from '../node/types.js'
import { recordManagement } from './library-coverage.js'

type Kind = 'ragflow' | 'dify'
type Values = LibraryInput['values']
type ObjectMap = Record<string, unknown>
const dataset = 'base-1'
const path = '/datasets/' + dataset
const docs = path + '/documents'
const ids = ['doc-1', 'doc-2']
const documents = ids.map(id => dataset + ':' + id)
const chunks = ['chunk-1', 'chunk-2']
const token = randomUUID()
const wikiKey = 'entity/notes/' + encodeURIComponent('手册')
const skill = encodeURIComponent('质检')
const config = { enabled: true, metadata: [{ key: '部门', type: 'string' }], built_in_metadata: [] }

function fixture(kind: Kind) {
  const dify = kind === 'dify'
  const source: KnowledgeSource = { type: kind, id: 'ks_' + '1'.repeat(24), name: '验收', baseUrl: 'https://kb.example/proxy',
    encryptedCredential: '', enabled: true, authMode: 'bearer', createdAt: '', updatedAt: '' }
  const prefix = '/proxy' + (dify ? '/v1' : '/api/v1')
  const field = { id: 'owner', name: '负责人', type: 'string', count: 2 }
  const info = { id: dataset, name: '手册库', permission: dify ? 'only_me' : 'me', operator_permission: 8, document_count: 2,
    updated_at: 17, provider: 'vendor', doc_metadata: [field], built_in_field_enabled: false }
  const titles = ['系统手册.md', '工艺手册.pdf']
  const entries = ids.map((id, index) => ({ id, name: titles[index], dataset_id: dataset, operator_permission: 8,
    updated_at: 1, status: '1', enabled: true, archived: false, indexing_status: 'completed', ingestion_status: 'DONE',
    doc_form: 'text_model', meta_fields: { 部门: '设备部' }, doc_metadata: [] }))
  const parts = chunks.map(id => ({ id, document_id: ids[0], content: '分块全文 ' + id, enabled: true }))
  const wiki = { page_type: 'entity', slug: 'notes/手册', title: '产品资料', content_md_rendered: '完整正文',
    can_edit: true, outlinks: ['其他页面'] }
  const writes: { method: string; route: string; data: unknown }[] = []
  const files: string[][] = []
  const lookups = new Map<string, (query: URLSearchParams) => unknown>()
  const space = [
    { id: 'src', type: 'folder', parent_id: 'root', name: '说明' },
    { id: 'dest', type: 'folder', parent_id: 'root', name: '归档' },
    { id: 'sub', type: 'folder', parent_id: 'src', name: '目录' },
    { id: 'a', type: 'doc', parent_id: 'sub', name: '新手.txt', size: 3, update_time: 2,
      kbs_info: [{ kb_id: dataset, kb_name: '手册库', document_id: 'doc-1' }] },
    { id: 'b', type: 'doc', parent_id: 'root', name: '说明.md', size: 5, update_time: 3 },
    { id: 'system', type: 'doc', parent_id: 'root', name: '系统.pdf', source_type: 'knowledgebase' },
    { id: 'v', type: 'virtual', parent_id: 'root', name: '虚拟文件' },
  ]
  const model = { info, entries, parts, wiki, writes, files, space, lookups, linkMode: '', reply: undefined as unknown,
    failAt: 0, failStatus: 403, get last() { return writes.at(-1) } }
  function get(route: string, query: URLSearchParams): unknown {
    const lookup = lookups.get(route)
    if (lookup) return lookup(query)
    if (route === '/files') {
      equal(dify, false)
      equal(query.has('access_user_id'), false)
      const parent = query.get('parent_id') ?? 'root'
      const index = Number(query.get('page')) - 1
      const children = space.filter(file => file.parent_id === parent)
      return { files: children.slice(index, index + 1), total: children.length, parent_folder: { id: 'root', name: '/' } }
    }
    if (route === '/datasets') return dify ? { data: [info, { id: 'base-2', name: '培训' }] } : [info, { id: 'base-2', name: '培训' }]
    if (route === path) return info
    if (route === '/datasets/base-2') return { ...info, id: 'base-2', name: '培训' }
    if (route === docs) {
      if (!dify && query.has('id')) return { docs: entries.filter(item => item.id === query.get('id')) }
      return dify ? { data: entries, has_more: false } : { docs: entries, total: entries.length }
    }
    if (route === '/datasets/tags') return [{ id: 'blue', type: 'knowledge', name: '蓝色', binding_count: '1' },
      { id: 'red', type: 'knowledge', name: '红色', binding_count: '0' }]
    if (route === path + '/tags') return { data: [{ id: 'blue', name: '蓝色' }], total: 1 }
    if (route === path + '/metadata') return { doc_metadata: info.doc_metadata, built_in_field_enabled: info.built_in_field_enabled }
    if (route === path + '/metadata/built-in') return { fields: [{ name: '创建者', type: 'string' }] }
    if (route === path + '/metadata/config') return config
    if (route === path + '/metadata/summary') return { summary: { 部门: ['设备部'] } }
    if (route === path + '/ingestions') return { total: 1, logs: [
      { id: 'log-1', document_name: titles[0], operation_status: 'DONE', dsl: { token: '不可外传' } }] }
    if (route === path + '/graph' || route.endsWith('/structure/graph')) return { nodes: [{ id: '设备' }], edges: [] }
    if (route === path + '/artifacts') return { items: [wiki], total: 1 }
    if (route === path + '/artifacts/' + wikiKey) return wiki
    if (route === path + '/skills') return { total: 1, tree: [{ title: '质量检查', kwd: '质检' }] }
    if (route === path + '/skills/' + skill) return { kwd: '质检', title: '质量检查', content_md: '质量要求', source_doc_ids: [ids[0]] }
    const chunksPath = docs + '/' + ids[0] + (dify ? '/segments' : '/chunks')
    if (route === chunksPath) return dify ? { data: parts } : { chunks: parts }
    if (route.startsWith(chunksPath + '/')) {
      const part = parts.find(item => item.id === route.split('/').at(-1))
      return dify ? { data: part } : part
    }
    if (dify && route.startsWith(docs + '/')) return entries.find(item => item.id === route.split('/').at(-1))
    throw new Error('未预期的读请求 ' + route)
  }

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    equal(url.origin, 'https://kb.example')
    ok(url.pathname.startsWith(prefix + '/'))
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + token)
    equal(init?.redirect, 'error')
    const route = url.pathname.slice(prefix.length)
    const method = String(init?.method)
    const data = typeof init?.body === 'string' ? JSON.parse(init.body) as ObjectMap : {}
    const wrap = (body: unknown) => Response.json(dify ? body : { code: 0, data: body })
    if (route === docs + '/download-zip') {
      equal(method, 'POST')
      const list = data.document_ids as string[]
      files.push(list)
      const zip = new JSZip()
      for (const id of list) zip.file(id + '.md', '原件 ' + id)
      return new Response(await zip.generateAsync({ type: 'arraybuffer' }), { headers: { 'content-type': 'application/zip' } })
    }
    if (!dify && method === 'GET' && (ids.some(id => route === docs + '/' + id) || /^\/files\/[ab]$/u.test(route))) {
      files.push([String(route.split('/').at(-1))])
      return new Response('原件 ' + files.at(-1)?.[0], { headers: { 'Content-Disposition': 'attachment; filename="file.txt"' } })
    }
    if (!dify && method === 'HEAD') {
      ok([path + '/skills', path + '/artifacts'].includes(route))
      return new Response(null, { status: route.endsWith('/skills') ? 404 : 200 })
    }
    if (!dify && method === 'GET' && ['/documents/doc-1/preview', '/documents/doc-1/thumbnail', '/documents/doc-1/images/base-1-x'].includes(route)) {
      return new Response('preview', { headers: { 'content-type': route.endsWith('preview') ? 'application/pdf' : 'image/png' } })
    }
    if (!dify && method === 'POST' && [path + '/search', '/datasets/search'].includes(route)) {
      if (route === path + '/search') deepEqual(data.document_ids, ids)
      else deepEqual(data.dataset_ids, [dataset, 'base-2'])
      equal(data.page, 2)
      equal(data.knn_top_k, 50)
      return wrap({ chunks: [{ dataset_id: dataset, content: '命中' }], total: 1 })
    }
    if (method === 'GET') return wrap(get(route, url.searchParams))
    writes.push({ method, route, data: init?.body instanceof FormData ? init.body : data })
    if (writes.length === model.failAt) return new Response(null, { status: model.failStatus })
    if (model.reply !== undefined) return wrap(model.reply)
    if (!dify && route === '/files' && method === 'POST') {
      const form = init?.body
      if (!(form instanceof FormData)) return wrap({ ...data, id: 'created' })
      return wrap(form.getAll('file').map((item, index) => ({
        id: 'f-' + index, parent_id: form.get('parent_id'), name: typeof item === 'string' ? item : item.name,
      })))
    }
    if (!dify && route === '/files/link-to-datasets') {
      model.linkMode = String(url.searchParams.get('mode'))
      return wrap(null)
    }
    if (!dify && (route === '/files/move' || (route === '/files' && method === 'DELETE'))) return wrap(null)
    if (route === '/datasets' && method === 'POST') return wrap({ id: 'created', name: data.name })
    if (route === '/datasets' && method === 'DELETE') return wrap({ success_count: (data.ids as string[]).length, errors: [] })
    if (route === path && method === (dify ? 'PATCH' : 'PUT')) return wrap({ ...info, ...data })
    if (route === docs && method === 'POST' || route.endsWith('/document/create_by_file')) {
      const created = { ...entries[0], id: 'created-' + writes.length }
      return wrap(dify ? { document: created } : [created])
    }
    if (dify) {
      if (method === 'DELETE' || route.endsWith('binding')) return new Response(null, { status: 204 })
      if (route === '/datasets/tags') return wrap({ id: data.tag_id ?? 'created', name: data.name })
      if (route === path + '/metadata' || route === path + '/metadata/owner') return wrap({ id: 'owner', name: data.name })
      if (route.endsWith('/update_by_file')) return wrap({ document: entries.find(item => route.includes(item.id)) })
      if (route.endsWith('/segments')) return wrap({ data: parts })
      if (route.includes('/segments/')) return wrap({ data: parts.find(item => route.endsWith(item.id)) })
      if (route.includes('/documents/status/') || route === docs + '/metadata' || route.includes('/metadata/built-in/')) return wrap({ result: 'success' })
    } else {
      if (route === docs) return wrap({ deleted: (data.ids as string[]).length })
      if (route === docs + '/batch-update-status') return wrap(Object.fromEntries(ids.map(id => [id, { status: data.status }])))
      if (route === docs + '/metadatas') return wrap({ matched_docs: 2, updated: 1 })
      if (route === '/documents/ingest' || route === path + '/chunks') return wrap(null)
      if (route === docs + '/apply-parser-config') return wrap({ dataset_id: dataset, total_documents: 2, updated_documents: 1 })
      if (route === path + '/embedding/check') return wrap({ summary: { kb_id: dataset, sampled: 2, valid: 2, avg_cos_sim: 0.97 } })
      if (route === path + '/metadata/config') return wrap(data)
      if (route.endsWith('/metadata/config')) return wrap({ id: route.split('/').at(-3), kb_id: dataset })
      if (route.endsWith('/structure/graph') || route.includes('/skills/') || route === path + '/skills') return wrap({ deleted: 1 })
      if (route === path + '/artifacts/' + wikiKey) return wrap({ ...wiki, ...data })
      if (route.endsWith('/chunks')) {
        if (method === 'DELETE') return wrap({ deleted_count: (data.chunk_ids as string[]).length })
        if (method === 'PATCH') return wrap(null)
        return wrap({ status: 'processing', chunk: { id: 'new', document_id: ids[0], dataset_id: dataset } })
      }
    }
    throw new Error('未预期的写请求 ' + method + ' ' + route)
  }
  const adapter = createRagAdapter(kind, transport, token)
  async function prepare(action: string, values: Values = {}, root = false) {
    const input: LibraryInput = { action, baseId: root ? undefined : dataset, values }
    const stage = stageLibrary({ ...input })
    const bytes = Buffer.from(JSON.stringify(values))
    const previous = writes.length
    const preview = await manageLibrary(adapter, source, stage, bytes, 'preview', false)
    ok('readOnly' in preview)
    equal(writes.length, previous)
    ok(!JSON.stringify(preview).includes(token))
    if (preview.readOnly) recordManagement(kind, input.action)
    const commit = async () => {
      const result = await manageLibrary(adapter, source, stage, bytes, 'commit', false)
      ok('status' in result)
      if (result.status !== 'partial') recordManagement(kind, input.action)
      return result
    }
    return { preview, commit }
  }
  async function run(action: string, values: Values = {}, root = false) {
    const { preview, commit } = await prepare(action, values, root)
    equal(preview.readOnly, false)
    const count = writes.length
    const result = await commit()
    ok(writes.length > count)
    return result
  }
  return { model, adapter, source, prepare, run }
}

for (const kind of ['dify', 'ragflow'] as const) {
  const dify = kind === 'dify'
  // Dify test_create_delegates_typed_settings 和 test_update_serializes_permission_and_retrieval_model。
  test(kind + ' 通过公共管理协议新建、读取、配置、删除指定库，拒绝同名和空目标', async () => {
    const { model, prepare, run } = fixture(kind)
    const settings = dify ? { retrieval_model: { search_method: 'semantic_search' } } : { parser_id: 'naive' }
    await run('createDataset', { name: '新资料', permission: model.info.permission, settings: JSON.stringify(settings) }, true)
    deepEqual(model.last, { method: 'POST', route: '/datasets', data: { ...settings, name: '新资料', permission: model.info.permission } })
    await rejects(prepare('createDataset', { name: '手册库', permission: model.info.permission }, true), /documentExists/)
    const read = await prepare('datasetInfo')
    await rejects(read.commit(), /invalidRequest/)
    await run('updateDataset', { name: '手册库', description: '新说明' })
    deepEqual(model.last, { method: dify ? 'PATCH' : 'PUT', route: path, data: { description: '新说明' } })
    await rejects(prepare('deleteDatasets', { datasets: [] }, true), /invalidRequest/)
    await run('deleteDataset')
    deepEqual(model.last, { method: 'DELETE', route: dify ? path : '/datasets', data: dify ? {} : { ids: [dataset] } })
    await run('deleteDatasets', { datasets: [dataset, 'base-2'] }, true)
    if (!dify) deepEqual(model.last?.data, { ids: [dataset, 'base-2'] })
    else equal(model.last?.route, '/datasets/base-2')
  })

  test(kind + ' 分批创建中文 Markdown、上传原件、只读导出原件及分块', async () => {
    const { model, run, prepare } = fixture(kind)
    const items = [{ name: '新建甲', text: '中文甲' }, { name: '新建乙', text: '中文乙' }]
    await run('batchCreate', { items: JSON.stringify(items) })
    const files = [{ name: '新文件.pdf', base64: 'AP8=' }, { name: '记录.docx', base64: 'AQI=' }]
    await run('batchUpload', { files: JSON.stringify(files) })
    equal(model.writes.length, 4)
    const form = model.last?.data
    ok(form instanceof FormData)
    const file = form.get('file')
    ok(file instanceof Blob)
    deepEqual(Array.from(new Uint8Array(await file.arrayBuffer())), [1, 2])
    const raw = await prepare('batchDownload', { documents })
    const zip = await JSZip.loadAsync(String(raw.preview.exportBase64), { base64: true })
    equal(Object.keys(zip.files).length, 2)
    deepEqual(model.files.flat(), ids)
    const content = await prepare('batchExport', { documents: [documents[0]] })
    match(content.preview.exportText ?? '', /分块全文/u)
    await rejects(prepare('batchUpload', { files: JSON.stringify([{ name: '../f.pdf', base64: 'AA==' }]) }))
    equal(model.writes.length, 4)
  })

  test(kind + ' 批量启停、重建、元数据和删除只作用于选中的文档', async () => {
    const { model, run } = fixture(kind)
    await run('batchDisable', { documents })
    deepEqual(model.last?.data, dify ? { document_ids: ids } : { doc_ids: ids, status: '0' })
    for (const doc of model.entries) doc.enabled = false
    await run('batchEnable', { documents })
    for (const doc of model.entries) doc.enabled = true
    if (dify) {
      await run('batchArchive', { documents })
      for (const doc of model.entries) doc.archived = true
      await run('batchUnarchive', { documents })
      equal(model.last?.route, docs + '/status/un_archive')
      for (const doc of model.entries) doc.archived = false
      await run('batchMetadata', { documents, metadata: '{"负责人":"张三"}' })
      deepEqual(model.last?.data, { operation_data: ids.map(document_id => ({ document_id, partial_update: true,
        metadata_list: [{ name: '负责人', id: 'owner', value: '张三' }] })) })
    } else {
      for (const doc of model.entries) doc.ingestion_status = 'RUNNING'
      await run('batchStop', { documents })
      deepEqual(model.last, { method: 'DELETE', route: path + '/chunks', data: { document_ids: ids } })
      for (const doc of model.entries) doc.ingestion_status = 'DONE'
      const updates = [{ key: '部门', value: '培训' }]
      await run('batchMetadata', { documents, updates: JSON.stringify(updates) })
      deepEqual(model.last?.data, { selector: { document_ids: ids }, updates, deletes: [] })
    }
    await run('batchReparse', { documents })
    if (!dify) deepEqual(model.last?.data, { doc_ids: ids, run: '1', delete: true })
    else equal(model.last?.route, docs + '/doc-2/update_by_file')
    await run('batchDelete', { documents })
    if (!dify) deepEqual(model.last?.data, { ids })
    else equal(model.last?.route, docs + '/doc-2')
  })

  test(kind + ' 动态回读分块，新增、启停、删除均按原生 ID，拒绝伪造选择', async () => {
    const { model, adapter, source, prepare, run } = fixture(kind)
    const document = documents[0]
    const state = await libraryCatalog(adapter, source, { baseId: dataset, action: 'batchDeleteChunks', selection: { document } })
    const fields = state.actions.find(item => item.id === 'batchDeleteChunks')?.fields
    deepEqual(fields?.find(item => item.key === 'chunks')?.options?.map(item => item.id), chunks)
    await rejects(prepare('batchDeleteChunks', { document, chunks: ['other'] }), /documentChanged/)
    await run('batchAddChunks', { document, items: JSON.stringify([{ content: '新甲' }, { content: '新乙' }]) })
    await run('batchDisableChunks', { document, chunks })
    for (const part of model.parts) part.enabled = false
    await run('batchEnableChunks', { document, chunks })
    if (!dify) deepEqual(model.last?.data, { chunk_ids: chunks, available: true })
    else deepEqual(model.last?.data, { segment: { enabled: true } })
    await run('batchDeleteChunks', { document, chunks })
    if (!dify) deepEqual(model.last?.data, { chunk_ids: chunks })
    else equal(model.last?.route, docs + '/doc-1/segments/chunk-2')
  })

  test(kind + ' 确认后文档版本、权限或所属库变化不会误删；网络结果不明不重试', async () => {
    const { model, prepare, run } = fixture(kind)
    const stale = await prepare('batchDelete', { documents })
    model.entries[0].updated_at++
    await rejects(stale.commit(), /documentChanged/)
    const denied = await prepare('deleteDataset')
    model.info.operator_permission = 1
    await rejects(denied.commit(), /writeDenied/)
    model.info.operator_permission = 8
    await rejects(prepare('batchDelete', { documents: ['other:doc-1'] }), /writeDenied/)
    await rejects(prepare('batchDelete', { documents: [] }), /invalidRequest/)
    equal(model.writes.length, 0)
    model.failAt = 1
    model.failStatus = 504
    await rejects(run('deleteDataset'), /writeUncertain/)
    equal(model.writes.length, 1)
  })
}

// Dify 官方 test_list_tags_uses_workspace_context、test_delete_tag_enforces_knowledge_type。
test('Dify 工作区标签与知识库绑定分开执行，列表允许官方顶层数组，204 回执不再解析为 JSON', async () => {
  const { model, run } = fixture('dify')
  await run('createTag', { name: '特色标签' }, true)
  deepEqual(model.last, { method: 'POST', route: '/datasets/tags', data: { name: '特色标签' } })
  await run('renameTag', { name: '蓝天', tag: 'blue' }, true)
  deepEqual(model.last, { method: 'PATCH', route: '/datasets/tags', data: { name: '蓝天', tag_id: 'blue' } })
  await run('bindTags', { tags: ['red'] })
  deepEqual(model.last?.data, { tag_ids: ['red'], target_id: dataset })
  await run('unbindTags', { tags: ['blue'] })
  deepEqual(model.last?.data, { tag_id: 'blue', target_id: dataset })
  await run('deleteTag', { tag: 'blue' }, true)
  deepEqual(model.last, { method: 'DELETE', route: '/datasets/tags', data: { tag_id: 'blue' } })
})

test('Dify 元数据字段增改删、内置字段开关和外部库隔离', async () => {
  const { model, run, prepare } = fixture('dify')
  const { preview } = await prepare('listFields')
  match(JSON.stringify(preview.details), /负责人/)
  await run('createField', { name: '产量', type: 'number' })
  deepEqual(model.last?.data, { name: '产量', type: 'number' })
  await run('renameField', { name: '管理人', field: 'owner' })
  deepEqual(model.last, { method: 'PATCH', route: path + '/metadata/owner', data: { name: '管理人' } })
  await run('deleteField', { field: 'owner' })
  equal(model.last?.method, 'DELETE')
  await run('enableBuiltins')
  equal(model.last?.route, path + '/metadata/built-in/enable')
  model.info.built_in_field_enabled = true
  await run('disableBuiltins')
  equal(model.last?.route, path + '/metadata/built-in/disable')
  model.info.provider = 'external'
  await rejects(prepare('batchDelete', { documents }), /writeDenied/)
  await rejects(prepare('deleteField', { field: 'owner' }), /writeDenied/)
})

test('Dify 多项删除中断时准确提示，结果不明不会继续提交后续项目', async () => {
  const { model, run } = fixture('dify')
  model.failAt = 2
  const result = await run('batchDelete', { documents })
  equal(result.status, 'partial')
  match(result.message, /已提交 1 项/)
  equal(model.writes.length, 2)
})

test('Dify 101 篇原件按官方百篇上限拆成两卷，不请求用户未选择的文件', async () => {
  const { model, prepare } = fixture('dify')
  for (let i = 3; i <= 101; i++) model.entries.push({ ...model.entries[0], id: 'doc-' + i })
  const input = model.entries.map(item => dataset + ':' + item.id)
  const { preview } = await prepare('batchDownload', { documents: input })
  deepEqual(model.files.map(list => list.length), [100, 1])
  const zip = await JSZip.loadAsync(String(preview.exportBase64), { base64: true })
  equal(Object.keys(zip.files).length, 2)
})

test('RAGFlow 全库同步设置不触发解析，模型检查在确认后提交，日志不带管线密钥', async () => {
  const { model, prepare, run } = fixture('ragflow')
  await run('applyParser')
  deepEqual(model.last, { method: 'POST', route: docs + '/apply-parser-config', data: {} })
  await run('checkEmbedding', { model: 'emb-1', count: '2' })
  deepEqual(model.last, { method: 'POST', route: path + '/embedding/check', data: { embd_id: 'emb-1', check_num: 2 } })
  const { preview } = await prepare('ingestionLogs', { type: 'file' })
  ok(!JSON.stringify(preview).includes('不可外传'))
  equal(model.writes.length, 2)
  const stale = await prepare('applyParser')
  model.info.document_count++
  await rejects(stale.commit(), /documentChanged/)
  equal(model.writes.length, 2)
})

test('RAGFlow 库和文档元数据配置分离，图谱支持查看和仅删除指定文档的结果', async () => {
  const { model, prepare, run } = fixture('ragflow')
  await prepare('metadataSummary')
  await run('metadataConfig', { config: JSON.stringify(config) })
  deepEqual(model.last, { method: 'PUT', route: path + '/metadata/config', data: config })
  await run('documentMetadataConfig', { documents: [documents[0]], config: JSON.stringify(config) })
  deepEqual(model.last, { method: 'PUT', route: docs + '/doc-1/metadata/config', data: { metadata: config } })
  await prepare('graph')
  await prepare('documentGraph', { documents })
  await run('deleteGraph', { documents: [documents[1]] })
  deepEqual(model.last, { method: 'DELETE', route: docs + '/doc-2/structure/graph', data: {} })
})

test('RAGFlow 知识页支持中文多级路径，权限撤销、越界路径均禁止覆盖，技能限选定项', async () => {
  const { model, adapter, source, run, prepare } = fixture('ragflow')
  const values = { page: wikiKey, title: '手册', content: '# 新内容', links: '["相关"]' }
  const ui = await libraryCatalog(adapter, source, { baseId: dataset, action: 'editWiki', selection: { page: wikiKey } })
  equal(ui.actions.find(item => item.id === 'editWiki')?.fields?.find(field => field.key === 'content')?.value, '完整正文')
  const { preview } = await prepare('wikiPage', { page: wikiKey })
  match(preview.exportText ?? '', /完整正文/)
  await rejects(prepare('editWiki', { ...values, page: '../other' }), /documentChanged|invalidRequest/)
  const stale = await prepare('editWiki', values)
  model.wiki.can_edit = false
  await rejects(stale.commit(), /writeDenied/)
  model.wiki.can_edit = true
  await run('editWiki', values)
  deepEqual(model.last, { method: 'PUT', route: path + '/artifacts/' + wikiKey,
    data: { title: '手册', content_md: '# 新内容', outlinks: ['相关'], comments: '' } })
  await prepare('skills')
  await run('deleteSkills', { skills: [skill] })
  equal(model.last?.route, path + '/skills/' + skill)
  equal(model.last?.method, 'DELETE')
  equal(model.writes.length, 2)
})

for (const kind of ['dify', 'ragflow'] as const) {
  test(kind + ' 真实 Worker 回环管理库，异步预演、撤销、确认与挑战码重放隔离', async () => {
    const dify = kind === 'dify'
    const route = '/proxy' + (dify ? '/v1' : '/api/v1') + path
    const writes: { method: string; data: string }[] = []
    const server = createServer(async (req, res) => {
      if (req.headers.authorization !== 'Bearer ' + token || req.url !== route) return res.writeHead(403).end()
      if (req.method === 'GET') {
        const data = { id: dataset, name: '验收库', version: 13, document_count: 2 }
        return res.end(JSON.stringify(dify ? data : { code: 0, data }))
      }
      let data = ''
      for await (const chunk of req) data += chunk
      writes.push({ method: String(req.method), data })
      const updated = { id: dataset, name: '验收库', description: '更新说明' }
      return res.end(JSON.stringify(dify ? updated : { code: 0, data: updated }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      ok(address && typeof address === 'object')
      const privateOrigin = 'http://127.0.0.1:' + address.port
      const auth = { source: 'ks_' + '2'.repeat(24), generation: randomUUID() }
      const vault_key = randomBytes(32).toString('hex')
      const vault_input = JSON.stringify({ version: 2, revision: auth.generation, source: auth.source, privateOrigin,
        kind, url: privateOrigin + '/proxy', credential: token, name: '中文验收' })
      const reply = await execute({ method: 'vault/seal', params: auth, cindy: { secrets: { vault_key, vault_input } } })
      ok(reply.ok)
      const { sealed } = reply.value as { sealed: string }
      const invoke = (operation: string, params: ObjectMap) => execute({
        method: 'vault/' + operation, params: { ...auth, sealed, ...params }, cindy: { secrets: { vault_key } },
      })
      const mutate = (phase: string, params: ObjectMap) => invoke('mutateDocument', { phase, ...params })
      const list = await invoke('inspectDocument', { library: 'actions', baseId: dataset })
      ok(list.ok && JSON.stringify(list.value).includes('修改知识库设置'))
      async function preview() {
        const bytes = Buffer.from(JSON.stringify({ name: '验收库', description: '更新说明' }))
        const begin = await mutate('libraryBegin', { baseId: dataset, action: 'updateDataset', size: bytes.length })
        ok(begin.ok)
        const { uploadId } = begin.value as { uploadId: string }
        ok((await invoke('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') })).ok)
        const result = await mutate('libraryPreview', { uploadId })
        ok(result.ok && !JSON.stringify(result.value).includes(token))
        return uploadId
      }
      const first = await preview()
      ok((await invoke('createCancel', { uploadId: first })).ok)
      equal((await mutate('review', { uploadId: first })).ok, false)
      const uploadId = await preview()
      const review = await mutate('review', { uploadId })
      ok(review.ok)
      const { challenge, body } = review.value as { challenge: string; body: string }
      match(body, /验收库/)
      equal((await mutate('commit', { uploadId, challenge: randomUUID() })).ok, false)
      equal(writes.length, 0)
      const result = await mutate('commit', { uploadId, challenge })
      ok(result.ok && JSON.stringify(result.value).includes('completed'))
      equal((await mutate('commit', { uploadId, challenge })).ok, false)
      deepEqual(writes, [{ method: dify ? 'PATCH' : 'PUT', data: '{"description":"更新说明"}' }])
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
}

test('RAGFlow 从来源浏览多层文件空间，原生创建虚拟文件、文件夹并批量上传和下载', async () => {
  const { adapter, source, model, run, prepare } = fixture('ragflow')
  const initial = await libraryCatalog(adapter, source, {})
  ok(initial.actions.some(action => action.id === 'fileUpload' && action.fields?.some(field => field.refresh)))
  const ui = await libraryCatalog(adapter, source, { action: 'fileList', selection: {} })
  const folder = ui.actions.find(action => action.id === 'fileList')?.fields?.[0]
  ok(folder?.options?.some(option => option.id === 'sub' && option.title === '/说明/目录/'))
  const list = await prepare('fileList', { folder: 'sub' }, true)
  match(String(list.preview.details), /新手\.txt.*手册库/u)
  await run('createFolder', { folder: 'sub', name: '新目录' }, true)
  deepEqual(model.last, { method: 'POST', route: '/files', data: { parent_id: 'sub', type: 'folder', name: '新目录' } })
  await run('createVirtual', { folder: 'root', name: '新虚拟' }, true)
  deepEqual(model.last?.data, { parent_id: 'root', type: 'virtual', name: '新虚拟' })
  const files = JSON.stringify(['甲', '乙'].map(name => ({ name: name + '.txt', base64: Buffer.from(name).toString('base64') })))
  await run('fileUpload', { folder: 'dest', files }, true)
  const body = model.last?.data
  ok(body instanceof FormData)
  equal(body.get('parent_id'), 'dest')
  const uploaded = body.getAll('file')
  equal(uploaded.length, 2)
  ok(typeof uploaded[1] !== 'string')
  equal(uploaded[1].name, '乙.txt')
  equal(await uploaded[1].text(), '乙')
  const { preview } = await prepare('fileDownload', { entries: ['b', 'a'] }, true)
  const archive = await JSZip.loadAsync(String(preview.exportBase64), { base64: true })
  equal(await archive.file('2-新手.txt')?.async('string'), '原件 a')
  deepEqual(model.files, [['b'], ['a']])
  await rejects(prepare('fileDownload', { entries: ['v'] }, true), /documentChanged/)
  await rejects(prepare('createVirtual', { name: '../资料', folder: 'root' }, true), /invalidRequest/)
  await rejects(prepare('createFolder', { name: '说明', folder: 'root' }, true), /documentExists/)
  model.reply = []
  await rejects(run('fileUpload', { folder: 'dest', files }, true), /writeUncertain/)
})

// 对应 RAGFlow TestMoveFilesKeepsOriginalNameWhenFree 及 checkSourcesDisjoint。
test('RAGFlow 多文件移动保留原名，支持移动并更名，拒绝重复子项、跨目录循环、扩展名变化和同名', async () => {
  const { model, run, prepare } = fixture('ragflow')
  await run('moveFiles', { entries: ['src', 'b'], folder: 'dest' }, true)
  deepEqual(model.last, { method: 'POST', route: '/files/move', data: { src_file_ids: ['src', 'b'], dest_file_id: 'dest' } })
  await run('renameFile', { entry: 'a', name: '说明.txt', folder: 'dest' }, true)
  deepEqual(model.last?.data, { src_file_ids: ['a'], dest_file_id: 'dest', new_name: '说明.txt' })
  await run('renameFile', { entry: 'src', name: '手册' }, true)
  deepEqual(model.last?.data, { src_file_ids: ['src'], new_name: '手册' })
  await rejects(prepare('moveFiles', { entries: ['src'], folder: 'sub' }, true), /invalidRequest/)
  await rejects(prepare('moveFiles', { entries: ['src', 'a'], folder: 'dest' }, true), /invalidRequest/)
  await rejects(prepare('renameFile', { entry: 'a', name: '新手.exe' }, true), /formatUnsupported/)
  await rejects(prepare('renameFile', { entry: 'dest', name: '说明' }, true), /documentExists/)
  await rejects(prepare('moveFiles', { entries: ['root'], folder: 'dest' }, true), /documentChanged/)
  equal(model.writes.length, 3)
})

test('RAGFlow 文件追加关联、替换或解除全部关联，按实际叶子文件与库授权异步提交', async () => {
  const { model, run, prepare } = fixture('ragflow')
  const values = { entries: ['src', 'b'], datasets: ['base-2'], mode: 'add' }
  const result = await run('linkFiles', values, true)
  equal(result.status, 'processing')
  deepEqual(model.last, { method: 'POST', route: '/files/link-to-datasets', data: { file_ids: ['b', 'a'], kb_ids: ['base-2'] } })
  equal(model.linkMode, 'add')
  const replace = await prepare('linkFiles', { ...values, mode: 'replace' }, true)
  match(String(replace.preview.summary), /删除 1 篇关联文档/u)
  await replace.commit()
  equal(model.linkMode, 'replace')
  await run('unlinkFiles', { entries: ['src'] }, true)
  deepEqual(model.last?.data, { file_ids: ['a'], kb_ids: [] })
  equal(model.linkMode, 'replace')
  await rejects(prepare('linkFiles', { ...values, datasets: ['foreign'] }, true), /documentChanged/)
  await rejects(prepare('linkFiles', { ...values, datasets: [] }, true), /invalidRequest/)
  await rejects(prepare('unlinkFiles', { entries: ['b'] }, true), /invalidRequest/)
  model.info.operator_permission = 1
  await rejects(prepare('linkFiles', values, true), /writeDenied/)
  equal(model.writes.length, 3)
})

// 对应 RAGFlow TestDeleteFilesAuthorizesEveryDescendantBeforeDeleting。
test('RAGFlow 目录删除前复核后代及关联文档版本和权限，根目录和服务管理的文档不能被误删', async () => {
  const { model, prepare, run } = fixture('ragflow')
  const values = { entries: ['src', 'b'] }
  const pending = await prepare('deleteFiles', values, true)
  match(String(pending.preview.details), /将删除「手册库」中的「系统手册\.md」/u)
  model.space[3].update_time = 3
  await rejects(pending.commit(), /documentChanged/)
  const before = await prepare('deleteFiles', values, true)
  model.entries[0].updated_at++
  await rejects(before.commit(), /documentChanged/)
  const stale = await prepare('deleteFiles', values, true)
  model.entries[0].operator_permission = 1
  await rejects(stale.commit(), /writeDenied/)
  model.entries[0].operator_permission = 8
  for (const id of ['root', 'foreign', 'system']) {
    await rejects(prepare('deleteFiles', { entries: [id] }, true), /documentChanged/)
  }
  equal(model.writes.length, 0)
  await run('deleteFiles', values, true)
  deepEqual(model.last, { method: 'DELETE', route: '/files', data: { ids: ['src', 'b'] } })
})

test('RAGFlow 跨库标签与字段限定为来源可见库，多选传原生 dataset_ids，Dify 不打开这些平台接口', async () => {
  const { adapter, source, model, prepare } = fixture('ragflow')
  const root = await libraryCatalog(adapter, source, {})
  ok(root.actions.some(item => item.id === 'aggregateTags'))
  const isolated = fixture('dify')
  const dify = await libraryCatalog(isolated.adapter, isolated.source, {})
  ok(!dify.actions.some(item => item.id === 'aggregateTags' || item.id === 'templateGroups'))
  const datasets = [dataset, 'base-2']
  model.lookups.set('/datasets/tags/aggregation', query => {
    equal(query.get('dataset_ids'), datasets.join(','))
    return [{ value: '安全', count: 3 }]
  })
  model.lookups.set('/datasets/metadata/flattened', query => {
    equal(query.get('dataset_ids'), datasets.join(','))
    return { 部门: ['质量部', '技术部'] }
  })
  const tags = await prepare('aggregateTags', { datasets }, true)
  match(String(tags.preview.details), /安全 · 3 次/u)
  const fields = await prepare('flattenedMetadata', { datasets }, true)
  match(String(fields.preview.exportText), /质量部/u)
  await rejects(prepare('aggregateTags', { datasets: ['foreign'] }, true), /documentChanged/)
  await rejects(prepare('aggregateTags', { datasets }), /writeDenied/)
  await rejects(fields.commit(), /invalidRequest/)
  equal(model.writes.length, 0)
})

// 对应 TestGetDatasetCompilationStatus_NoRowIsIdle 和 TestArtifactGraph_InvalidTopNArgError。
test('RAGFlow 知识主题、编译状态、变更和图谱保留上游关键词与数量限制，只读权限可用', async () => {
  const { prepare, model } = fixture('ragflow')
  model.info.operator_permission = 1
  model.lookups.set(path + '/compilation/status', q => q.has('kind')
    ? { state: 'pending', kind: q.get('kind'), error: '稍后重试', inflight: 3, backlog: 2 }
    : { state: 'idle', inflight: 0, backlog: 0 })
  const idle = await prepare('compilationStatus', { kind: 'all' })
  match(String(idle.preview.details), /空闲/u)
  const wait = await prepare('compilationStatus', { kind: 'wiki' })
  match(String(wait.preview.details), /待处理.*稍后重试/u)
  ok(!String(wait.preview.details).includes('处理中'))
  model.lookups.set(path + '/artifacts/topics', q => {
    equal(q.get('keywords'), '质量 & 标准')
    return { total: 1, items: [{ topic: '部门/质检', title: '质检', page_count: 3 }] }
  })
  const topics = await prepare('wikiTopics', { keywords: '质量 & 标准' })
  match(String(topics.preview.details), /部门\/质检 · 3 页/u)
  model.lookups.set(path + '/artifacts/alteration', () => ({ removed: 1, newly_uploaded: 1, removed_doc_ids: ['old'],
    newly_uploaded_doc_ids: [ids[0]], eligible_doc_ids: ids, involved_doc_ids: [ids[1]] }))
  match(String((await prepare('wikiAlteration')).preview.details), /系统手册\.md/u)
  const graph = { entities: [{ name: '设备' }], relations: [{ from: '设备', to: '产线' }] }
  const totals = { total_entities: 2, total_relations: 1, returned_entities: 1, returned_relations: 1 }
  model.lookups.set(path + '/artifacts/graph', q => {
    equal(q.get('top_n'), '7')
    return { ...totals, ...graph }
  })
  match(String((await prepare('wikiGraph', { topN: '7' })).preview.details), /设备 → 产线/u)
  await rejects(prepare('wikiGraph', { topN: '1.5' }), /invalidRequest/)
  model.lookups.set(path + '/artifacts/structure', q => {
    equal(q.get('kind'), 'mind_map')
    return { ...totals, templates: [{ ...graph, template_name: '设备结构' }] }
  })
  match(String((await prepare('wikiStructure', { kind: 'mind_map' })).preview.details), /设备结构/u)
  await rejects(prepare('wikiStructure', { kind: 'unknown' }), /documentChanged/)
  equal(model.writes.length, 0)
})

test('RAGFlow 导航按真实分类逐级展开，编码中文和特殊符号，拒绝伪造路径和跨层选项', async () => {
  const { adapter, source, prepare, model } = fixture('ragflow')
  const category = '工业 & 技术'
  const child = '设备'
  const route = path + '/navigation'
  model.lookups.set(route, () => ({ total: 1, items: [{ type: 'nav_cluster', has_children: true, name: category }] }))
  model.lookups.set(route + '/' + encodeURIComponent(category) + '/children', () =>
    ({ total: 1, items: [{ type: 'nav_cluster', name: child, has_children: true, parent_kwd: category }] }))
  model.lookups.set(route + '/' + encodeURIComponent(child) + '/children', q => ({ total: 1, items: [
    { name: '手册', type: 'nav_doc', doc_id: ids[0], parent_kwd: child, matched_chapters: [q.get('keywords')] }] }))
  match(String((await prepare('navigation')).preview.details), /工业 & 技术/u)
  const form = await libraryCatalog(adapter, source, { action: 'navigationChildren', baseId: dataset, selection: { cluster: category } })
  const nested = form.actions.find(item => item.id === 'navigationChildren')?.fields?.find(field => field.key === 'cluster1')
  equal(nested?.options?.[0].id, child)
  const result = await prepare('navigationChildren', { cluster: category, cluster1: child, keywords: '维修' })
  match(String(result.preview.details), /设备.*手册.*维修/u)
  await rejects(prepare('navigationChildren', { cluster: '../foreign' }), /documentChanged/)
  await rejects(prepare('navigationChildren', { cluster: category, cluster1: '其他分类' }), /documentChanged/)
})

test('RAGFlow 论断按原始页长翻页，保留逐条引文、位置与分块归属，允许按模板和来源筛选', async () => {
  const { prepare, model } = fixture('ragflow')
  const base = docs + '/doc-1/structure/'
  model.lookups.set(base + 'graph', () => ({ templates: [{ template_id: 'claim', template_name: '论断' }] }))
  const offsets: number[] = []
  model.lookups.set(base + 'claims', q => {
    equal(q.get('limit'), '100')
    const offset = Number(q.get('offset'))
    offsets.push(offset)
    if (q.has('template_id')) {
      equal(q.get('template_id'), 'claim')
      equal(q.get('chunk_ids'), chunks[0])
    }
    return { offset, total: 101, limit: 100, claims: [{ name: '节点 ' + offset, source_chunk_ids: [chunks[0]],
      description: '论断正文', evidence: [{ quote: '引文 ' + offset, location: { page: 19 } }] }] }
  })
  const result = await prepare('documentClaims', { scope: 'all', documents: [documents[0]] })
  deepEqual(offsets, [0, 100])
  match(String(result.preview.details), /引文 100/u)
  match(String(result.preview.exportText), /"page": 19/u)
  const values = { scope: 'filter', document: documents[0], template: 'claim', chunks: [chunks[0]] }
  await prepare('documentClaims', values)
  deepEqual(offsets, [0, 100, 0, 100])
  await rejects(prepare('documentClaims', { ...values, chunks: ['foreign'] }), /documentChanged/)
  await rejects(prepare('documentClaims', { scope: 'all', documents: ['foreign:doc-1'] }), /writeDenied/)
  model.lookups.set(base + 'claims', () => ({ offset: 0, total: 120, limit: 100, claims: [] }))
  await rejects(prepare('documentClaims', { scope: 'all', documents: [documents[0]] }), /directoryChanged/)
})

// 对应 TestDatasetsHandlerListIngestionMessagesValidatesAndPages，首次返回 2、3，再按 before_id 回读 1。
test('RAGFlow 日志按原始事件游标提供明细，隔离管线 DSL、密钥和其他库日志，重复游标不无限重试', async () => {
  const { prepare, model } = fixture('ragflow')
  const logs = path + '/ingestions'
  const route = logs + '/log-1'
  const values = { type: 'file', log: 'log-1' }
  const events = [1, 2, 3].map(id => ({ id, ts: '12:00', event_type: 3, phase: 0, component: '解析器',
    message: '记录 ' + id + ' · Bearer ' + token, checkpoint: { secret: token } }))
  model.lookups.set(logs + '/summary', () => ({ doc_num: 12, chunk_num: 100, token_num: 2000, status: { DONE: 9 },
    download_status: { running_count: 2, done_count: 9, fail_count: 1 } }))
  model.lookups.set(route, () => ({ id: 'log-1', kb_id: dataset, progress: 0.3, dsl: { token }, latest_ingestion_event: events[2] }))
  model.lookups.set(route + '/progress', () => ({ status: 'running', percent: 30, current: 3, total: 10, chunk_num: 5, duration_s: 20, fallback: false }))
  model.lookups.set(route + '/messages', q => {
    equal(q.has('after_id'), false)
    equal(q.get('limit'), '200')
    if (!q.has('before_id')) return { run_count: 1, terminal: true, items: events.slice(1), oldest_id: 2, newest_id: 3, has_more_before: true }
    equal(q.get('before_id'), '2')
    return { run_count: 1, terminal: true, items: events.slice(0, 1), oldest_id: 1, newest_id: 1, has_more_before: false }
  })
  match(String((await prepare('ingestionSummary')).preview.details), /文档 12 篇/u)
  const detail = await prepare('ingestionDetail', values)
  ok(!String(detail.preview.exportText).includes('dsl'))
  match(String(detail.preview.details), /记录 3/u)
  match(String((await prepare('ingestionProgress', values)).preview.details), /30%/u)
  const result = await prepare('ingestionMessages', values)
  match(String(result.preview.details), /记录 1.*记录 2.*记录 3/u)
  await rejects(prepare('ingestionDetail', { ...values, log: '../unknown' }), /documentChanged/)
  await rejects(prepare('ingestionDetail', { ...values, type: 'datasource' }), /invalidRequest|documentChanged/)
  model.lookups.set(route, () => ({ id: 'log-1', kb_id: 'other' }))
  await rejects(prepare('ingestionDetail', values), /documentChanged/)
  model.lookups.set(route + '/messages', () => ({ items: events, oldest_id: 1, newest_id: 3, has_more_before: true }))
  await rejects(prepare('ingestionMessages', values), /directoryChanged/)
  equal(model.writes.length, 0)
})

test('RAGFlow 技能正文按名称回读，清空时区分所有者完整来源、部分可见及预演后变化', async () => {
  const { model, prepare, run } = fixture('ragflow')
  const read = await prepare('skillPage', { skill })
  match(String(read.preview.details), /质量要求/u)
  await rejects(prepare('skillPage', { skill: '../foreign' }), /documentChanged/)
  const pending = await prepare('clearSkills')
  match(String(pending.preview.summary), /整个知识库/u)
  model.info.operator_permission = 2
  await rejects(pending.commit(), /documentChanged/)
  equal(model.writes.length, 0)
  const visible = await prepare('clearSkills')
  match(String(visible.preview.summary), /仅逐项删除/u)
  await visible.commit()
  equal(model.last?.route, path + '/skills/' + skill)
  model.info.operator_permission = 8
  await run('clearSkills')
  equal(model.last?.method, 'DELETE')
  equal(model.last?.route, path + '/skills')
  model.info.document_count++
  match(String((await prepare('clearSkills')).preview.summary), /仅逐项删除/u)
  model.reply = { deleted: 0 }
  await rejects(run('clearSkills'), /writeUncertain/)
})

const groupsPath = '/compilation-template-groups'
function templateFixture() {
  const setup = fixture('ragflow')
  const entry = { id: 'group-1', name: '设备组', description: '说明', scope: 'file', update_time: 1, templates: [
    { id: 'old', name: '质检', kind: 'text', description: '', config: { prompt: '质量要求' } },
    { id: 'lost', name: '摘要', kind: 'text', description: '', config: { prompt: '简要说明' } },
  ] }
  const reads = setup.model.lookups
  reads.set(groupsPath, q => {
    equal(q.has('access_user_id'), false)
    return { total: 1, groups: [entry] }
  })
  reads.set(groupsPath + '/group-1', () => entry)
  reads.set('/compilation-templates/builtins', () =>
    [{ id: 'example', display_name: '风险分析', kind: 'text', config: { prompt: '找出风险' } }])
  reads.set('/compilation-templates/wiki-presets', () => [{ id: 'note', topic: '笔记', instruction: '分章节', example: '第一章' }])
  reads.set('/pipelines', query => {
    equal(query.get('type'), 'builtin')
    return { total: 1, canvas: [{ id: 'naive', title: '通用解析', filename: 'naive.json' }] }
  })
  reads.set('/pipelines/naive', () => ({ dsl: { components: [{ id: 'parser' }] } }))
  return { ...setup, entry }
}

test('RAGFlow 可从来源级打开内置模板、页面预设、模板组及受授权的内置管线', async () => {
  const { model, prepare, adapter, source } = templateFixture()
  const catalog = await libraryCatalog(adapter, source, {})
  for (const action of ['compilationTemplates', 'wikiPresets', 'templateGroups', 'templateGroup', 'pipelines', 'pipeline']) {
    ok(catalog.actions.some(item => item.id === action && item.readOnly))
  }
  match(String((await prepare('compilationTemplates', {}, true)).preview.details), /风险分析/u)
  match(String((await prepare('wikiPresets', {}, true)).preview.details), /分章节/u)
  match(String((await prepare('templateGroups', { scope: 'file' }, true)).preview.details), /设备组/u)
  match(String((await prepare('templateGroup', { group: 'group-1' }, true)).preview.details), /质量要求/u)
  match(String((await prepare('pipelines', {}, true)).preview.details), /通用解析/u)
  match(String((await prepare('pipeline', { pipeline: 'naive' }, true)).preview.exportText), /parser/u)
  await rejects(prepare('pipeline', { pipeline: '../another' }, true), /documentChanged/)
  await rejects(prepare('templateGroup', { group: 'other' }, true), /documentChanged/)
  equal(model.writes.length, 0)
})

// 对应 TestCompilationTemplateGroupHandlerSaveDedupesDuplicateName 和 UpdateAllowsTemplateName。
test('RAGFlow 创建采用内置配置及服务返回的避重名，组内增删改保持原模板 ID，删除前复核完整配置', async () => {
  const { model, adapter, source, run, prepare, entry } = templateFixture()
  const builtin = { name: '风险分析', kind: 'text', description: '', config: { prompt: '找出风险' } }
  model.reply = { id: 'created', name: '设备组(1)', templates: [builtin] }
  const created = await run('createTemplateGroup', { name: '设备组', builtins: ['example'] }, true)
  match(created.message, /设备组\(1\)/u)
  deepEqual(model.last, { method: 'POST', route: groupsPath, data: { name: '设备组', templates: [builtin] } })
  const ui = await libraryCatalog(adapter, source, { action: 'updateTemplateGroup', selection: { group: entry.id } })
  const editor = ui.actions.find(item => item.id === 'updateTemplateGroup')?.fields
  const raw = editor?.find(item => item.key === 'templates')?.value
  deepEqual(JSON.parse(String(raw)), entry.templates)
  const changed = { ...entry.templates[0], config: { prompt: '升级质检' } }
  const input = { group: entry.id, name: '设备新版', templates: JSON.stringify([changed]), builtins: ['example'] }
  model.reply = { ...entry, name: input.name, templates: [changed, builtin] }
  const { preview, commit } = await prepare('updateTemplateGroup', input, true)
  match(String(preview.details), /将删除「摘要」/u)
  await commit()
  deepEqual(model.last, { method: 'PUT', route: groupsPath + '/' + entry.id, data: { name: input.name, templates: [changed, builtin] } })
  const values = { group: entry.id }
  const stale = await prepare('deleteTemplateGroup', values, true)
  entry.templates[1].config.prompt = '其他人刚刚修改'
  await rejects(stale.commit(), /documentChanged/)
  equal(model.writes.length, 2)
  model.reply = null
  await run('deleteTemplateGroup', values, true)
  equal(model.last?.method, 'DELETE')
  equal(model.last?.route, groupsPath + '/' + entry.id)
})

test('RAGFlow 拒绝跨组 ID、同名项、混合 Wiki 与文档模板、权限拒绝或服务回执错误', async () => {
  const { model, run, prepare, entry } = templateFixture()
  const first = entry.templates[0]
  const update = (templates: unknown[]) => prepare('updateTemplateGroup', { group: entry.id, name: entry.name, templates: JSON.stringify(templates) }, true)
  await rejects(update([{ ...first, id: 'foreign' }]), /documentChanged/)
  await rejects(update([first, { ...first, id: undefined }]), /documentExists/)
  await rejects(update([first, { name: '页面', kind: 'wiki', config: {} }]), /invalidRequest/)
  await rejects(update([]), /invalidRequest/)
  equal(model.writes.length, 0)
  model.failAt = 1
  await rejects(run('deleteTemplateGroup', { group: entry.id }, true), /writeDenied/)
  model.reply = { ...entry, id: 'another' }
  await rejects(run('updateTemplateGroup', { group: entry.id, name: '新名称', templates: JSON.stringify(entry.templates) }, true), /writeUncertain/)
  equal(model.writes.length, 2)
})

test('RAGFlow 新版 Worker 通过同源代理读取中文主题、逐条事件及模板配置，用户确认前无修改', async () => {
  const prefix = '/proxy/api/v1'
  const runs = path + '/ingestions'
  const group = { id: 'group-1', name: '示例', templates: [{ id: 'templ', name: '归纳', description: '', kind: 'text', config: {} }] }
  const writes: ObjectMap[] = []
  const reads = new Set<string>()
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token || !req.url?.startsWith(prefix + '/')) return res.writeHead(403).end()
    const url = new URL(req.url, 'http://127.0.0.1')
    const route = url.pathname.slice(prefix.length)
    const respond = (data: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data }))
    if (req.method === 'GET') {
      reads.add(route)
      if (route === path) return respond({ id: dataset, name: '隔离知识库', operator_permission: 8 })
      if (route === path + '/artifacts/topics' && url.searchParams.get('keywords') === '资料 + 标准') {
        return respond({ total: 1, items: [{ topic: '质量体系/设备标准', page_count: 3 }] })
      }
      if (route === runs && url.searchParams.get('log_type') === 'dataset') {
        return respond({ total: 1, logs: [{ id: 'run', task_type: '重建', dataset_id: dataset }] })
      }
      if (route === runs + '/run/messages') return respond({ run_count: 2, oldest_id: 1, newest_id: 1, terminal: true,
        items: [{ id: 1, ts: '12:00', message: '已处理本次任务', checkpoint: { token } }], has_more_before: false })
      if (route === groupsPath) return respond({ total: 1, groups: [group] })
      if (route === groupsPath + '/group-1') return respond(group)
      if (route === '/compilation-templates/builtins') return respond([])
    }
    if (req.method === 'PUT' && route === groupsPath + '/group-1') {
      let data = ''
      for await (const part of req) data += part
      const values = JSON.parse(data)
      writes.push(values)
      return respond({ ...group, ...values })
    }
    return res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    ok(address && typeof address === 'object')
    const privateOrigin = 'http://127.0.0.1:' + address.port
    const auth = { source: 'ks_' + '7'.repeat(24), generation: randomUUID() }
    const vault_key = randomBytes(32).toString('hex')
    const vault_input = JSON.stringify({ version: 2, revision: auth.generation, source: auth.source, privateOrigin,
      kind: 'ragflow', url: privateOrigin + '/proxy', credential: token, name: '隔离知识库' })
    const reply = await execute({ method: 'vault/seal', params: auth, cindy: { secrets: { vault_key, vault_input } } })
    ok(reply.ok)
    const { sealed } = reply.value as { sealed: string }
    async function call(operation: string, params: ObjectMap) {
      const result = await execute({ method: 'vault/' + operation, params: { ...auth, sealed, ...params }, cindy: { secrets: { vault_key } } })
      ok(result.ok)
      ok(!JSON.stringify(result).includes(token))
      return result.value as ObjectMap
    }
    const mutate = (phase: string, params: ObjectMap) => call('mutateDocument', { ...params, phase })
    async function preview(action: string, values: Values, baseId?: string) {
      const bytes = Buffer.from(JSON.stringify(values))
      const { uploadId } = await mutate('libraryBegin', { action, baseId, size: bytes.length })
      await call('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') })
      const result = await mutate('libraryPreview', { uploadId })
      return { uploadId, result }
    }
    const topics = await preview('wikiTopics', { keywords: '资料 + 标准' }, dataset)
    match(String(topics.result.details), /质量体系\/设备标准/u)
    const history = await preview('ingestionMessages', { type: 'dataset', log: 'run' }, dataset)
    match(String(history.result.details), /已处理本次任务/u)
    const form = await call('inspectDocument', { library: 'actions', action: 'updateTemplateGroup', selection: { group: 'group-1' } })
    match(JSON.stringify(form), /归纳/u)
    const { uploadId } = await preview('updateTemplateGroup', { group: 'group-1', name: '新版' })
    const { challenge, body } = await mutate('review', { uploadId })
    match(String(body), /新版/u)
    equal(writes.length, 0)
    equal((await mutate('commit', { challenge, uploadId })).status, 'completed')
    deepEqual(writes, [{ name: '新版' }])
    ok(reads.has(groupsPath) && reads.has(groupsPath + '/group-1') && reads.has(runs + '/run/messages'))
  } finally {
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }
})

test('RAGFlow 以本人授权分页检索、查询知识编译成果和文件空间上级', async () => {
  const { prepare, model } = fixture('ragflow')
  const search = { question: '手册', filters: '{"page":2,"page_size":10,"knn_top_k":50}' }
  match(String((await prepare('searchDataset', { ...search, documents })).preview.exportText), /命中/u)
  await prepare('searchDatasets', { ...search, datasets: [dataset, 'base-2'] }, true)
  await rejects(prepare('searchDatasets', { ...search, datasets: [dataset], filters: '{"document_ids":["foreign"]}' }, true), /documentChanged/u)
  model.lookups.set('/system/doc-analyzers', () => [{ id: 'pdf' }])
  model.lookups.set('/components', query => { equal(query.get('category'), 'ingestion'); return [] })
  await prepare('parserCatalog', {}, true)
  await prepare('ingestionComponents', {}, true)
  model.lookups.set('/files/a/parent', () => ({ parent_folder: { id: 'sub' } }))
  model.lookups.set('/files/a/ancestors', () => ({ parent_folders: [{ id: 'src' }, { id: 'sub' }] }))
  await prepare('fileParents', { entry: 'a' }, true)
  model.lookups.set(path + '/artifacts', query => {
    equal(query.get('topic'), '制造')
    return { items: [{ ...model.wiki, slug: '手册/' + query.get('page') }], total: 2 }
  })
  equal((await prepare('wikiPages', { topic: '制造' })).preview.count, 2)
  match(String((await prepare('knowledgeAvailable')).preview.exportText), /暂无/u)
  equal(model.writes.length, 0)
})

test('RAGFlow 按库审核预览、缩略图、分块更新和解析任务', async () => {
  const { prepare, run, model } = fixture('ragflow')
  const doc = { document: documents[0] }
  model.lookups.set('/documents/doc-1', () => model.entries[0])
  model.lookups.set('/thumbnails', query => { deepEqual(query.getAll('doc_ids'), ids); return { 'doc-1': 'thumbnail' } })
  await prepare('documentInfo', doc)
  await prepare('documentThumbnails', { documents })
  const assets = await prepare('documentAssets', { ...doc, kind: 'preview' })
  const zip = await JSZip.loadAsync(String(assets.preview.exportBase64), { base64: true })
  equal(await zip.file('doc-1.pdf')?.async('text'), 'preview')
  await prepare('documentAssets', { ...doc, kind: 'thumbnail' })
  Object.assign(model.parts[0], { img_id: 'base-1-x' })
  await prepare('documentAssets', { ...doc, kind: 'image', chunk: chunks[0] })
  await prepare('chunkDetails', { ...doc, filters: '{"page":1,"available":true}' })
  const update = { ...doc, chunk: chunks[0], changes: '{"questions":["用途"],"tag_kwd":["索引"]}' }
  model.reply = { status: 'processing' }
  const pending = await prepare('editChunkFields', update)
  model.parts[0].content = '已变化'
  await rejects(pending.commit(), /documentChanged/u)
  await run('editChunkFields', update)
  deepEqual(model.last?.data, JSON.parse(update.changes))
  await rejects(prepare('editChunkFields', { ...update, changes: '{"document_id":"other"}' }), /invalidRequest/u)
  model.reply = { success_count: 2 }
  await run('startDocumentTasks', { documents })
  equal(model.last?.route, docs + '/parse')
  await run('stopDocumentTasks', { mode: 'list', documents })
  deepEqual(model.last, { method: 'POST', route: docs + '/stop', data: { document_ids: ids } })
  for (const entry of model.entries) entry.ingestion_status = 'RUNNING'
  await run('stopDocumentTasks', { mode: 'status', statuses: ['RUNNING'] })
  deepEqual(model.last?.data, { cancel_all: true, run_statuses: ['RUNNING'] })
  model.reply = { success_count: 1 }
  equal((await run('startDocumentTasks', { documents })).status, 'partial')
})
