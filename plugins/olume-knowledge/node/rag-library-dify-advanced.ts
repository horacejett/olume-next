// 只封装官方 SDK 已有请求。预演与回执均通过插件通用整库协议，见 knowledge-dify-018.md。
import type { HitTestingRequest, KnowledgeBaseClient, SegmentUpdateRequest } from 'dify-client'
import { row, rows, type Row } from './provider-read.js'
import { action, jsonField, matches, object, plan, required, selector, stringField, textField, verified, type Context } from './rag-library-tools.js'
import { allChunks } from './rag-library-batch.js'
import type { LibraryAction } from './types.js'
import { checkInputs } from './rag-library-dify-pipeline.js'

const group = '文档与检索'
const parsing = ['process_rule', 'doc_form', 'doc_language']
const ingest = [...parsing, 'indexing_technique', 'retrieval_model', 'embedding_model', 'embedding_model_provider']
const changes = ['content', 'answer', 'keywords', 'regenerate_child_chunks', 'enabled', 'attachment_ids']
const retrieval = ['retrieval_model', 'external_retrieval_model', 'attachment_ids']

function settingsField(label: string, keys: string[]) {
  return jsonField('settings', label, {}, '可填写 ' + keys.join('、') + '。只填写需要修改的字段。')
}

export async function advancedActions(c: Context) {
  const actions: LibraryAction[] = [
    action('difyRetrieve', '高级召回测试', group, '按本次配置检索，结果包含外部知识库的命中内容，不修改库的默认检索配置。',
      [{ key: 'query', label: '检索内容（只用附件检索时可留空）' }, settingsField('检索方式、重排和附件', retrieval)], true),
  ]
  if (c.base.provider === 'external') return actions
  const docs = matches(c, 'difyUpdateSegment', 'difyReprocess') ? await c.services.listChildren(c.source, c.dataset) : []
  const choose = selector('document', '文档', docs.map(({ id, title }) => ({ id, title })))
  const node = docs.find(item => item.id === c.input.values.document)
  const chunks = node && matches(c, 'difyUpdateSegment')
    ? [...await allChunks(c, node.id)].map(([id, text], i) => ({ id, title: '分块 ' + (i + 1) + ' · ' + text.slice(0, 96) })) : []
  actions.push(
    action('difyCreateText', '按原生文本入库', group, '可能直接覆盖同名文档并重建索引。请核对预演列出的目标。', [
      textField('name', '文档名称'), { key: 'text', label: '文档正文', kind: 'textarea', required: true },
      settingsField('文档类型、语言、分段与索引', ingest)]),
    action('difyReprocess', '更改解析设置并重建', group, '使用当前原件重新解析，原分块和手工修改可能丢失。',
      [choose, settingsField('分段规则、文档类型和语言', parsing)]),
    action('difyUpdateSegment', '修改分块与附件', group, '覆盖选中分块的指定字段。重建子块将替换已有子块。',
      [choose, selector('segment', '选择分块', chunks, false, false), settingsField('正文、答案、关键词、启用状态、附件和子块', changes)]),
  )
  return actions
}

function settings(c: Context, keys: string[], optional = false) {
  const fields = object(c, 'settings', keys, optional)
  checkInputs(fields)
  if (!optional) required(Object.keys(fields).length)
  for (const key of ['attachment_ids', 'keywords']) {
    if (key in fields) {
      const values = fields[key]
      required(Array.isArray(values) && values.every(item => typeof item === 'string'))
      if (key === 'attachment_ids') values.forEach(c.services.part)
    }
  }
  for (const key of ['enabled', 'regenerate_child_chunks']) if (key in fields) required(typeof fields[key] === 'boolean')
  for (const key of ['content', 'answer']) if (key in fields) required(typeof fields[key] === 'string')
  return fields
}

async function retrieve(c: Context, sdk: KnowledgeBaseClient) {
  const request: HitTestingRequest = settings(c, retrieval, true)
  const query = stringField(c, 'query', true)
  if (query.trim()) request.query = query
  required(request.query || request.attachment_ids?.length)
  const { data } = await sdk.retrieve(c.dataset, request)
  const details = rows(data.records).map(hit => {
    const segment = row(hit.segment ?? {})
    const doc = row(segment.document ?? {})
    if ((segment.dataset_id ?? c.dataset) !== c.dataset || (doc.id && doc.id !== segment.document_id)) throw new Error('documentChanged')
    const title = doc.name ?? hit.title ?? '外部资料'
    const body = segment.content ?? hit.content
    required(typeof title === 'string' && typeof body === 'string')
    return title + (typeof hit.score === 'number' ? ' · 得分 ' + hit.score : '') + '\n' + body
  })
  return plan(c, '命中 ' + details.length + ' 条资料', details, details, undefined, details.length)
}

function submitted(data: Row, dataset: string, document?: string) {
  const doc = row(data.document)
  verified(typeof doc.id === 'string' && doc.id && (!document || doc.id === document)
    && (doc.dataset_id ?? dataset) === dataset && typeof data.batch === 'string' && /^[\w-]+$/u.test(data.batch))
  return { status: 'processing' as const, message: '已提交。可查询批次索引进度。', details: ['批次号 ' + data.batch] }
}

async function createText(c: Context, sdk: KnowledgeBaseClient) {
  const name = stringField(c, 'name').trim()
  required(!/[\\/\x00-\x1f\x7f]/u.test(name))
  const text = stringField(c, 'text')
  const options = settings(c, ingest, true)
  const docs = await c.services.listChildren(c.source, c.dataset)
  const targets = []
  for (const item of docs) {
    if (item.title !== name) continue
    const snapshot = await c.services.inspectForBatch(c.source, item.id)
    if (!snapshot.state.actions.includes('edit')) throw new Error('writeDenied')
    targets.push({ id: item.id, version: snapshot.state.version })
  }
  const impact = targets.length ? '可能覆盖 ' + targets.length + ' 篇同名文档' : '当前库未发现同名文档'
  return plan(c, impact + ' · 「' + name + '」', targets, targets.map(item => item.id), async () => {
    const result = await sdk.createDocumentByText(c.dataset, { name, text, ...options })
    return submitted(result.data, c.dataset)
  })
}

export async function advancedPlan(c: Context, sdk: KnowledgeBaseClient) {
  if (matches(c, 'difyRetrieve')) return retrieve(c, sdk)
  if (c.base.provider === 'external') throw new Error('writeDenied')
  if (matches(c, 'difyCreateText')) return createText(c, sdk)
  if (!matches(c, 'difyUpdateSegment', 'difyReprocess')) throw new Error('unsupportedAction')
  const node = stringField(c, 'document')
  required(c.services.splitDoc(node).dataset === c.dataset)
  const segment = matches(c, 'difyUpdateSegment') ? c.services.part(stringField(c, 'segment')) : undefined
  const { state, document, doc, chunk } = await c.services.inspectForBatch(c.source, node, segment)
  if (segment) {
    const change: SegmentUpdateRequest['segment'] = settings(c, changes)
    if (chunk?.enabled === false && change.enabled !== true) throw new Error('writeDenied')
    const summary = '修改「' + state.title + '」分块 ' + (chunk?.position ?? segment)
    return plan(c, summary, [state.version, chunk?.attachments], Object.keys(change), async () => {
      const reply = await sdk.updateSegment(c.dataset, document, segment, { segment: change })
      const result = row(reply.data.data)
      verified(result.id === segment && result.document_id === document && (result.dataset_id ?? c.dataset) === c.dataset)
      return { status: 'completed', message: '已提交分块修改。' }
    })
  }
  if (!state.actions.includes('reparse')) throw new Error('writeDenied')
  const options = settings(c, parsing)
  return plan(c, '重新解析「' + state.title + '」', state.version, Object.keys(options), async () => {
    const form = new FormData()
    form.set('data', JSON.stringify({ name: state.title, doc_form: doc.doc_form, doc_language: doc.doc_language, ...options }))
    const reply = await sdk.updateDocumentByFile(c.dataset, document, form)
    return submitted(reply.data, c.dataset, document)
  })
}
