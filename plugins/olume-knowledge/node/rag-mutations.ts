// 官方 SDK 和服务源码映射见 docs/upstream-parity/legacy-plugins-20261217/knowledge-rag-apis.md。
import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { JsonObject, KnowledgeBaseClient } from 'dify-client'
import { row, rows, type Row } from './provider-read.js'
import type { DocumentAction, DocumentMutation, DocumentState, KnowledgeNode, KnowledgeSource, MutationResult } from './types.js'

export interface RagServices {
  dify: boolean
  client(source: KnowledgeSource): KnowledgeBaseClient
  ragflow(source: KnowledgeSource, path: string, data?: Row | FormData, method?: 'DELETE' | 'PATCH' | 'PUT'): Promise<Row>
  readDocument(source: KnowledgeSource, dataset: string, document: string): Promise<Row | undefined>
  startParsing(source: KnowledgeSource, dataset: string, document: string, doc: Row, rerun: boolean): Promise<void>
  findName(source: KnowledgeSource, dataset: string, title: string): Promise<KnowledgeNode[]>
  splitDoc(input: string): { dataset: string; document: string }
  part(id: unknown): string
}

interface Target {
  dataset: string
  document: string
  segment?: string
  child?: string
}

export interface Snapshot extends Target {
  state: DocumentState
  doc: Row
  chunk?: Row
  fields: Row[]
}

function validName(value?: string) {
  if (!value?.trim() || value.length > 255 || /[\\/\u0000-\u001f\u007f]/u.test(value)) throw new Error('invalidRequest')
  return value
}

function body(value?: string) {
  if (!value?.trim()) throw new Error('invalidRequest')
  return value
}

function jsonObject(value?: string) {
  try { return row(JSON.parse(body(value))) } catch { throw new Error('invalidRequest') }
}

function verify(condition: unknown): asserts condition {
  if (!condition) throw new Error('writeUncertain')
}

function confirmedDocument(result: Row, { dataset, document }: Target) {
  verify(result.id === document && (result.dataset_id ?? result.kb_id ?? dataset) === dataset)
}

function enableAction(value: unknown): DocumentAction {
  return value === false || value === 0 || value === '0' ? 'enable' : 'disable'
}

function difyMetadata(doc: Row, fields: Row[]) {
  const values = Array.isArray(doc.doc_metadata)
    ? Object.fromEntries(rows(doc.doc_metadata).map(field => [field.name, field.value]))
    : row(doc.doc_metadata ?? {})
  return Object.fromEntries(fields.flatMap(({ name }) =>
    typeof name === 'string' && Object.hasOwn(values, name) ? [[name, values[name]]] : []))
}

function documentState(dify: boolean, doc: Row, fields: Row[], title: string): DocumentState {
  const actions: DocumentAction[] = []
  const state: DocumentState = { title, actions, version: '' }
  if (dify) {
    actions.push('rename')
    if (fields.length) {
      actions.push('metadata')
      state.metaFields = JSON.stringify(difyMetadata(doc, fields), null, 2)
    }
    if (doc.archived || doc.display_status === 'archived') {
      actions.push('unarchive')
      state.reason = 'Dify 要求先取消归档才能删除或覆盖文档。'
      return state
    }
    actions.push('delete')
    if (doc.enabled === false || doc.display_status === 'disabled') {
      actions.push('enable')
      return state
    }
    actions.push('disable', 'archive')
    if ((doc.display_status ?? (doc.indexing_status === 'completed' ? 'available' : '')) === 'available') {
      actions.push('edit', 'replace', 'reparse', 'append')
      if (doc.doc_form === 'qa_model') state.reason = '新增问答分块时，请在问题和答案之间留一个空行。'
    }
    return state
  }

  actions.push('delete')
  if (['1', '5', 'RUNNING', 'SCHEDULED', 'SCHEDULE', 'PARSING'].includes(String(doc.ingestion_status ?? doc.run).toUpperCase())) {
    actions.push('stop')
    state.reason = 'RAGFlow 正在解析文档，结束或停止后可修改设置。'
    return state
  }
  actions.push('rename', 'reparse', 'append', enableAction(doc.enabled ?? doc.status))
  if (Object.hasOwn(doc, 'meta_fields')) {
    actions.push('metadata')
    state.metaFields = JSON.stringify(doc.meta_fields ?? {}, null, 2)
  }
  if (doc.chunk_method && doc.parser_config) {
    actions.push('parser')
    state.parser = JSON.stringify({ chunk_method: doc.chunk_method, parser_config: doc.parser_config }, null, 2)
  }
  state.reason = 'RAGFlow 支持改名和编辑分块。改名须保留扩展名，分块修改不替换原文件。'
  return state
}

function chunkState(dify: boolean, doc: Row, chunk: Row, title: string, target: Target): DocumentState {
  const raw = chunk.content_with_weight ?? chunk.content
  if (typeof raw !== 'string') throw new Error('documentChanged')
  const qa = dify && !target.child && doc.doc_form === 'qa_model'
  const content = qa ? raw + '\n\n' + (chunk.answer ?? '') : raw
  const actions: DocumentAction[] = ['deleteChunk']
  if (!target.child) actions.push(enableAction(chunk.enabled ?? chunk.available_int ?? chunk.available))
  // Dify 禁止在同一个请求中修改停用分块的正文并保持其停用。
  if (!dify || chunk.enabled !== false) actions.unshift('editChunk')
  const state: DocumentState = { title, actions, content, version: '' }
  if (qa) state.reason = '问题和答案之间留一个空行，第一处空行之后为答案。'
  return state
}

function difyText(content: string | undefined, doc: Row): JsonObject & { content: string } {
  const raw = body(content)
  if (doc.doc_form !== 'qa_model') return { content: raw }
  const split = /\r?\n\r?\n/u.exec(raw)
  if (!split) throw new Error('invalidRequest')
  return { content: body(raw.slice(0, split.index)), answer: body(raw.slice(split.index + split[0].length)) }
}

export function difyFields(snapshot: Snapshot, values: Row) {
  return Object.entries(values).map(([name, value]) => {
    const field = snapshot.fields.find(entry => entry.name === name)
    if (!field || typeof field.id !== 'string' || (value !== null && typeof value !== 'string' && typeof value !== 'number')) {
      throw new Error('invalidRequest')
    }
    return { id: field.id, name, value }
  })
}

async function mutateDify(sdk: KnowledgeBaseClient, snapshot: Snapshot, input: DocumentMutation): Promise<MutationResult['status']> {
  const { dataset, document, segment, child, doc, state } = snapshot
  const { action } = input
  if (action === 'delete' || action === 'deleteChunk') {
    const result = child && segment ? await sdk.deleteChildChunk(dataset, document, segment, child)
      : segment ? await sdk.deleteSegment(dataset, document, segment)
        : await sdk.deleteDocument(dataset, document)
    verify(result.status === 204 || result.data.result === 'success')
    return 'completed'
  }
  if (child && segment) {
    const reply = await sdk.updateChildChunk(dataset, document, segment, child, { content: body(input.content) })
    const data = row(reply.data.data)
    verify(data.id === child && data.segment_id === segment)
    return 'completed'
  }
  if (segment && action === 'append') {
    const reply = await sdk.createChildChunk(dataset, document, segment, { content: body(input.content) })
    const data = row(reply.data.data)
    verify(data.id && data.segment_id === segment)
    return 'completed'
  }
  if (segment) {
    const change = action === 'editChunk' ? difyText(input.content, doc) : { enabled: action === 'enable' }
    const reply = await sdk.updateSegment(dataset, document, segment, { segment: change })
    const data = row(reply.data.data)
    verify(data.id === segment && data.document_id === document)
    return 'completed'
  }
  if (action === 'append') {
    const reply = await sdk.createSegments(dataset, document, { segments: [difyText(input.content, doc)] })
    const data = rows(reply.data.data)
    verify(data.length === 1 && data[0].id && data[0].document_id === document)
    return 'completed'
  }
  if (action === 'metadata') {
    const reply = await sdk.updateDocumentsMetadata(dataset, {
      operation_data: [{ document_id: document, metadata_list: difyFields(snapshot, jsonObject(input.metaFields)), partial_update: false }],
    })
    verify(reply.data.result === 'success')
    return 'completed'
  }
  if (action === 'archive' || action === 'unarchive' || action === 'enable' || action === 'disable') {
    const reply = await sdk.updateDocumentStatus(dataset, action === 'unarchive' ? 'un_archive' : action, [document])
    verify(reply.data.result === 'success')
    return 'processing'
  }
  // 仅传 name 走官方改名分支。内容替换、仅设置重解析都保留原有文档语言、类型和 ID。
  const settings = {
    name: state.title,
    doc_form: typeof doc.doc_form === 'string' ? doc.doc_form : undefined,
    doc_language: typeof doc.doc_language === 'string' ? doc.doc_language : undefined,
  }
  let reply
  if (action === 'rename') {
    reply = await sdk.updateDocumentByText(dataset, document, { name: validName(input.title) })
  } else if (action === 'edit') {
    reply = await sdk.updateDocumentByText(dataset, document, { ...settings, text: body(input.content) })
  } else if (action === 'replace' || action === 'reparse') {
    const form = new FormData()
    if (action === 'replace') {
      if (!input.bytes?.length) throw new Error('invalidRequest')
      form.set('file', new Blob([input.bytes]), validName(input.filename))
    }
    form.set('data', JSON.stringify(settings))
    reply = await sdk.updateDocumentByFile(dataset, document, form)
  } else throw new Error('unsupportedAction')
  const result = row(reply.data.document)
  confirmedDocument(result, snapshot)
  if (action === 'rename') verify(result.name === input.title)
  return action === 'rename' ? 'completed' : 'processing'
}

function ragflowSettings(snapshot: Snapshot, input: DocumentMutation): Row {
  const { doc } = snapshot
  switch (input.action) {
    case 'enable': case 'disable': return { enabled: input.action === 'enable' ? 1 : 0 }
    case 'rename': {
      const name = validName(input.title)
      if (extname(name).toLowerCase() !== extname(snapshot.state.title).toLowerCase()) throw new Error('formatUnsupported')
      return { name }
    }
    case 'metadata': {
      const meta = jsonObject(input.metaFields)
      for (const value of Object.values(meta)) {
        const list = Array.isArray(value) ? value : [value]
        if (list.some(item => typeof item !== 'string' && typeof item !== 'number')) throw new Error('invalidRequest')
      }
      return { meta_fields: meta }
    }
    case 'parser': {
      const settings = jsonObject(input.parser)
      if (Object.keys(settings).some(key => key !== 'chunk_method' && key !== 'parser_config')) throw new Error('invalidRequest')
      const changes: Row = {}
      if (settings.chunk_method !== doc.chunk_method) {
        if (typeof settings.chunk_method !== 'string' || !settings.chunk_method.trim()) throw new Error('invalidRequest')
        changes.chunk_method = settings.chunk_method
      }
      if (!isDeepStrictEqual(settings.parser_config, doc.parser_config)) changes.parser_config = row(settings.parser_config)
      if (!Object.keys(changes).length) throw new Error('invalidRequest')
      return changes
    }
    default: throw new Error('unsupportedAction')
  }
}

function chunkPath({ dataset, document }: Target) {
  return `/datasets/${dataset}/documents/${document}/chunks`
}

async function mutateRagflow(services: RagServices, source: KnowledgeSource, snapshot: Snapshot,
  input: DocumentMutation): Promise<MutationResult['status']> {
  const { dataset, document, segment, doc, chunk } = snapshot
  const { action } = input
  const { ragflow } = services
  const path = `/datasets/${dataset}/documents`
  if (segment) {
    if (action === 'deleteChunk') {
      const reply = await ragflow(source, chunkPath(snapshot), { chunk_ids: [segment] }, 'DELETE')
      verify(row(reply.data).deleted_count === 1)
      return 'completed'
    }
    const change: Row = action === 'editChunk' ? { content: body(input.content) } : { available: action === 'enable' }
    // 只有返回历史版本的部署支持服务端版本锁。无版本时也要先复查完整正文和权限。
    const version = chunk?.version_int ?? chunk?.version
    if (doc.operator_permission && typeof version === 'number' && Number.isSafeInteger(version) && version >= 0) {
      change.expected_version = version
    }
    const reply = await ragflow(source, chunkPath(snapshot) + '/' + segment, change, 'PATCH')
    verify(row(reply.data).status === 'processing')
    return 'processing'
  }
  if (action === 'append') {
    const reply = await ragflow(source, chunkPath(snapshot), { content: body(input.content) })
    const result = row(reply.data)
    const added = row(result.chunk)
    verify(added.id && added.document_id === document && (added.dataset_id ?? dataset) === dataset)
    return result.status === 'processing' ? 'processing' : 'completed'
  }
  if (action === 'delete') {
    const reply = await ragflow(source, path, { ids: [document] }, 'DELETE')
    verify(row(reply.data).deleted === 1)
    return 'completed'
  }
  if (action === 'stop') {
    const reply = await ragflow(source, `/datasets/${dataset}/chunks`, { document_ids: [document] }, 'DELETE')
    if (reply.data != null) verify(row(reply.data).success_count === 1)
    return 'processing'
  }
  if (action === 'reparse') {
    await services.startParsing(source, dataset, document, doc, true)
    return 'processing'
  }
  const change = ragflowSettings(snapshot, input)
  const reply = await ragflow(source, path + '/' + document, change, 'PATCH')
  const result = row(reply.data)
  confirmedDocument(result, snapshot)
  if (action === 'rename') verify(result.name === change.name)
  return 'completed'
}

function documentVersion(source: KnowledgeSource, target: Target, doc: Row, fields: Row[], chunk?: Row) {
  // 此处不可直接哈希整个响应。浏览次数、解析耗时以及缩略图临时链接可能在每次读取时变化。
  const keys = [
    'name', 'updated_at', 'update_time', 'status', 'enabled', 'archived', 'display_status', 'operator_permission',
    'indexing_status', 'ingestion_status', 'run', 'size', 'content_hash', 'segment_count', 'chunk_count',
    'tokens', 'token_count', 'data_source_info', 'doc_form', 'doc_language', 'doc_metadata', 'meta_fields',
    'dataset_process_rule_id', 'chunk_method', 'parser_config', 'pipeline_id', 'pipeline_version_id',
  ]
  const chunkKeys = ['content', 'content_with_weight', 'answer', 'version_int', 'version', 'enabled', 'available',
    'available_int', 'updated_at', 'status', 'child_chunks', 'keywords', 'important_kwd', 'question_kwd']
  const values = [source.id, target, fields, keys.map(key => doc[key]), chunkKeys.map(key => chunk?.[key])]
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

// Dify SegmentDetailResponse 可能不带子块。使用独立分页接口，并核对页号、归属和总数。
async function difyChildren(sdk: KnowledgeBaseClient, dataset: string, document: string, segment: string) {
  const children = new Map<string, Row>()
  for (let page = 1; ; page++) {
    const { data } = await sdk.listChildChunks(dataset, document, segment, { page, limit: 100 })
    if (data.page !== page || typeof data.total !== 'number' || !Number.isSafeInteger(data.total)) throw new Error('documentChanged')
    const entries = rows(data.data)
    for (const item of entries) {
      if (typeof item.id !== 'string' || children.has(item.id) || item.segment_id !== segment
        || (item.document_id ?? document) !== document || (item.dataset_id ?? dataset) !== dataset) throw new Error('documentChanged')
      children.set(item.id, item)
    }
    if (children.size === data.total) return [...children.values()]
    if (!entries.length || children.size > data.total || data.total_pages === page) throw new Error('documentChanged')
  }
}

export function createRagMutations(services: RagServices) {
  const { dify, splitDoc, part } = services

  async function inspect(source: KnowledgeSource, nodeId: string, chunkId?: string): Promise<Snapshot> {
    const target: Target = splitDoc(nodeId)
    const { dataset, document } = target
    if (chunkId !== undefined) {
      const pieces = chunkId.split(':')
      if (pieces.length > (dify ? 2 : 1)) throw new Error('invalidRequest')
      target.segment = part(pieces[0])
      if (pieces.length === 2) target.child = part(pieces[1])
    }
    const sdk = dify ? services.client(source) : undefined
    let fields: Row[] = []
    if (sdk) {
      const { data } = await sdk.getDataset(dataset)
      if (data.id !== dataset || data.provider === 'external') throw new Error('writeDenied')
      if (Array.isArray(data.doc_metadata)) fields = rows(data.doc_metadata)
    }
    const doc = await services.readDocument(source, dataset, document)
    if (!doc || doc.id !== document || (doc.dataset_id ?? doc.kb_id ?? (dify ? dataset : undefined)) !== dataset
      || typeof doc.name !== 'string' || !doc.name.trim()) throw new Error('documentChanged')
    // 社区版的 handler/stub.go 返回空权限表，Go 读取缺失项得到 0，由后端核准每次操作。
    // 企业版明确返回权限时按写、管理、所有者三种授权检查。
    const writeAccess = 2 | 4 | 8
    const mask = doc.operator_permission
    if (!dify && typeof mask === 'number' && mask !== 0 && !(mask & writeAccess)) throw new Error('writeDenied')

    let chunk: Row | undefined
    let state: DocumentState
    const { segment, child } = target
    if (segment) {
      const result = sdk ? (await sdk.getSegment(dataset, document, segment)).data
        : await services.ragflow(source, chunkPath(target) + '/' + segment)
      const parent = row(result.data)
      if (parent.id !== segment || (parent.document_id ?? parent.doc_id) !== document
        || (parent.dataset_id ?? parent.kb_id ?? dataset) !== dataset) throw new Error('documentChanged')
      let children = sdk && Array.isArray(parent.child_chunks) ? rows(parent.child_chunks) : []
      if (sdk && doc.doc_form === 'hierarchical_model' && (!children.length || parent.has_more
        || Number(parent.child_chunk_count) > children.length)) {
        children = await difyChildren(sdk, dataset, document, segment)
        parent.child_chunks = children
      }
      chunk = child ? children.find(entry => entry.id === child && entry.segment_id === segment) : parent
      if (!chunk) throw new Error('documentChanged')
      state = chunkState(dify, doc, chunk, doc.name, target)
      if (sdk && !child && doc.doc_form === 'hierarchical_model') {
        state.actions.push('append')
        state.children = children.filter(entry => entry.segment_id === segment).map((entry, index) => ({
          id: segment + ':' + part(entry.id), title: '子分块 ' + (entry.position ?? index + 1),
        }))
        state.reason = '新增内容会作为当前分块的子分块。'
      }
    } else {
      state = documentState(dify, doc, fields, doc.name)
    }
    state.version = documentVersion(source, target, doc, fields, chunk)
    return { ...target, doc, chunk, state, fields }
  }

  async function mutateDocument(source: KnowledgeSource, input: DocumentMutation): Promise<MutationResult> {
    if (input.action === 'rename') {
      const title = validName(input.title)
      const existing = await services.findName(source, splitDoc(input.nodeId).dataset, title)
      if (existing.some(item => item.id !== input.nodeId && item.title === title)) throw new Error('documentExists')
    }
    const snapshot = await inspect(source, input.nodeId, input.chunkId)
    if (snapshot.state.version !== input.expectedVersion) throw new Error('documentChanged')
    if (!snapshot.state.actions.includes(input.action)) throw new Error('unsupportedAction')
    try {
      const status = dify ? await mutateDify(services.client(source), snapshot, input)
        : await mutateRagflow(services, source, snapshot, input)
      return { status, documentId: input.nodeId }
    } catch (error) {
      if (error instanceof Error && /^(?:documentChanged|documentExists|writeDenied|uploadTooLarge|formatUnsupported|invalidRequest|unsupportedAction)$/u.test(error.message)) throw error
      // 网络中断、非预期回执均不自动重试，以免叠加远端已经执行的修改。
      throw new Error('writeUncertain')
    }
  }

  return {
    inspectForBatch: inspect,
    async inspectDocument(source: KnowledgeSource, nodeId: string, chunkId?: string) {
      return (await inspect(source, nodeId, chunkId)).state
    },
    mutateDocument,
  }
}
