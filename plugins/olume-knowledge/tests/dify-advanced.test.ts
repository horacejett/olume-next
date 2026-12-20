import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { manageLibrary, stageLibrary } from '../node/library-management.js'
import { createRagAdapter } from '../node/rag-apis.js'
import type { KnowledgeSource, LibraryInput } from '../node/types.js'
import { recordManagement } from './library-coverage.js'

const dataset = '/datasets/books'
const docs = dataset + '/documents'
const doc = docs + '/article'
const segment = doc + '/segments/segment'
const node = { document: 'books:article' }
const source: KnowledgeSource = { id: 'ks_' + 'a'.repeat(24), name: '隔离验收', type: 'dify', baseUrl: 'https://kb.example',
  authMode: 'bearer', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '' }

// 复现 Dify 1.21 的 SegmentDetailResponse、ChildChunkListResponse 和 DocumentAndBatchResponse。
// 用真实 SDK 发起请求，只有受限传输最末端使用隔离响应。
function fixture() {
  const secret = randomUUID()
  const model = {
    base: { id: 'books', provider: 'vendor', name: '知识库' },
    doc: { id: 'article', name: '设备手册', dataset_id: 'books', doc_form: 'hierarchical_model', doc_language: 'Chinese',
      indexing_status: 'completed', updated_at: 1 },
    segment: { id: 'segment', content: '正文', document_id: 'article', enabled: true, keywords: ['初始'] },
    mode: '', writes: [] as { path: string; data: unknown }[], queries: [] as unknown[], pages: [] as string[],
  }
  const adapter = createRagAdapter('dify', async (target, init) => {
    const url = new URL(String(target))
    equal(url.origin, 'https://kb.example')
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + secret)
    const path = url.pathname.slice('/v1'.length)
    if (init?.method === 'GET') {
      if (path === dataset) return Response.json(model.base)
      if (path === docs) return Response.json({ data: [model.doc], total: 1 })
      if (path === doc) return Response.json(model.doc)
      if (path === doc + '/segments') return Response.json({ data: [model.segment], total: 1 })
      if (path === segment) return Response.json({ data: model.segment })
      equal(path, segment + '/child_chunks')
      const page = Number(url.searchParams.get('page'))
      model.pages.push(String(page))
      return Response.json({ data: [{ id: model.mode === 'duplicate' ? 'id' : 's' + page, content: '内容' + page,
        segment_id: model.mode === 'scope' ? 'other' : 'segment' }], page, total: 2, limit: 1, total_pages: 2 })
    }
    equal(init?.method, 'POST')
    const data = JSON.parse(String(init.body instanceof FormData ? init.body.get('data') : init.body))
    if (path === dataset + '/retrieve') {
      model.queries.push(data)
      return Response.json({ records: model.base.provider === 'external'
        ? [{ score: 0.94, title: '远程知识', content: '远程内容', metadata: { credentials: secret } }]
        : [{ score: 0.92, segment: { ...model.segment, document: { ...model.doc, credentials: secret } } }] })
    }
    model.writes.push({ path, data })
    if (path === segment) return Response.json({ data: { ...model.segment, ...data.segment } })
    if (path === doc + '/update_by_file') {
      ok(init.body instanceof FormData)
      ok(!init.body.has('file'))
    } else equal(path, dataset + '/document/create_by_text')
    return Response.json({ document: model.doc, batch: 'batch-1' })
  }, secret)
  async function review(action: string, values: LibraryInput['values']) {
    const stage = stageLibrary({ baseId: 'books', action })
    const bytes = Buffer.from(JSON.stringify(values))
    const before = model.writes.length
    const preview = await manageLibrary(adapter, source, stage, bytes, 'preview', false)
    equal(model.writes.length, before)
    ok('readOnly' in preview)
    ok(!JSON.stringify(preview).includes(secret))
    if (preview.readOnly) recordManagement('dify', action)
    return { preview, commit: async () => {
      const result = await manageLibrary(adapter, source, stage, bytes, 'commit', false)
      ok('status' in result)
      ok(!JSON.stringify(result).includes(secret))
      if (result.status !== 'partial') recordManagement('dify', action)
      return result
    } }
  }
  return { adapter, model, review }
}

test('内外知识库可按次指定检索、重排及附件，未携带原始密钥及响应元数据', async () => {
  const { review, model } = fixture()
  const options = { retrieval_model: { search_method: 'hybrid_search', top_k: 20 }, attachment_ids: ['att'] }
  const test = await review('difyRetrieve', { settings: JSON.stringify(options) })
  match(JSON.stringify(test.preview), /设备手册.*正文/u)
  deepEqual(model.queries[0], options)
  model.base.provider = 'external'
  const external = { external_retrieval_model: { top_k: 8 } }
  const result = await review('difyRetrieve', { query: '查找', settings: JSON.stringify(external) })
  match(JSON.stringify(result.preview), /远程内容/u)
  deepEqual(model.queries[1], { ...external, query: '查找' })
  await rejects(review('difyReprocess', node), /writeDenied/)
  await rejects(review('difyRetrieve', { settings: '{"external_retrieval_model":{"api_key":"secret"}}' }), /invalidRequest/)
})

test('原生文本入库先核对同名文档，禁止伪造覆盖目标和使用过期的确认', async () => {
  const { review, model } = fixture()
  const args = { name: '设备手册', text: '新正文', settings: '{"doc_language":"Chinese"}' }
  const first = await review('difyCreateText', args)
  match(first.preview.summary ?? '', /可能覆盖 1 篇/u)
  model.doc.updated_at++
  await rejects(first.commit(), /documentChanged/)
  await rejects(review('difyCreateText', { ...args, settings: '{"original_document_id":"other"}' }), /invalidRequest/)
  equal(model.writes.length, 0)
  equal((await (await review('difyCreateText', args)).commit()).status, 'processing')
  deepEqual(model.writes, [{ path: dataset + '/document/create_by_text', data: { name: args.name, text: args.text, doc_language: 'Chinese' } }])
})

test('调整原件解析参数保留文档类型和语言，提交后返回索引批次', async () => {
  const { review, model } = fixture()
  const settings = { process_rule: { mode: 'automatic' } }
  const task = await review('difyReprocess', { ...node, settings: JSON.stringify(settings) })
  const result = await task.commit()
  match(result.details![0], /batch-1/)
  deepEqual(model.writes[0], { path: doc + '/update_by_file', data: { name: '设备手册', doc_form: model.doc.doc_form, doc_language: 'Chinese', ...settings } })
})

test('修改分块属性前核对第二页子块，保证附件与关键词随请求提交', async () => {
  const { adapter, review, model } = fixture()
  const section = await adapter.inspectDocument(source, node.document, 'segment:s2')
  equal(section.content, '内容2')
  deepEqual(model.pages, ['1', '2'])
  const settings = { attachment_ids: ['img'], keywords: ['设备'], regenerate_child_chunks: true, content: '新正文' }
  const values = { ...node, segment: 'segment', settings: JSON.stringify(settings) }
  const stale = await review('difyUpdateSegment', values)
  model.segment.keywords = ['其他']
  await rejects(stale.commit(), /documentChanged/)
  equal((await (await review('difyUpdateSegment', values)).commit()).status, 'completed')
  deepEqual(model.writes, [{ path: segment, data: { segment: settings } }])
  for (const mode of ['duplicate', 'scope']) {
    model.mode = mode
    await rejects(review('difyUpdateSegment', values), /documentChanged/)
  }
})

test('上游知识库 SDK 长文本回归，10000、10001 和 50000 个中文字符都一次提交且不截断', async () => {
  const { review, model } = fixture()
  for (const size of [10000, 10001, 50000]) {
    const args = { name: '长文档', text: '音'.repeat(size) }
    const task = await review('difyCreateText', args)
    const before = model.writes.length
    equal((await task.commit()).status, 'processing')
    equal(model.writes.length, before + 1)
    deepEqual(model.writes.at(-1)?.data, args)
  }
})
