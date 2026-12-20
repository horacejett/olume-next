// 公开 Dataset 接口直接交给 dify-client。服务端业务范围、版本及账号映射见 knowledge-dify-pipeline.md。
import { createHash } from 'node:crypto'
import type { JsonObject, KnowledgeBaseClient } from 'dify-client'
import { row, rows, type Row } from './provider-read.js'
import { additions } from './rag-library-batch.js'
import { action, jsonField, matches, object, parse, plan, required, selector, stringField, verified, type Context } from './rag-library-tools.js'
import { webImportUrl } from './transport.js'
import type { LibraryField, LibraryResult } from './types.js'

const group = '知识流水线'
const versions = [{ id: 'published', title: '已发布版' }, { id: 'draft', title: '草稿' }]
const versionField = selector('version', '流水线版本', versions)
const sourceKinds = new Map([
  ['online_document', '在线文档'], ['online_drive', '网盘'], ['website_crawl', '网页采集'], ['local_file', '本地文件'],
])
const labels = new Map([
  ['waiting', '排队中'], ['parsing', '正在解析'], ['cleaning', '正在清理'], ['splitting', '正在分段'],
  ['indexing', '正在建立索引'], ['completed', '已完成'], ['paused', '已暂停'], ['error', '出错'], ['stopped', '已停止'],
])
const upload = action('pipelineUpload', '上传流水线文件', group,
  '上传至 Dify 工作区并返回文件编号。文件需通过运行流水线加入知识库。',
  [{ key: 'files', label: '选择本机文件', kind: 'files', required: true }])
const examples: Record<string, string> = {
  local_file: '每项填写 reference（“上传流水线文件”返回的文件编号）和 name（文件名）。',
  website_crawl: '每项填写 url 和 title（标题），可附上已采集的 content（正文）。',
  online_document: '每项填写 workspace_id 和 page。page 包含 page_id、type 和 page_name。',
  online_drive: '每项填写 id、name 和 type（file 或 folder），可附 bucket。文件夹会展开为多份文件。',
}

function identifier(value: unknown): string {
  required(typeof value === 'string' && /^[\w-]+$/u.test(value))
  return value
}

function name(value: unknown): string {
  required(typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value))
  return value
}

async function sources(c: Context, sdk: KnowledgeBaseClient) {
  const version = stringField(c, 'version')
  required(versions.some(item => item.id === version))
  const { data } = await sdk.listDatasourcePlugins(c.dataset, { isPublished: version === 'published' })
  return rows(data.data).map(item => {
    const id = identifier(item.node_id)
    const kind = name(item.datasource_type)
    const title = name(item.title || item.provider_name || id)
    const accounts = rows(item.credentials ?? []).map(account => {
      const credential = identifier(account.id)
      // 账号的可见范围取自当前库、版本和节点。界面拿不到原始凭据 ID，也不能直接指定它。
      const key = createHash('sha256').update(JSON.stringify([c.dataset, version, id, credential])).digest('hex')
      return { id: key, title: name(account.name || '工作区账号'), credential }
    })
    // 报告及表单只读取变量定义，不带出默认值或工作区配置中的凭据。
    const variables = rows(item.user_input_variables ?? []).map(input => ({
      key: name(input.variable), label: name(input.label || input.variable), type: String(input.type || 'text-input'),
      options: Array.isArray(input.options) ? input.options.filter((option): option is string => typeof option === 'string' && Boolean(option)) : [],
      required: input.required === true,
    }))
    return { id, kind, title, accounts, variables, provider: item.provider_name, plugin: item.plugin_id }
  })
}

type Source = Awaited<ReturnType<typeof sources>>[number]
function nodeTitle(source: Source) {
  return source.title + ' · ' + (sourceKinds.get(source.kind) ?? source.kind) + ' · ' + source.id
}

function usesAccount(source: Source, node: boolean) {
  return node || source.kind === 'online_document' || source.kind === 'online_drive'
}

function variableFields(source: Source): LibraryField[] {
  return source.variables.flatMap<LibraryField>(variable => {
    if (!['select', 'number', 'paragraph', 'text-input', 'checkbox'].includes(variable.type)) return []
    if (reserved.test(variable.key)) return []
    const key = 'var_' + variable.key
    const label = variable.label + (variable.required ? '（必填，也可通过高级变量提供）' : '')
    if (variable.type === 'checkbox' || variable.type === 'select') {
      const options = variable.type === 'checkbox' ? [{ id: 'true', title: '是' }, { id: 'false', title: '否' }]
        : variable.options.map(id => ({ id, title: id }))
      if (!options.length) return []
      return [{ ...selector(key, label, options, false, false), required: false }]
    }
    return [{ key, label, kind: variable.type === 'number' ? 'number' : variable.type === 'paragraph' ? 'textarea' : 'text' }]
  })
}

function nodeInputs(c: Context, source: Source) {
  const inputs = object(c, 'inputs', undefined, true) as JsonObject
  for (const variable of source.variables) {
    const key = variable.key
    const value = stringField(c, 'var_' + key, true)
    if (value.trim()) {
      required(!reserved.test(key) && !Object.hasOwn(inputs, key))
      if (variable.type === 'number') required(Number.isFinite(Number(value)))
      if (variable.type === 'checkbox') required(['true', 'false'].includes(value))
      inputs[key] = variable.type === 'number' ? Number(value) : variable.type === 'checkbox' ? value === 'true' : value
    }
    if (variable.required) required(Object.hasOwn(inputs, key))
  }
  checkInputs(inputs)
  return inputs
}

async function runFields(c: Context, sdk: KnowledgeBaseClient) {
  const fields: LibraryField[] = [versionField]
  if (!c.input.values.version) return fields
  const node = matches(c, 'pipelineNode')
  const items = (await sources(c, sdk)).filter(item => sourceKinds.has(item.kind) && !(node && item.kind === 'local_file'))
  fields.push({ ...selector('node', '来源节点', items.map(item => ({ id: item.id, title: nodeTitle(item) }))),
    hint: items.length ? undefined : node ? '没有可单独运行的在线来源。本地文件请直接运行流水线。' : '此版本没有可用的来源。' })
  const source = items.find(item => item.id === c.input.values.node)
  if (!source) return fields
  if (usesAccount(source, node) && source.accounts.length) {
    fields.push(selector('account', '使用的工作区账号', source.accounts.map(({ id, title }) =>
      ({ id, title: title + ' · ' + id.slice(0, 8) })), false, false))
  }
  const variables = source.variables.length ? '本节点引用 ' + source.variables.map(item => item.key).join('、') + '。' : ''
  fields.push(...variableFields(source), jsonField('inputs', '高级输入变量', {}, variables + '没有变量时可保留空对象。请勿填写密钥或密码。'))
  const local = source.kind === 'local_file'
  if (local) fields.push({ key: 'files', label: '选择本机文件直接入库', kind: 'files', hint: '也可在下方填写已上传文件的编号，两种方式任选一种。' })
  if (!node) fields.push({ ...jsonField('items', '来源列表', [], examples[source.kind]), required: !local })
  return fields
}

export async function pipelineActions(c: Context, sdk: KnowledgeBaseClient) {
  if (!c.dataset) return [upload]
  const actions = [action('pipelineStatus', '查询批次索引进度', group, '查询当前知识库的文档解析和索引进度。',
    [{ key: 'batches', label: '批次号（每行一个）', kind: 'textarea', required: true }], true)]
  if (c.base.pipeline_id === null || c.base.runtime_mode === 'general') return actions
  const fields = matches(c, 'pipelineNode', 'pipelineRun') ? await runFields(c, sdk) : [versionField]
  actions.push(
    action('pipelineSources', '查看流水线来源', group, '查看来源节点、可见的工作区账号和输入变量。', [versionField], true),
    action('pipelineNode', '运行来源节点', group, '调用所选在线来源，可能使用第三方账号并产生费用。仅列出可用资料。',
      matches(c, 'pipelineNode') ? fields : [versionField]),
    upload,
    action('pipelineRun', '运行知识流水线', group, '发布版会将资料写入当前库。草稿也会实际运行。可能调用外部服务并产生费用。',
      matches(c, 'pipelineRun') ? fields : [versionField]),
  )
  return actions
}

async function batchStatus(c: Context, sdk: KnowledgeBaseClient) {
  const ids = new Set(stringField(c, 'batches').split(/\s+/u).filter(Boolean).map(identifier))
  const details: string[] = []
  for (const id of ids) {
    const result = await sdk.getDocumentIndexingStatus(c.dataset, id)
    const documents = rows(result.data.data)
    details.push('批次 ' + id + ' · ' + documents.length + ' 篇')
    for (const doc of documents) {
      const count = Number.isSafeInteger(doc.total_segments)
        ? ' · 已处理 ' + (Number.isSafeInteger(doc.completed_segments) ? doc.completed_segments : 0) + ' / ' + doc.total_segments + ' 段' : ''
      const state = doc.error_code === 'vector_space_estimate_exceeded' ? '向量空间不足' : labels.get(String(doc.indexing_status))
      details.push(identifier(doc.id) + ' · ' + (state ?? '状态未知') + count)
    }
  }
  return plan(c, '已查询 ' + ids.size + ' 个批次', details, details, undefined, ids.size)
}

function localFiles(c: Context) {
  return additions({ ...c, input: { ...c.input, action: 'batchUpload' } })
}

async function uploadFiles(sdk: KnowledgeBaseClient, files: ReturnType<typeof localFiles>) {
  const items: JsonObject[] = []
  for (const file of files) {
    try {
      const form = new FormData()
      form.set('file', new Blob([file.bytes], { type: 'application/octet-stream' }), file.filename)
      const { data } = await sdk.uploadPipelineFile(form)
      verified(data.name === file.filename && data.size === file.bytes.length && typeof data.id === 'string' && /^[\w-]+$/u.test(data.id))
      items.push({ reference: data.id, name: file.filename })
    } catch (error) {
      if (!items.length) throw error
      return { status: 'partial' as const, message: '已上传 ' + items.length + ' 个。请核对「' + file.filename + '」，其余文件未提交。',
        details: [JSON.stringify(items, null, 2)] }
    }
  }
  return { status: 'completed' as const, message: '文件已上传。可将下方列表用于本地文件流水线。', items, details: [JSON.stringify(items, null, 2)] }
}

function filePlan(c: Context, sdk: KnowledgeBaseClient) {
  const files = localFiles(c)
  const names = files.map(file => file.filename)
  return plan(c, '向 Dify 工作区上传 ' + files.length + ' 个流水线文件', names, names,
    async () => {
      const { status, message, details } = await uploadFiles(sdk, files)
      return { status, message, details }
    }, names.length)
}

// 来源节点与整条流水线都不接受由表单指定第三方账号。只把已核验的账号 ID 放在协议指定的位置。
const reserved = /^(?:__proto__|constructor|prototype|credential(?:_?id|s)?|api_?key|access_?token|password|authorization|cookie)$/iu
export function checkInputs(value: unknown) {
  if (Array.isArray(value)) value.forEach(checkInputs)
  else if (value && typeof value === 'object') {
    for (const [key, part] of Object.entries(value)) {
      required(!reserved.test(key))
      checkInputs(part)
    }
  } else if (typeof value === 'string' && /^https?:\/\//iu.test(value.trim())) webImportUrl(value.trim())
}

function prepareItem(kind: string, item: Row, account?: string): JsonObject {
  checkInputs(item)
  if (kind === 'local_file') return { reference: identifier(item.reference ?? item.related_id), name: name(item.name || '未命名') }
  if (kind === 'website_crawl') {
    const url = webImportUrl(name(item.url || item.source_url))
    return { url, source_url: url, title: name(item.title || new URL(url).hostname),
      ...(typeof item.content === 'string' ? { content: item.content } : {}) }
  }
  const binding: JsonObject = account ? { credential_id: account } : {}
  if (kind === 'online_document') {
    const page = row(item.page)
    return { workspace_id: name(item.workspace_id), page: { page_id: name(page.page_id), type: name(page.type),
      page_name: name(page.page_name || page.page_id) }, ...binding }
  }
  required(kind === 'online_drive' && (item.type === 'file' || item.type === 'folder'))
  return { id: name(item.id), name: name(item.name || item.id), type: item.type,
    ...(item.bucket ? { bucket: name(item.bucket) } : {}), ...binding }
}

// 投影可供下一步选择的文档标识。第三方链接的签名、原文、凭据和上游错误内容不得进入报告。
function nodeItems(kind: string, data: unknown) {
  const results: Row[] = []
  const next: JsonObject[] = []
  let incomplete = false
  for (const result of rows(Array.isArray(data) ? data : [data])) {
    if (kind === 'online_drive') {
      const bucket: JsonObject = result.bucket ? { bucket: name(result.bucket) } : {}
      if (result.is_truncated) {
        if (result.next_page_parameters && Object.keys(row(result.next_page_parameters)).length) {
          next.push({ ...bucket, next_page_parameters: result.next_page_parameters as JsonObject })
        } else incomplete = true
      }
      for (const entry of rows(result.files)) results.push({ id: name(entry.id), name: name(entry.name), type: name(entry.type), ...bucket })
    } else if (kind === 'online_document') {
      const workspace: JsonObject = result.workspace_id ? { workspace_id: name(result.workspace_id) } : {}
      if (result.next_cursor) next.push({ ...workspace, cursor: name(result.next_cursor) })
      for (const item of rows(result.pages)) results.push({ ...workspace,
        page: { page_id: name(item.page_id), page_name: name(item.page_name || item.page_id), type: name(item.type) } })
    } else {
      const url = new URL(webImportUrl(name(result.source_url ?? result.url)))
      results.push({ title: name(result.title || url.hostname), url: url.origin + url.pathname })
    }
  }
  return { results, next, incomplete }
}

async function runNode(c: Context, sdk: KnowledgeBaseClient, source: Source, inputs: JsonObject,
    published: boolean, account?: string): Promise<LibraryResult> {
  const queue = [inputs]
  const visited = new Set<string>()
  const list = new Map<string, Row>()
  let incomplete = false
  for (const params of queue) {
    const key = JSON.stringify(params)
    if (visited.has(key)) {
      incomplete = true
      continue
    }
    visited.add(key)
    const stream = await sdk.runDatasourceNode(c.dataset, source.id,
      { inputs: params, datasource_type: source.kind, credential_id: account, is_published: published })
    const before = list.size
    const pending: JsonObject[] = []
    let completed = false
    for await (const event of stream) {
      if (!event.data || typeof event.data === 'string') continue
      const type = event.data.event ?? event.event
      if (type === 'datasource_error' || type === 'error') throw new Error('writeUncertain')
      if (type !== 'datasource_completed') continue
      const page = nodeItems(source.kind, event.data.data)
      completed = true
      incomplete ||= page.incomplete
      pending.push(...page.next)
      for (const item of page.results) list.set(JSON.stringify(item), item)
    }
    verified(completed)
    if (pending.length && before === list.size && params !== inputs) incomplete = true
    else for (const item of pending) queue.push({ ...inputs, ...item })
  }
  const note = source.kind === 'website_crawl' ? '网页仅展示地址路径和标题，未包含查询参数和正文。' : ''
  return { status: incomplete ? 'partial' : 'completed', details: [JSON.stringify([...list.values()], null, 2)],
    message: '来源返回 ' + list.size + ' 项。' + (incomplete ? '来源未提供有效的下一页，结果不完整。' : '') + note }
}

async function runPlan(c: Context, sdk: KnowledgeBaseClient) {
  const published = stringField(c, 'version') === 'published'
  const version = published ? '已发布版' : '草稿'
  const sourcesList = await sources(c, sdk)
  if (matches(c, 'pipelineSources')) {
    const details = sourcesList.map(item => [nodeTitle(item), '输入变量 · ' + (item.variables.map(v => v.label + '（' + v.key + '）').join('、') || '无'),
      '可用账号 · ' + (item.accounts.map(a => a.title).join('、') || '无')].join('\n'))
    return plan(c, version + '有 ' + details.length + ' 个来源节点', details, details, undefined, details.length)
  }
  const source = sourcesList.find(entry => entry.id === stringField(c, 'node'))
  if (!source || !sourceKinds.has(source.kind)) throw new Error('documentChanged')
  const node = matches(c, 'pipelineNode')
  required(!(node && source.kind === 'local_file'))
  const account = source.accounts.find(item => item.id === c.input.values.account)
  if (!account && (c.input.values.account || usesAccount(source, node) && source.accounts.length)) throw new Error('documentChanged')
  if (account && !usesAccount(source, node)) throw new Error('invalidRequest')
  const inputs = nodeInputs(c, source)
  const actor = account ? account.title + ' · ' + account.id.slice(0, 8)
    : source.kind === 'local_file' ? '本地文件' : '使用 Dify 已配置的来源权限'
  const summary = version + ' · ' + actor + ' · ' + nodeTitle(source)
  const details = ['输入变量 · ' + (Object.keys(inputs).join('、') || '无')]
  const snapshot = [source.id, source.kind, source.provider, source.plugin, source.variables, account?.id]
  if (node) return plan(c, summary, snapshot, details, () => runNode(c, sdk, source, inputs, published, account?.credential))
  const items = rows(parse(c, 'items', [])).map(item => prepareItem(source.kind, item, account?.credential))
  const files = c.input.values.files ? localFiles(c) : []
  required(files.length ? source.kind === 'local_file' && !items.length : items.length)
  for (const file of files) details.push('上传 ' + file.filename + ' · ' + file.bytes.length + ' 字节')
  for (const item of items) {
    const label = item.name ?? item.title ?? row(item.page).page_name
    details.push(String(label) + (item.type === 'folder' ? '（含子目录）' : ''))
  }
  const run = async (items: JsonObject[]): Promise<LibraryResult> => {
    const result = await sdk.runPipeline(c.dataset, { start_node_id: source.id, inputs, datasource_info_list: items,
      datasource_type: source.kind, is_published: published, response_mode: 'blocking' })
    verified(!('toReadable' in result))
    const data = result.data
    if (!published) {
      const state = row(data.data)
      verified(data.workflow_run_id && state.status === 'succeeded')
      return { status: 'completed', message: '草稿运行成功。', details: ['运行编号 ' + identifier(data.workflow_run_id)] }
    }
    verified(row(data.dataset).id === c.dataset && typeof data.batch === 'string' && /^[\w-]+$/u.test(data.batch))
    const docs = rows(data.documents)
    return { status: 'processing', message: '已提交 ' + docs.length + ' 篇文档。请用下方批次号查询索引进度。',
      details: ['批次号 ' + data.batch, ...docs.map(doc => name(doc.name) + ' · ' + identifier(doc.id))] }
  }
  const count = items.length + files.length
  return plan(c, summary + ' · ' + (files.length ? '上传并运行 ' : '') + count + ' 项', snapshot, details, async () => {
    if (!files.length) return run(items)
    const uploaded = await uploadFiles(sdk, files)
    if (uploaded.status === 'partial') return uploaded
    try {
      return await run(uploaded.items)
    } catch {
      return { status: 'partial', message: '已上传文件，流水线结果未知。先核对库中资料，请勿直接重试。', details: uploaded.details }
    }
  }, count)
}

export async function pipelinePlan(c: Context, sdk: KnowledgeBaseClient) {
  if (matches(c, 'pipelineUpload')) return filePlan(c, sdk)
  required(c.dataset)
  if (matches(c, 'pipelineStatus')) return batchStatus(c, sdk)
  if (!matches(c, 'pipelineSources', 'pipelineRun', 'pipelineNode')) throw new Error('unsupportedAction')
  return runPlan(c, sdk)
}
