// RAGFlow v1.1.0 的原生资料查询与文档任务。路由、授权与处理器证据见 knowledge-ragflow-018.md。
import JSZip from 'jszip'
import { row, rows, type Row } from './provider-read.js'
import { connectorActions, connectorPlan } from './rag-library-connectors.js'
import { allChunks } from './rag-library-batch.js'
import { base, pages, report } from './rag-library-reports.js'
import { action, completed, datasetInfo, jsonField, matches, object, plan, required, selected, selector,
  stringField, textField, verified, writable, type Context } from './rag-library-tools.js'
import type { LibraryField, LibraryOption } from './types.js'

const group = '检索和资料'
const documents: LibraryField = { key: 'documents', label: '选择文档', kind: 'documents', required: true }
const scoped = ['documentInfo', 'documentAssets', 'chunkDetails', 'editChunkFields']
const filters = ['page', 'page_size', 'knn_top_k', 'knn_num_candidates', 'top_k', 'similarity_threshold',
  'vector_similarity_weight', 'keywords_similarity_weight', 'rerank_id', 'rerank_candidates_count', 'keyword',
  'metadata_condition', 'meta_data_filter', 'cross_languages', 'use_kg', 'include_knowledge_compilation', 'knowledge_compilation_scope']
const searchFields = (c: Context) => c.dataset ? filters : [...filters, 'highlight', 'document_ids']
const chunkFields = ['content', 'important_keywords', 'questions', 'available', 'positions', 'image_base64',
  'image_update_mode', 'tag_kwd', 'tag_feas']
const statuses = [{ id: 'CREATED', title: '已创建' }, { id: 'SCHEDULED', title: '排队中' }, { id: 'RUNNING', title: '运行中' }]
const byStatus = (c: Context) => matches(c, 'stopDocumentTasks') && c.input.values.mode === 'status'

function local(c: Context, node: string) {
  const { dataset, document } = c.services.splitDoc(node)
  if (dataset !== c.dataset) throw new Error('writeDenied')
  return document
}

async function read(c: Context, node: string) {
  const id = local(c, node)
  const data = await c.services.readDocument(c.source, c.dataset, id)
  if (!data || data.id !== id || (data.dataset_id ?? data.kb_id) !== c.dataset) throw new Error('documentChanged')
  return data
}

export async function nativeActions(c: Context) {
  const search = [textField('question', '检索问题'),
    jsonField('filters', '分页和高级检索条件', { page: 1, page_size: 30 }, '可设置 ' + searchFields(c).join('、'))]
  if (!c.dataset) {
    const options = matches(c, 'searchDatasets') ? await c.services.listChildren(c.source) : []
    return [
      ...await connectorActions(c),
      action('searchDatasets', '跨库检索', group, '用上游检索模型搜索所选知识库，可导出本页命中记录。',
        [selector('datasets', '选择知识库', options.map(({ id, title }) => ({ id, title })), true), ...search], true),
      action('parserCatalog', '查看文档解析引擎', group, '查看当前服务可用的文档分析和表格识别引擎。', [], true),
      action('ingestionComponents', '查看解析组件', group, '查看服务支持的解析管线组件。', [], true),
    ]
  }
  const options = matches(c, ...scoped) ? await c.services.listChildren(c.source, c.dataset) : []
  const doc = selector('document', '选择文档', options.map(({ id, title }) => ({ id, title })))
  const image = matches(c, 'documentAssets') && c.input.values.kind === 'image'
  const node = stringField(c, 'document', true)
  const chunks: LibraryOption[] = []
  if (node && (image || matches(c, 'editChunkFields')) && options.some(item => item.id === node)) {
    for (const [id, text] of await allChunks(c, node)) chunks.push({ id, title: text.slice(0, 72) + ' · ' + id })
  }
  const chunk = selector('chunk', '选择分块', chunks, false, false)
  const mode = { ...selector('mode', '停止范围', [{ id: 'list', title: '指定文档' }, { id: 'status', title: '全库按状态' }]), value: 'list' }
  return [
    action('searchDataset', '检索当前库', group, '可限定文档、分数和召回范围，导出本页结果。',
      [...search, { ...documents, required: false }], true),
    action('wikiPages', '查询知识页面', group, '按主题、页面类型或关键词查找，并导出所有匹配页面的索引。',
      [{ key: 'topic', label: '主题' }, { key: 'page_type', label: '页面类型' }, { key: 'keywords', label: '关键词' }], true),
    action('knowledgeAvailable', '检查知识成果', group, '检查当前知识库是否已经生成知识页面和技能。', [], true),
    action('documentInfo', '查看文档详情', group, '查看文档名称、解析进度、分块和用量统计。', [doc], true),
    action('documentThumbnails', '查询文档缩略图', group, '导出所选文档的缩略图索引。', [documents], true),
    action('documentAssets', '下载预览和图片', group, '从当前文档下载预览、缩略图或指定分块的图片。', [doc,
      selector('kind', '资源类型', [{ id: 'preview', title: '预览文件' }, { id: 'thumbnail', title: '缩略图' },
        { id: 'image', title: '分块图片' }]), ...(image ? [chunk] : [])], true),
    action('chunkDetails', '筛选文档分块', group, '按页查阅和导出分块原始字段。', [doc, jsonField('filters', '分页和筛选条件',
      { page: 1, page_size: 30 }, '可设置 page、page_size、keywords、available、chunk_id_prefix、chunk_ids。')], true),
    action('editChunkFields', '修改分块字段', '批量分块', '仅覆盖指定的内容、标签、图片、位置或可用状态，可能影响检索。', [doc, chunk,
      jsonField('changes', '要覆盖的字段', {}, '可修改 ' + chunkFields.join('、'))]),
    action('startDocumentTasks', '创建文档解析任务', '后台解析任务', '为所选文档创建解析任务，可能重新生成索引和产生模型用量。', [documents]),
    action('stopDocumentTasks', '停止文档解析', '后台解析任务', '按文档或状态停止任务。全库模式将影响提交时所有符合所选状态的文档。',
      [mode, byStatus(c) ? selector('statuses', '选择要停止的状态', statuses, true, false) : documents]),
  ]
}

async function search(c: Context) {
  const ids = c.dataset ? [c.dataset] : selected(c, 'datasets')
  if (!c.dataset) for (const id of ids) await datasetInfo(c, id)
  const query = object(c, 'filters', searchFields(c), true)
  query.question = stringField(c, 'question')
  if (!c.dataset) {
    query.dataset_ids = ids
    if (query.document_ids !== undefined) {
      required(Array.isArray(query.document_ids) && query.document_ids.length)
      const pending = new Set(query.document_ids.map(c.services.part))
      for (const id of ids) {
        const docs = await c.services.listChildren(c.source, id)
        for (const doc of docs) pending.delete(c.services.splitDoc(doc.id).document)
        if (!pending.size) break
      }
      if (pending.size) throw new Error('documentChanged')
    }
  } else if (c.input.values.documents?.length) {
    const documents = selected(c, 'documents')
    for (const node of documents) await read(c, node)
    query.document_ids = documents.map(node => local(c, node))
  }
  const data = row(await c.request((c.dataset ? base(c) : '/datasets') + '/search', query))
  const results = rows(data.chunks ?? [])
  for (const item of results) {
    const id = item.dataset_id ?? item.kb_id
    if (id && !ids.includes(String(id))) throw new Error('writeDenied')
    const document = item.document_id ?? item.doc_id
    if (document && Array.isArray(query.document_ids) && !query.document_ids.includes(document)) throw new Error('writeDenied')
  }
  return report(c, '检索结果', data, results.map(item => String(item.content ?? item.content_with_weight ?? item.id)))
}

async function available(c: Context, kind: string) {
  try {
    const response = await c.services.resource(c.source, base(c) + '/' + kind, true)
    if (response.status !== 200) throw new Error('invalidResponse')
    return true
  } catch (error) {
    if (error instanceof Error && error.message === 'documentChanged') return false
    throw error
  }
}

async function assets(c: Context, document: string, chunkPath: string) {
  let kind = stringField(c, 'kind')
  if (kind === 'image') {
    const chunk = c.services.part(stringField(c, 'chunk'))
    const data = row(await c.request(chunkPath + '/' + chunk))
    if (data.id !== chunk || (data.document_id ?? data.doc_id) !== document ||
        (data.dataset_id ?? data.kb_id ?? c.dataset) !== c.dataset) throw new Error('documentChanged')
    const image = data.image_id ?? data.img_id
    if (typeof image !== 'string' || !/^[\w-]+(?:\.[\w-]+)*$/u.test(image)) throw new Error('formatUnsupported')
    kind = 'images/' + image
  } else required(kind === 'preview' || kind === 'thumbnail')
  const response = await c.services.resource(c.source, '/documents/' + document + '/' + kind)
  const mime = (response.headers.get('content-type') ?? '').split(';')[0]
  if (response.status !== 200 || /json|html/iu.test(mime)) throw new Error('formatUnsupported')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length) throw new Error('documentChanged')
  const ext = new Map([['application/pdf', 'pdf'], ['image/png', 'png'], ['image/jpeg', 'jpg'],
    ['image/webp', 'webp'], ['text/plain', 'txt']]).get(mime) ?? 'bin'
  const archive = new JSZip()
  archive.file(document + '.' + ext, bytes)
  return { ...plan(c, '文档预览资源', document, [mime + ' · ' + bytes.length + ' 字节']),
    exportName: '文档预览资源.zip', exportBase64: await archive.generateAsync({ type: 'base64' }) }
}

async function chunkPlan(c: Context, node: string, path: string) {
  const chunk = c.services.part(stringField(c, 'chunk'))
  const target = await c.services.inspectForBatch(c.source, node, chunk)
  const changes = object(c, 'changes', chunkFields)
  const keys = Object.keys(changes)
  required(keys.length && target.chunk)
  const version = target.chunk.version_int ?? target.chunk.version
  if (target.doc.operator_permission && typeof version === 'number' && Number.isSafeInteger(version) && version >= 0) {
    changes.expected_version = version
  }
  return plan(c, '覆盖「' + target.state.title + '」的分块 ' + chunk, [target.state.version, target.chunk],
    keys.map(key => key === 'image_base64' ? '更新图片' : key + ' → ' + JSON.stringify(changes[key])), async () => {
      const result = row(await c.request(path + '/' + chunk, changes, 'PATCH'))
      verified(result.status === 'processing')
      return completed('已提交分块更新，请稍后刷新。', true)
    })
}

async function tasks(c: Context) {
  const starting = matches(c, 'startDocumentTasks')
  const body: Row = {}
  const snapshots: unknown[] = []
  const titles: string[] = []
  if (byStatus(c)) {
    const filter = selected(c, 'statuses')
    const query = new URLSearchParams()
    for (const value of filter) {
      required(statuses.some(option => option.id === value))
      query.append('run_status', value)
    }
    const seen = new Set<string>()
    for (let page = 1; ; page++) {
      const response = row(await c.request(base(c) + '/documents?' + query + '&page_size=100&page=' + page))
      const docs = rows(response.docs)
      for (const doc of docs) {
        const id = c.services.part(doc.id)
        if (seen.has(id) || (doc.dataset_id ?? doc.kb_id) !== c.dataset ||
            !filter.includes(String(doc.ingestion_status))) throw new Error('directoryChanged')
        if (!writable(doc)) throw new Error('writeDenied')
        seen.add(id)
        titles.push(String(doc.name) + ' · ' + String(doc.ingestion_status))
        snapshots.push([id, doc.name, doc.ingestion_status, doc.update_time, doc.operator_permission])
      }
      if (response.total === seen.size) break
      if (!docs.length || typeof response.total !== 'number' || response.total < seen.size) throw new Error('directoryChanged')
    }
    body.cancel_all = true
    body.run_statuses = filter
  } else {
    const nodes = selected(c, 'documents')
    body.document_ids = nodes.map(node => local(c, node))
    for (const node of nodes) {
      const target = await c.services.inspectForBatch(c.source, node)
      titles.push(target.state.title)
      snapshots.push(target.state.version)
    }
  }
  const count = snapshots.length
  if (!count) throw new Error('documentChanged')
  const scope = byStatus(c) ? '全库' + statuses.filter(item => (body.run_statuses as string[]).includes(item.id)).map(item => item.title).join('、') : ''
  return plan(c, (starting ? '启动' : '停止') + scope + '共 ' + count + ' 篇文档的解析任务', snapshots, titles, async () => {
    const response = row(await c.request(base(c) + '/documents/' + (starting ? 'parse' : 'stop'), body))
    const success = response.success_count
    verified(typeof success === 'number' && success >= 0 && success <= count)
    if (success !== count || (Array.isArray(response.errors) && response.errors.length)) {
      return { status: 'partial', message: '服务确认处理 ' + success + ' 篇文档，请刷新任务核对，勿重复提交。' }
    }
    return completed(starting ? '已提交文档解析。' : '已提交停止请求。', true)
  }, count)
}

export async function nativePlan(c: Context) {
  if (matches(c, 'searchDataset', 'searchDatasets')) return search(c)
  if (!c.dataset) {
    if (c.input.action.startsWith('connector')) return connectorPlan(c)
    if (matches(c, 'parserCatalog')) return report(c, '文档解析引擎', await c.request('/system/doc-analyzers'))
    if (matches(c, 'ingestionComponents')) return report(c, '解析组件', await c.request('/components?category=ingestion'))
    return
  }
  if (matches(c, 'wikiPages')) {
    const query = new URLSearchParams()
    for (const field of ['page_type', 'topic', 'keywords']) {
      const value = stringField(c, field, true)
      if (value) query.set(field, value)
    }
    const pagesFound = await pages(c, '/artifacts?' + query, 'items')
    return report(c, '知识页面索引', pagesFound, pagesFound.map(item => item.title + ' · ' + item.page_type + '/' + item.slug))
  }
  if (matches(c, 'knowledgeAvailable')) return report(c, '知识成果', {
    知识页面: await available(c, 'artifacts') ? '已生成' : '暂无', 技能: await available(c, 'skills') ? '已生成' : '暂无',
  })
  if (matches(c, 'startDocumentTasks', 'stopDocumentTasks')) return tasks(c)
  if (matches(c, 'documentThumbnails')) {
    const query = new URLSearchParams()
    for (const node of selected(c, 'documents')) {
      await read(c, node)
      query.append('doc_ids', local(c, node))
    }
    const thumbnails = row(await c.request('/thumbnails?' + query))
    if (Object.keys(thumbnails).some(id => !query.getAll('doc_ids').includes(id))) throw new Error('writeDenied')
    return report(c, '缩略图索引', thumbnails)
  }
  if (!matches(c, ...scoped)) return
  const node = stringField(c, 'document')
  const document = local(c, node)
  const path = base(c) + '/documents/' + document + '/chunks'
  if (matches(c, 'editChunkFields')) return chunkPlan(c, node, path)
  await read(c, node)
  if (matches(c, 'documentInfo')) {
    const info = row(await c.request('/documents/' + document))
    if (info.id !== document || (info.dataset_id ?? info.kb_id) !== c.dataset) throw new Error('documentChanged')
    return report(c, '文档详情', Object.fromEntries(['id', 'name', 'type', 'size', 'token_num', 'chunk_num',
      'progress', 'progress_msg', 'ingestion_status', 'created_at', 'updated_at', 'parser_id', 'pipeline_id',
      'pipeline_version_id', 'pipeline_version_outdated', 'restored_version', 'process_begin_at', 'process_duration'].map(key => [key, info[key]])))
  }
  if (matches(c, 'documentAssets')) return assets(c, document, path)
  const filters = object(c, 'filters', ['page', 'page_size', 'keywords', 'available', 'chunk_id_prefix', 'chunk_ids'], true)
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, String(item))
  }
  const data = row(await c.request(path + '?' + query))
  for (const item of rows(data.chunks)) {
    if ((item.document_id ?? item.doc_id ?? document) !== document || (item.dataset_id ?? item.kb_id ?? c.dataset) !== c.dataset) {
      throw new Error('writeDenied')
    }
  }
  return report(c, '文档分块', data)
}
