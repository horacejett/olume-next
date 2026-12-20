// RAGFlow v1.1.0。复用上游 connector.go、data-source-service.ts 与当前来源的受限请求。
// 详情、创建和修改响应都可能含解密后的凭据，只取明确的展示字段，禁止转发原对象。
import { uploadFiles } from './library-files.js'
import { row, rows, type Row } from './provider-read.js'
import { report } from './rag-library-reports.js'
import { action, baseVersion, completed, datasetInfo, matches, plan, required, selector, stringField, textField,
  verified, type Context } from './rag-library-tools.js'
import type { LibraryField } from './types.js'

const group = '数据源同步'
const root = '/connectors'
const newSource = 'new:source'
const operators = ['connectorInfo', 'connectorLogs', 'connectorUpdate', 'connectorDelete', 'connectorRebuild',
  'connectorResume', 'connectorTest']
const schedule = [
  { id: 'keep', title: '保持现有调度' }, { id: 'SCHEDULE', title: '启动同步' },
  { id: 'CANCEL', title: '停止同步' }, { id: 'reschedule', title: '取消原任务并重新调度' },
]
// 上游 web/src/pages/user-setting/data-source/constant/index.tsx 的 DataSourceKey。
// 类型枚举供新建时选择。部署是否启用该类型及是否可测试，由上游注册表和账号权限决定。
const sources = [
  'confluence', 'notion', 'google_drive', 'gmail', 'google_cloud_storage', 'oci_storage', 's3', 'r2', 'jira', 'box',
  'dropbox', 'bitbucket', 'azure_devops', 'gitlab', 'github', 'moodle', 'discord', 'xquik', 'zendesk', 'zotero',
  'webdav', 'airtable', 'asana', 'imap', 'seafile', 'mysql', 'postgresql', 'bigquery', 'rest_api', 'rss', 'sitemap',
  'onedrive', 'outlook', 'salesforce', 'azure_blob', 'teams', 'slack', 'sharepoint', 'mayday',
]
const titles = new Map(Object.entries({
  rss: 'RSS 订阅', sitemap: '网站地图', google_drive: 'Google 云端硬盘', google_cloud_storage: 'Google 云存储',
  s3: 'Amazon S3', azure_blob: 'Azure Blob 存储', rest_api: 'REST API', imap: 'IMAP 邮箱', onedrive: 'OneDrive',
  mysql: 'MySQL', postgresql: 'PostgreSQL', webdav: 'WebDAV', github: 'GitHub', gitlab: 'GitLab', bigquery: 'BigQuery',
}))
const labels = new Map(Object.entries({
  UNSTART: '未启动', RUNNING: '同步中', CANCEL: '已取消', DONE: '已完成', FAIL: '失败', SCHEDULE: '已排队',
  FAILED: '失败', SCHEDULED: '已排队', COMPLETED: '已完成',
}))
const cadence = [['refresh_freq', '刷新间隔'], ['prune_freq', '清理间隔'], ['timeout_secs', '超时秒数']]
const sourceField = selector('source', '数据源类型', sources.map(id =>
  ({ id, title: titles.get(id) ?? id.replace(/_/gu, ' ').replace(/^\w/u, first => first.toUpperCase()) })), false, false)

function safe(value: unknown) {
  return typeof value === 'string' && !/https?:|[?&#=]|password|token|bearer|secret|credential|api[_-]?key/iu.test(value)
    ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, 160) : '已隐藏'
}

function status(value: unknown) {
  const key = String(value).toUpperCase()
  return labels.get(['UNSTART', 'RUNNING', 'CANCEL', 'DONE', 'FAIL', 'SCHEDULE'][Number(key)] ?? key) ?? '未知'
}

function identity(c: Context, item: Row) {
  const id = c.services.part(item.id)
  if (typeof item.name !== 'string' || typeof item.source !== 'string') throw new Error('invalidResponse')
  const name = safe(item.name)
  const source = c.services.part(item.source)
  return { id, name, source, status: status(item.status), title: name + ' · ' + (titles.get(source) ?? source) + ' · ' + id }
}

async function list(c: Context) {
  const items = rows(await c.request(root)).map(entry => identity(c, entry))
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('directoryChanged')
  return items
}

async function logs(c: Context, id?: string, dataset?: string) {
  const path = id ? root + '/' + id + '/logs' : root + '/sync-logs'
  const records = []
  const seen = new Set<string>()
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ page: String(page), page_size: '30' })
    if (dataset) query.set('dataset_id', dataset)
    const response = row(await c.request(path + '?' + query))
    const items = rows(response.logs)
    for (const item of items) {
      const key = c.services.part(item.id)
      const connector = c.services.part(item.connector_id)
      const kb = c.services.part(item.kb_id)
      if ((id && connector !== id) || (dataset && kb !== dataset)) throw new Error('writeDenied')
      if (seen.has(key)) throw new Error('directoryChanged')
      seen.add(key)
      const count = (key: string) => numeric(item[key])
      records.push({ id: key, connector, kb, name: safe(item.kb_name), state: status(item.status),
        type: item.task_type === 'sync' ? '同步' : item.task_type === 'prune' ? '清理' : '其他',
        updated: safe(item.update_date ?? ''), started: safe(item.time_started ?? ''),
        added: count('new_docs_indexed'), indexed: count('total_docs_indexed'),
        removed: count('docs_removed_from_index'), errors: count('error_count') })
    }
    if (response.total === records.length) return records
    if (!items.length || typeof response.total !== 'number' || records.length > response.total) throw new Error('directoryChanged')
  }
}

const configFile = (required: boolean): LibraryField => ({
  key: 'files', label: required ? '配置文件（JSON）' : '替换配置文件（可选）', kind: 'files', required,
  hint: '选择一个包含 RAGFlow 原生 config 对象的 JSON 文件，含所需凭据。例如 RSS 可提供 feed_url。仅确认后发送给当前 RAGFlow 服务。' +
    (required ? '' : '留空沿用原配置，上传时应包含需要保留的所有配置。'),
})

async function binding(c: Context, dataset: string) {
  const base = await datasetInfo(c, dataset)
  const ids = new Set(rows(base.connectors ?? []).map(item => c.services.part(item.id)))
  return { base, ids }
}

const resumable = (task: Awaited<ReturnType<typeof logs>>[number]) => task.type === '同步' && task.state === '失败'

export async function connectorActions(c: Context) {
  const items = matches(c, ...operators) ? await list(c) : []
  const options = items.map(({ id, title }) => ({ id, title }))
  const choose = selector('connector', '选择连接器', options)
  const datasets = matches(c, 'connectorSyncLogs', 'connectorRebuild') ? await c.services.listChildren(c.source) : []
  const dataset = selector('dataset', '知识库', datasets.map(({ id, title }) => ({ id, title })))
  const scope = matches(c, 'connectorRebuild') ? stringField(c, 'dataset', true) : ''
  if (scope && !datasets.some(item => item.id === scope)) throw new Error('documentChanged')
  const linked = scope ? (await binding(c, scope)).ids : new Set<string>()
  const id = matches(c, 'connectorResume') ? stringField(c, 'connector', true) : ''
  if (id && !items.some(item => item.id === id)) throw new Error('documentChanged')
  const failed = id ? (await logs(c, id)).filter(resumable) : []
  const times: LibraryField[] = cadence.map(([key, label]) => ({ key, label, kind: 'number',
    hint: '对应 ' + key + '，留空沿用服务端设置。' }))
  const fresh = matches(c, 'connectorTest') && c.input.values.connector === newSource
  return [
    action('connectorList', '列出连接器', group, '查看当前账号可用的数据源和同步状态。', [], true),
    action('connectorInfo', '查看连接器详情', group, '查看调度频率和状态，不展示凭据。', [choose], true),
    action('connectorLogs', '查看连接器同步记录', group, '读取所选连接器的同步记录和失败次数。', [choose], true),
    action('connectorSyncLogs', '查看跨库同步记录', group, '查看授权内的全部同步记录，可按知识库筛选。',
      [{ ...dataset, required: false }], true),
    action('connectorCreate', '新建连接器', group, '保存完整配置及凭据到当前 RAGFlow 服务。关联知识库后才能同步。',
      [textField('name', '连接器名称'), sourceField, configFile(true), ...times]),
    action('connectorUpdate', '修改配置或调度同步', group, '替换配置将覆盖原有连接参数和凭据。调度、停止或重新调度会影响全部关联库。',
      [choose, { ...selector('mode', '任务调度', schedule, false, false), required: false, value: 'keep' }, ...times, configFile(false)]),
    action('connectorDelete', '删除连接器', group, '停止该连接器全部关联库的同步任务，删除连接配置和已保存的凭据，无法撤销。', [choose]),
    action('connectorRebuild', '重建同步资料', group, '删除该连接器在所选库中同步的文档、分块和检查点，再从头同步。本地编辑可能丢失。',
      [dataset, selector('connector', '已关联的连接器', options.filter(option => linked.has(option.id)), false, false)]),
    action('connectorResume', '恢复失败的同步', group, '从所选失败任务的服务端检查点继续同步。需要服务保留有效检查点。',
      [choose, selector('task', '失败的同步任务', failed.map(item => ({ id: item.id,
        title: item.name + ' · ' + item.updated + ' · ' + item.id })), false, false)]),
    action('connectorTest', '测试连接器', group, '由 RAGFlow 连接第三方服务验证配置，不保存本次提供的设置。',
      [selector('connector', '选择连接器', [{ id: newSource, title: '测试未保存的配置' }, ...options]),
        ...(fresh ? [sourceField, configFile(true)] : [configFile(false)])]),
  ]
}

// 凭据只从用户本次选择的文件读取。校验失败也不回显 JSON 片段、文件名或上游原始错误。
function configuration(c: Context, source: string) {
  const files = uploadFiles(c.input)
  required(files.length === 1)
  try {
    const input = row(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files[0].bytes)))
    const config = Object.hasOwn(input, 'config') ? row(input.config) : input
    required(!String(config.credentials ?? '').startsWith('enc:v1:'))
    if (input.config && input.source) required(input.source === source)
    return config
  } catch { throw new Error('invalidRequest') }
  finally { files[0].bytes.fill(0) }
}

function frequencies(c: Context) {
  const values: Row = {}
  const details = []
  for (const [key, name] of cadence) {
    const raw = stringField(c, key, true).trim()
    if (!raw) continue
    const value = Number(raw)
    required(Number.isSafeInteger(value) && (key === 'timeout_secs' || value > 0))
    values[key] = value
    details.push(name + ' · ' + value)
  }
  return { values, details }
}

async function noData(c: Context, path: string, body: Row, deleting = false) {
  const result = await c.request(path, body, deleting ? 'DELETE' : undefined)
  verified(result == null)
}

export async function connectorPlan(c: Context) {
  if (c.dataset || !matches(c, ...operators, 'connectorList', 'connectorCreate', 'connectorSyncLogs')) return
  if (matches(c, 'connectorSyncLogs')) {
    const dataset = stringField(c, 'dataset', true)
    if (dataset) await datasetInfo(c, dataset)
    return logReport(c, await logs(c, undefined, dataset))
  }
  if (matches(c, 'connectorCreate') || (matches(c, 'connectorTest') && c.input.values.connector === newSource)) {
    const source = stringField(c, 'source')
    required(sources.includes(source))
    const config = configuration(c, source)
    if (matches(c, 'connectorTest')) {
      return plan(c, '测试未保存的 ' + source + ' 配置', source, ['仅发送本次选择的配置'], async () => {
        await noData(c, root + '/' + source + '/test', { source, config })
        return completed('连接测试通过。')
      })
    }
    const name = stringField(c, 'name').trim()
    required(safe(name) === name && Array.from(name).length <= 128)
    const { values, details } = frequencies(c)
    return plan(c, '新建「' + name + '」', source, [source, '保存所选文件内的连接配置', ...details], async () => {
      const item = row(await c.request(root, { source, name, config, ...values }))
      verified(item.id && item.source === source && item.name === name)
      return completed('已创建连接器。')
    })
  }
  const items = await list(c)
  if (matches(c, 'connectorList')) return report(c, '数据源连接器', items, items.map(item => item.title + ' · ' + item.status))
  const current = items.find(item => item.id === stringField(c, 'connector'))
  if (!current) throw new Error('documentChanged')
  const { id, title, source } = current
  const path = root + '/' + id
  if (matches(c, 'connectorLogs')) return logReport(c, await logs(c, id))
  // 删除和替换凭据均可在上游密钥丢失时执行。详情解密失败时仅使用服务可见的身份和状态。
  const replacing = Boolean(c.input.values.files)
  const allowLostKey = matches(c, 'connectorDelete') || (replacing && matches(c, 'connectorUpdate', 'connectorTest'))
  const raw = await c.request(path).catch(error => {
    if (allowLostKey && error instanceof Error && error.message === 'connectorKeyUnavailable') return undefined
    throw error
  })
  const info = raw === undefined && allowLostKey ? undefined : row(raw)
  if (info && (info.id !== id || info.source !== source || safe(info.name) !== current.name)) throw new Error('documentChanged')
  const snapshot = [current, info]
  if (matches(c, 'connectorInfo')) {
    required(info)
    const view = { 名称: current.name, 类型: source, 状态: status(info.status), 编号: id,
      最近更新: safe(info.update_date ?? ''), 刷新间隔: numeric(info.refresh_freq), 清理间隔: numeric(info.prune_freq),
      超时秒数: numeric(info.timeout_secs) }
    return report(c, '连接器详情', view)
  }
  const warning = info ? [] : [matches(c, 'connectorTest') ? '原凭据无法解密，只测试本次选择的配置。'
    : '服务端无法解密原凭据，原配置无法保留。请核对连接器名称和编号。']
  const risk = info ? '' : '原配置无法保留，'
  if (matches(c, 'connectorUpdate')) {
    const { values, details } = frequencies(c)
    if (replacing) {
      values.config = configuration(c, source)
      details.push('覆盖连接配置及原有凭据')
    }
    const mode = stringField(c, 'mode', true) || 'keep'
    if (mode !== 'keep') {
      const entry = schedule.find(item => item.id === mode)
      required(entry)
      if (mode === 'reschedule') values.reschedule = true
      else values.status = mode
      details.push(entry.title)
    }
    required(details.length)
    return plan(c, risk + '修改「' + title + '」', snapshot, [...warning, ...details], async () => {
      const item = row(await c.request(path, values, 'PATCH'))
      verified(item.id === id && item.source === source)
      for (const [key] of cadence) if (values[key] !== undefined) verified(item[key] === values[key])
      return completed('连接器设置已更新。', mode !== 'keep')
    })
  }
  if (matches(c, 'connectorDelete')) return plan(c, risk + '永久删除「' + title + '」', snapshot, [...warning, '全部关联库将停止同步'], async () => {
    await noData(c, path, {}, true)
    return completed('连接器已删除。')
  })
  if (matches(c, 'connectorTest')) {
    const body = replacing ? { source, config: configuration(c, source) } : {}
    return plan(c, '测试「' + title + '」', snapshot, [...warning, replacing ? '使用本次所选配置' : '使用已保存的配置'], async () => {
      await noData(c, path + '/test', body)
      return completed('连接测试通过。')
    })
  }
  if (matches(c, 'connectorResume')) {
    const task = (await logs(c, id)).find(item => item.id === stringField(c, 'task') && resumable(item))
    if (!task) throw new Error('documentChanged')
    const { base, ids } = await binding(c, task.kb)
    if (!ids.has(id)) throw new Error('documentChanged')
    return plan(c, '恢复「' + title + '」的同步', [snapshot, task, baseVersion(base)],
      [safe(base.name), '任务 ' + task.id], async () => {
        await noData(c, path + '/resume-failed-sync', { kb_id: task.kb, task_id: task.id })
        return completed('已请求从检查点恢复同步。', true)
      })
  }
  const kb = stringField(c, 'dataset')
  const { base, ids } = await binding(c, kb)
  if (!ids.has(id)) throw new Error('documentChanged')
  return plan(c, '重建「' + safe(base.name) + '」的「' + title + '」资料', [snapshot, baseVersion(base)],
    ['删除并重新同步所选库中来自该连接器的全部文档和分块', '知识库 ' + kb, '连接器 ' + id], async () => {
      await noData(c, path + '/rebuild', { kb_id: kb })
      return completed('已提交重建同步任务。', true)
    })
}

function numeric(value: unknown) {
  return typeof value === 'number' ? value : undefined
}

function logReport(c: Context, tasks: Awaited<ReturnType<typeof logs>>) {
  return report(c, '同步记录', tasks, tasks.map(task => [task.name, task.updated, task.type, task.state,
    '新增 ' + (task.added ?? 0), '移除 ' + (task.removed ?? 0), '错误 ' + (task.errors ?? 0), task.id].join(' · ')))
}
