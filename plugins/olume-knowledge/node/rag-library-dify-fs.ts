// Dify 2f409bc9 的 KnowledgeFS Service API。工作区密钥是否有指定控制空间权限由 Dify 在每次请求时判断。
import type { JsonObject, KnowledgeBaseClient, QueryParams } from 'dify-client'
import { row, rows, type Row } from './provider-read.js'
import { additions } from './rag-library-batch.js'
import { DifyDatasetClient } from './rag-library-dify-client.js'
import { spaceId, spacePath, spaceRoutes, type SpaceRoute } from './rag-library-dify-fs-routes.js'
import { checkInputs } from './rag-library-dify-pipeline.js'
import { action, jsonField, object, plan, required, selector, stringField, textField, verified, type Context } from './rag-library-tools.js'
import type { LibraryField } from './types.js'

const labels: Record<string, string> = {
  document_id: '文档编号', revision: '修订号', chunk_id: '分块编号', source_id: '数据源编号',
  job_id: '作业编号', task_id: '任务编号', run_id: '工作流运行编号', migration_id: '迁移编号',
  connection_id: '来源连接编号', trace_id: '追踪编号', batch_id: '删除批次号',
}
const examples: Record<string, Row> = {
  fsBulkDeleteDocuments: { documentIds: [] }, fsReindexDocuments: { documentIds: [] },
  fsUpdateDocumentMetadata: { patch: {} }, fsCreateQuery: { query: '' },
  fsCreateSource: { type: 'web', name: '', uri: '' }, fsImportPages: { pages: [] }, fsImportFiles: { files: [] },
  fsPlanResearchTask: { query: '' }, fsCreateResearchTask: { query: '' },
  fsImportSelectedSourceCrawl: { sourceUrls: [] }, fsImportSourceWorkflow: { kind: 'online-document-import', items: [] },
  fsCreateSourceConnection: { name: '', providerId: '', configuration: {} }, fsSelectCrawlPreviewPages: { pageIds: [] },
}
const effects: Record<string, string> = {
  fsBulkDeleteDocuments: '永久删除列出的原件，相关索引及任务可能失效。documentIds 填入原件编号数组。',
  fsUpdateDocumentMetadata: '在 patch 中填写要更改的属性。提交后将覆盖逻辑文档对应字段。',
  fsImportPages: '每页填写 workspaceId、pageId 和 type。可同时填写页面名称 name。',
  fsImportFiles: '每份文件填写 id 和 name，可填写 bucket 指定网盘分区。',
  fsCreateSource: '填写名称 name、类型 type 和地址 uri。已有连接请填 connectionId。',
  fsImportSourceWorkflow: '填写在线文档或网盘导入类型 kind。items 列出要导入的条目及提供方编号。',
  fsSelectCrawlPreviewPages: '使用 pageIds 列出的页面编号创建导入任务。',
  fsReindexDocuments: '重新生成索引。指定 documentIds 或只填 {"all":true} 重建整个空间，可能产生费用。',
  fsDeleteSource: '删除数据源。请明确选择保留已有资料，或连同资料一起删除。',
  fsUpdateSettings: '修改整个空间的模型或检索设置，可能需要迁移已有数据。',
  fsCreateSourceConnection: '只允许已授权的端点绑定。请勿填写账号、密码或令牌。',
  fsUploadQueryImage: '仅向当前 Dify 空间上传一张 PNG、JPEG、GIF 或 WebP。图片编号可用于问答。',
  fsCreateQuery: '使用当前空间的模型，可能产生费用。图片引用格式为 queryImages 数组，每项填写 uploadFileId。',
  fsCreateResearchTask: '创建后台研究任务，可能产生费用。可填写 budgetUsd 设置美元预算。',
  fsUpdateSourceSyncPolicy: '设置自动同步。enabled 为是否启用，mode 可选 manual、interval 或 custom。',
}
function parameters(route: SpaceRoute) {
  return Array.from(route.path.matchAll(/:(\w+)/gu), match => match[1])
}

export function spaceActions() {
  return spaceRoutes.map(route => {
    const read = route.method === 'GET'
    const fields: LibraryField[] = [textField('control_space_id', '控制空间 ID', undefined,
      '填写 Dify 已向当前密钥授权的 KnowledgeFS 控制空间 ID。请勿使用普通知识库 ID。')]
    for (const key of parameters(route)) fields.push(textField(key, labels[key]))
    if (route.id === 'fsDeleteSource') fields.push(selector('documents', '关联文档处理方式',
      [{ id: 'keep', title: '保留文档' }, { id: 'cascade', title: '一并删除文档' }], false, false))
    else if (route.id === 'fsResolveDocumentReference') fields.push(textField('document_asset_id', '原件编号'),
      textField('document_asset_version', '原件版本号'))
    else if (route.query) fields.push(jsonField('filter', '筛选条件（自动读取后续页）', {}, '可填写 ' + route.query.split(' ').join('、')))
    if (route.fields) fields.push(jsonField('settings', route.label + '参数', examples[route.id] ?? {},
      '可填写 ' + route.fields.split(' ').join('、') + '。版本号自动核对，请勿填写密钥。'))
    if (route.id === 'fsUploadQueryImage') fields.push({ key: 'files', kind: 'files', label: '选择一张图片', required: true })
    const effect = effects[route.id] ?? (read ? '查看授权空间内的资料。' : route.method === 'DELETE'
      ? '将在指定空间' + route.label + '，已经执行的步骤无法撤销。'
      : '将在指定空间' + route.label + '，可能调用已配置的服务并产生费用。')
    return action(route.id, route.label, 'KnowledgeFS · ' + route.group, effect, fields, read)
  })
}

// 配置仅保留 Dify 侧持有的非密钥引用。拒绝用户经 JSON 注入鉴权、路由或空间信息。
const sensitive = /password|secret|token|authorization|credential|cookie|private[_-]?key|api[_-]?key|signature|access[_-]?key|bearer/iu
function inspect(value: unknown) {
  if (typeof value === 'string') {
    required(!/^Bearer\s/iu.test(value) && !/[?&](?:[^=]*signature|access_token|api_key|token)=/iu.test(value))
  } else if (value && typeof value === 'object') {
    for (const [key, content] of Object.entries(value)) {
      required(!sensitive.test(key) && !/^(?:headers|control_?space_?id|knowledge_?space_?id)$/iu.test(key))
      inspect(content)
    }
  }
}

function report(item: Row) {
  return JSON.stringify(item, (key, value: unknown) => {
    if (sensitive.test(key) || /^(?:configuration|object_?key|headers|debug|stack|raw|signed_?url|cursor|next_?cursor)$/iu.test(key)) return
    if (typeof value === 'string') {
      if (/^Bearer\s/iu.test(value)) return
      if (/^https?:\/\//iu.test(value)) {
        try {
          const url = new URL(value)
          return url.origin + url.pathname
        } catch { return }
      }
    }
    return value
  }, 2)
}

// 报告以中文显示常用字段。保留未知字段和嵌套记录，另存时使用未经重命名的脱敏数据。
const resultLabels: Record<string, string> = {
  ...labels, id: '编号', name: '名称', filename: '文件名', version: '版本', type: '类型', mode: '模式',
  status: '状态', title: '标题', total: '共计', count: '数量', enabled: '已启用', created_at: '创建时间',
  updated_at: '更新时间', documents: '文档', files: '文件', pages: '页面', results: '结果', items: '条目',
  name_space: '命名空间', data: '数据', message: '说明', answer: '回答', sources: '来源', settings: '设置',
}
function displayReport(json: string) {
  const item = row(JSON.parse(json))
  return Object.entries(item).map(([key, value]) => {
    const label = resultLabels[key.replace(/[A-Z]/gu, c => '_' + c.toLowerCase())]
    const field = typeof label === 'string' ? label : key
    const content = typeof value === 'boolean' ? (value ? '是' : '否')
      : value && typeof value === 'object' ? '\n' + JSON.stringify(value, null, 2) : value ?? '无'
    return field + ' · ' + content
  }).join('\n') || '暂无可显示的内容'
}

function positive(value: unknown, zero = false) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (zero ? 0 : 1)) throw new Error('documentChanged')
  return value
}

function queryFor(c: Context, route: SpaceRoute): QueryParams {
  if (route.id === 'fsDeleteSource') {
    const documents = stringField(c, 'documents')
    required(documents === 'keep' || documents === 'cascade')
    return { documents }
  }
  if (route.id === 'fsResolveDocumentReference') {
    const version = stringField(c, 'document_asset_version')
    required(/^[1-9]\d*$/u.test(version))
    return { document_asset_id: spaceId(stringField(c, 'document_asset_id')), document_asset_version: version }
  }
  if (!route.query) return {}
  const filters = object(c, 'filter', route.query.split(' '), true)
  required(Object.values(filters).every(value => typeof value === 'string' || typeof value === 'number'))
  return filters as QueryParams
}

type Params = Record<string, string>

// 不将分页令牌送到界面。续页绑定当前空间、路径和过滤条件。
async function readPages(sdk: DifyDatasetClient, id: string, params: Params, query: QueryParams = {}) {
  const results: Row[] = []
  const queue = [query]
  const seen = new Set<string>()
  for (const filters of queue) {
    const key = JSON.stringify(filters)
    if (seen.has(key)) throw new Error('directoryChanged')
    seen.add(key)
    const { data } = await sdk.space(id, params, filters)
    required(Object.keys(data).length)
    results.push(data)
    const cursor = data.next_cursor ?? data.nextCursor
    if (cursor) {
      required(typeof cursor === 'string')
      queue.push({ ...query, cursor })
    }
    if (id === 'fsListSourceFiles') {
      for (const info of rows(data.buckets)) {
        if (!(info.is_truncated ?? info.isTruncated)) continue
        const token = info.continuation_token ?? info.continuationToken
        if (typeof token !== 'string' || !token) throw new Error('directoryChanged')
        queue.push({ ...query, ...(typeof info.bucket === 'string' ? { bucket: info.bucket } : {}), continuationToken: token })
      }
    }
  }
  return results
}

async function current(sdk: DifyDatasetClient, action: string, params: Params, id?: string) {
  const { data } = await sdk.space(action, params)
  if (id && data.id !== id) throw new Error('documentChanged')
  return data
}

async function connection(sdk: DifyDatasetClient, params: Params, id: string) {
  const pages = await readPages(sdk, 'fsListSourceConnections', params)
  const item = pages.flatMap(page => rows(page.data ?? page.items)).find(item => item.id === id)
  if (!item) throw new Error('writeDenied')
  return item
}

async function batch(sdk: DifyDatasetClient, params: Params, id: string, body: Row) {
  if (body.all === true && id === 'fsReindexDocuments') {
    required(body.documentIds === undefined)
    const pages = await readPages(sdk, 'fsListDocuments', params)
    return pages.flatMap(page => rows(page.data ?? page.items)).map(item => ({ id: spaceId(item.id), version: positive(item.version) }))
  }
  required(Array.isArray(body.documentIds) && body.documentIds.length && !body.all)
  const ids = body.documentIds.map(spaceId)
  required(ids.length <= 100 && new Set(ids).size === ids.length)
  const docs = []
  for (const document_id of ids) {
    const item = await current(sdk, 'fsGetDocument', { ...params, document_id }, document_id)
    docs.push({ documentId: document_id, expectedRevision: positive(item.version) })
  }
  if (id === 'fsBulkDeleteDocuments') {
    delete body.documentIds
    body.documents = docs
  }
  return docs
}

async function targets(sdk: DifyDatasetClient, params: Params, id: string, body: Row): Promise<Row[]> {
  if (id === 'fsBulkDeleteDocuments' || id === 'fsReindexDocuments') return batch(sdk, params, id, body)
  if (params.document_id) {
    const asset = id === 'fsDeleteDocument'
    const doc = await current(sdk, asset ? 'fsGetDocument' : 'fsGetLogicalDocument', params, params.document_id)
    if (id === 'fsUpdateDocumentMetadata') body.expectedRowVersion = positive(doc.row_version ?? doc.rowVersion, true)
    else body.expectedRevision = asset ? positive(doc.version) : positive(doc.row_version ?? doc.rowVersion, true)
    return [doc]
  }
  if (params.source_id) {
    const source = await current(sdk, 'fsGetSource', params, params.source_id)
    if (id === 'fsDeleteSource') body.expectedRevision = positive(source.version)
    if (id === 'fsUpdateSource') body.expectedVersion = positive(source.version)
    if (id === 'fsUpdateSourceSyncPolicy') {
      const policy = source.sync_policy ?? source.syncPolicy
      body.expectedRevision = policy ? positive(row(policy).revision) : 0
      body.expectedSourceVersion = positive(source.version)
    }
    if (body.sourceUpdate) row(body.sourceUpdate).expectedVersion = positive(source.version)
    return [source]
  }
  if (params.job_id) return [await current(sdk, id === 'fsRetryDeletionJob' ? 'fsGetDeletionJob' : 'fsGetCompilationJob', params, params.job_id)]
  if (params.task_id) return [await current(sdk, 'fsGetResearchTask', params, params.task_id)]
  if (params.run_id) return [await current(sdk, 'fsGetSourceWorkflow', params, params.run_id)]
  if (params.connection_id) {
    const item = await connection(sdk, params, params.connection_id)
    body.expectedVersion = positive(item.version)
    return [item]
  }
  if (id === 'fsCreateSource' && body.connectionId) return [await connection(sdk, params, spaceId(body.connectionId))]
  const settings = await current(sdk, 'fsGetSettings', params)
  const revision = positive(settings.revision)
  if (id === 'fsUpdateSettings') body.expectedRevision = revision
  return [{ revision }]
}

function payload(c: Context, route: SpaceRoute): Row {
  if (!route.fields) return {}
  const data = object(c, 'settings', route.fields.split(' '), route.id === 'fsCancelSourceWorkflow')
  if (route.id !== 'fsCancelSourceWorkflow') required(Object.keys(data).length)
  checkInputs(data)
  inspect(data)
  if (route.id === 'fsCreateSourceConnection') required((!data.authKind || data.authKind === 'endpoint') && data.name && data.providerId)
  if (route.id === 'fsCreateSource') required(data.name && data.type && data.uri)
  if (route.id === 'fsUpdateSourceSyncPolicy') required(typeof data.enabled === 'boolean' && data.mode)
  for (const key of ['items', 'pageIds', 'sourceUrls', 'files', 'pages']) {
    const list = data[key]
    if (list !== undefined) required(Array.isArray(list) && list.length && list.length <= 200)
  }
  if (route.id === 'fsUpdateDocumentMetadata') required(Object.keys(row(data.patch)).length)
  if (['fsCreateQuery', 'fsPlanResearchTask', 'fsCreateResearchTask'].includes(route.id)) {
    required(typeof data.query === 'string' && data.query.trim() || Array.isArray(data.queryImages) && data.queryImages.length)
  }
  return data
}

function image(c: Context) {
  const files = additions({ ...c, input: { ...c.input, action: 'batchUpload' } })
  required(files.length === 1)
  const file = files[0]
  const extension = file.filename.split('.').at(-1)?.toLowerCase()
  const mime = extension === 'jpg' ? 'jpeg' : extension
  if (!mime || !['jpeg', 'gif', 'png', 'webp'].includes(mime)) throw new Error('formatUnsupported')
  const form = new FormData()
  form.set('file', new Blob([file.bytes], { type: 'image/' + mime }), file.filename)
  return { form, name: file.filename, size: file.bytes.length }
}

export async function spacePlan(c: Context, sdk: KnowledgeBaseClient) {
  if (c.dataset || !(sdk instanceof DifyDatasetClient)) throw new Error('writeDenied')
  const route = spaceRoutes.find(item => item.id === c.input.action)
  if (!route) throw new Error('unsupportedAction')
  const params: Params = { control_space_id: spaceId(stringField(c, 'control_space_id')) }
  for (const field of parameters(route)) params[field] = spaceId(stringField(c, field))
  spacePath(route, params)
  const query = queryFor(c, route)
  const title = route.label + ' · ' + Object.values(params).join(' / ')
  if (route.method === 'GET') {
    const pages = await readPages(sdk, route.id, params, query)
    const data = pages.map(report)
    return { ...plan(c, title, data, data.map(displayReport), undefined, pages.length),
      exportName: 'KnowledgeFS.json', exportText: data.length === 1 ? data[0] : '[\n' + data.join(',\n') + '\n]' }
  }

  const data = payload(c, route)
  const file = route.id === 'fsUploadQueryImage' ? image(c) : undefined
  const impact = query.documents === 'cascade' ? '连同文档一起删除 · ' : query.documents === 'keep' ? '保留文档 · '
    : data.all === true ? '整个空间 · ' : data.replaceExistingSelection === true ? '替换已选资料 · ' : ''
  const scope = await targets(sdk, params, route.id, data)
  const details = scope.map(item => String(item.filename ?? item.name ?? item.id ?? item.documentId ?? '空间配置') +
    ' · ' + (item.version ?? item.row_version ?? item.revision ?? item.expectedRevision ?? item.status ?? '已核对'))
  if (file) details.push(file.name + ' · ' + file.size + ' 字节')
  if (Object.keys(data).length) details.push('提交字段 · ' + Object.keys(data).join('、'))
  return plan(c, impact + title, scope, details, async () => {
    const body = file?.form ?? (Object.keys(data).length ? data as JsonObject : undefined)
    const reply = await sdk.space(route.id, params, query, body)
    const result = reply.data
    verified(Object.keys(result).length && !result.error && !result.failure)
    if (file) verified(typeof result.upload_file_id === 'string' && result.byte_size === file.size)
    if (route.id === 'fsTestSource' && result.valid === false) {
      return { status: 'partial', message: '工作区已完成检测，当前数据源连接不可用。' }
    }
    if (route.id === 'fsTestSource') verified(result.valid === true)
    if (route.id === 'fsBulkDeleteDocuments' || route.id === 'fsReindexDocuments') {
      verified(typeof result.total === 'number' && result.total >= 0)
      const outcomes = rows(result.results ?? result.items)
      if (result.total !== scope.length || outcomes.some(item => ['disabled', 'not_found', 'failed', 'rejected'].includes(String(item.status)))) {
        return { status: 'partial', message: '批次中有项目未受理或范围发生变化，请核对回执。', details: [displayReport(report(result))] }
      }
    } else if (['fsDeleteDocument', 'fsDeleteSource', 'fsDeleteLogicalDocument'].includes(route.id)) {
      const job = row(result.job)
      verified(job.id && (job.target_id ?? job.targetId) === (params.document_id ?? params.source_id))
    } else if (route.id === 'fsUpdateSettings') verified(row(result.settings).revision)
    else if (route.id === 'fsUpdateSourceSyncPolicy') verified((result.source_id ?? result.sourceId) === params.source_id)
    else if (route.id === 'fsPlanResearchTask') verified(result.budget && result.steps)
    else if (!file && route.id !== 'fsCreateQuery' && route.id !== 'fsTestSource') verified(result.id)
    if (result.state === 'failed' || result.stage === 'failed') throw new Error('writeUncertain')
    const processing = reply.status === 202
    return { status: processing ? 'processing' : 'completed', message: processing ? '已提交，可用返回的编号查询进度。' : '操作已完成。',
      details: [displayReport(report(result))] }
  }, scope.length)
}
