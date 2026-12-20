// RAGFlow 解析记录是不可变的一次运行。事件、进度按原生运行 ID 读取，与后台任务 ID 分开。
import { row, rows, type Row } from './provider-read.js'
import { base, pages, report } from './rag-library-reports.js'
import { action, matches, required, selector, stringField, type Context } from './rag-library-tools.js'

const group = '解析和索引'
const kinds = [
  { id: 'all', title: '全部类型' }, { id: 'wiki', title: '知识页面' }, { id: 'tree', title: '树形摘要' },
  { id: 'graph', title: '知识图谱' }, { id: 'mindmap', title: '思维导图' }, { id: 'pageindex', title: '页面索引' },
]
const logActions = ['ingestionDetail', 'ingestionProgress', 'ingestionMessages']

function verifyScope(c: Context, log: Row) {
  if ((log.kb_id && log.kb_id !== c.dataset) || (log.dataset_id && log.dataset_id !== c.dataset)) throw new Error('documentChanged')
}

async function logOptions(c: Context) {
  const type = stringField(c, 'type', true) || 'file'
  required(type === 'file' || type === 'dataset')
  return (await pages(c, '/ingestions?log_type=' + type, 'logs')).map(item => {
    verifyScope(c, item)
    const id = c.services.part(item.id)
    const title = [item.document_name || item.task_type, item.create_date ?? item.create_time, item.operation_status].filter(Boolean).join(' · ')
    return { id, title: (title ? title + ' · ' : '') + id }
  })
}

export async function ingestionActions(c: Context) {
  const logs = matches(c, ...logActions) ? await logOptions(c) : []
  const fields = [{ ...selector('type', '记录类型', [{ id: 'file', title: '文档解析' }, { id: 'dataset', title: '知识库处理' }]), value: 'file' },
    selector('log', '选择解析记录', logs, false, false)]
  return [
    action('compilationStatus', '查看编译状态', group, '查看编译阶段、待处理数量及异常说明。',
      [{ ...selector('kind', '编译类型', kinds, false, false), value: 'all' }], true),
    action('ingestionSummary', '查看处理概况', group, '汇总文档、分块、解析和下载状态。', [], true),
    action('ingestionDetail', '查看解析详情', group, '查看解析过程、耗时和最近一条事件，不展示管线配置。', fields, true),
    action('ingestionProgress', '查看解析进度', group, '查看当前处理阶段、已完成数量和进度来源。', fields, true),
    action('ingestionMessages', '查看事件记录', group, '从最近一次返回的事件向前读取完整历史。', fields, true),
  ]
}

// 运维日志只带回明确允许的标量字段。跳过 dsl、检查点、头像与连接器配置。
function fields(data: Row, keys: string[]) {
  const result: Row = {}
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'number' || typeof value === 'boolean') result[key] = value
    if (typeof value === 'string') result[key] = value
      .replace(/\bBearer\s+[^\s"',;]+/giu, 'Bearer [已隐藏]')
      .replace(/((?:api[_-]?key|password|access[_-]?token|secret|token)["']?\s*[:=]\s*["']?)[^\s"',;&]+/giu, '$1[已隐藏]')
  }
  return result
}

function sanitizeEvent(value: unknown) {
  const event = fields(row(value), ['id', 'ts', 'event_type', 'component', 'phase', 'message', 'error_code'])
  required(typeof event.id === 'number' && Number.isSafeInteger(event.id) && event.id > 0)
  return { ...event, id: event.id }
}

function eventLine(event: Row) {
  return ['#' + event.id, event.ts, event.component, event.error_code, event.message].filter(Boolean).join(' · ')
}

async function messages(c: Context, route: string) {
  let cursor: number | undefined
  let run: unknown
  let terminal: unknown
  const batches = []
  for (;;) {
    const query = new URLSearchParams({ limit: '200' })
    if (cursor !== undefined) query.set('before_id', String(cursor))
    const page = row(await c.request(route + '/messages?' + query))
    const items = rows(page.items).map(sanitizeEvent)
    if (!batches.length) {
      run = page.run_count
      terminal = page.terminal
    }
    if (page.run_count !== run || (items.length && (items[0].id !== page.oldest_id || items.at(-1)?.id !== page.newest_id))) {
      throw new Error('directoryChanged')
    }
    for (const [index, item] of items.entries()) {
      if ((cursor !== undefined && item.id >= cursor) || (index && item.id <= items[index - 1].id)) throw new Error('directoryChanged')
    }
    batches.push(items)
    if (!page.has_more_before) break
    if (!items.length) throw new Error('directoryChanged')
    cursor = items[0].id
  }
  const items = batches.reverse().flat()
  return report(c, '解析事件记录', { run_count: run, terminal, items }, items.map(eventLine))
}

export async function ingestionPlan(c: Context) {
  const path = base(c)
  if (matches(c, 'compilationStatus')) {
    const kind = stringField(c, 'kind')
    required(kinds.some(option => option.id === kind))
    const data = row(await c.request(path + '/compilation/status' + (kind === 'all' ? '' : '?kind=' + kind)))
    const status = fields(data, ['kind', 'state', 'error', 'progress', 'current_phase', 'progress_msg', 'inflight', 'backlog', 'last_completed_at', 'updated_at'])
    const states = new Map([['idle', '空闲'], ['running', '编译中'], ['pending', '待处理'], ['completed', '已完成']])
    const summary = [states.get(String(status.state)) ?? status.state, status.current_phase, status.progress_msg].filter(Boolean).join(' · ')
    const detail = status.error ? '异常说明 ' + status.error : '处理中 ' + status.inflight + ' 项，待处理 ' + status.backlog + ' 项'
    return report(c, '知识库编译状态', status, [summary, detail])
  }
  const logs = path + '/ingestions'
  if (matches(c, 'ingestionSummary')) {
    const result = row(await c.request(logs + '/summary'))
    const data = { ...fields(result, ['doc_num', 'chunk_num', 'token_num']), status: result.status, download_status: result.download_status }
    const downloads = row(data.download_status ?? {})
    return report(c, '知识库处理概况', data, [
      '文档 ' + result.doc_num + ' 篇 · 分块 ' + result.chunk_num + ' 个 · 词元 ' + result.token_num + ' 个',
      '下载中 ' + (downloads.running_count ?? 0) + ' 项 · 已完成 ' + (downloads.done_count ?? 0) + ' 项 · 失败 ' + (downloads.fail_count ?? 0) + ' 项',
      '解析状态 ' + JSON.stringify(data.status),
    ])
  }
  if (!matches(c, ...logActions)) return
  const log = c.services.part(stringField(c, 'log'))
  if (!(await logOptions(c)).some(option => option.id === log)) throw new Error('documentChanged')
  const route = logs + '/' + log
  if (matches(c, 'ingestionMessages')) return messages(c, route)
  if (matches(c, 'ingestionProgress')) {
    const data = row(await c.request(route + '/progress'))
    const progress = fields(data, ['status', 'phase', 'stage', 'unit', 'current', 'total', 'percent', 'started_at', 'duration_s', 'updated_at', 'chunk_num', 'fallback'])
    return report(c, '解析进度', progress, [
      [progress.status, progress.phase, progress.stage].filter(Boolean).join(' · '),
      progress.fallback ? '实时进度不可用，显示已有记录。' : [progress.current + ' / ' + progress.total, progress.unit, progress.percent + '%'].filter(Boolean).join(' · '),
      '耗时 ' + progress.duration_s + ' 秒 · 已有 ' + progress.chunk_num + ' 个分块',
    ])
  }
  const result = row(await c.request(route))
  verifyScope(c, result)
  if (result.id !== log) throw new Error('documentChanged')
  const detail = fields(result, ['id', 'dataset_id', 'kb_id', 'document_id', 'document_name', 'document_type', 'document_suffix',
    'source_from', 'pipeline_id', 'pipeline_title', 'pipeline_version_id', 'parser_id', 'task_type', 'operation_status', 'status',
    'progress', 'progress_msg', 'process_begin_at', 'process_duration', 'create_date', 'create_time', 'update_date', 'update_time'])
  const latest = result.latest_ingestion_event && sanitizeEvent(result.latest_ingestion_event)
  if (latest) detail.latest_ingestion_event = latest
  return report(c, '解析记录详情', detail, [
    [detail.document_name, detail.pipeline_title, detail.task_type, detail.operation_status].filter(Boolean).join(' · '),
    [detail.process_begin_at ?? detail.create_date, '耗时 ' + (detail.process_duration ?? 0) + ' 秒'].filter(Boolean).join(' · '),
    latest ? eventLine(row(latest)) : String(detail.progress_msg ?? '暂无事件。'),
  ])
}
