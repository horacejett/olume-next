import { toast } from 'sonner'
import type {
  KnowledgeChunkPage, KnowledgeDocDetail, KnowledgeDocumentCreateInput, KnowledgeDocumentCreateResult,
  KnowledgeGraphNode, KnowledgeNode, KnowledgeReference, KnowledgeSubGraph, KnowledgeSearchResponse,
} from './shared'
import type { DocumentMutation, DocumentState, LibraryInput, LibraryOption, LibraryPreview, LibraryResult, LibraryState, MutationResult } from '../node/types'
import type { KnowledgeSource } from './shared'
import { call, sourceActions } from './sources'

interface DirectoryPage {
  items: (KnowledgeNode & { status?: string })[]
  nextCursor?: string
  incomplete?: boolean
}

interface SearchHit {
  source: string
  nodeId: string
  generation: string
  title: string
  sourceLabel: string
  excerpt?: string
}

async function directory(sourceId: string, parentId?: string, writeTargets = false, complete = false): Promise<KnowledgeNode[]> {
  const nodes: KnowledgeNode[] = []
  const visited = new Set<string>()
  let cursor: string | undefined
  let partial = false
  do {
    const page: DirectoryPage = await call(sourceId, parentId ? 'browse' : 'bases', { parentId, paged: true, cursor, writeTargets })
    for (const item of page.items) {
      nodes.push({ ...item, sourceId, meta: item.status ? { statusText: item.status } : undefined })
    }
    cursor = page.nextCursor
    if (cursor && visited.has(cursor)) throw new Error('目录发生变化，请刷新后重试。')
    if (cursor) visited.add(cursor)
    partial ||= Boolean(page.incomplete)
  } while (cursor)
  if (partial && complete) throw new Error('目录不完整，请刷新后再批量选择文档。')
  if (partial) toast.warning('仅显示了部分目录。可按文档名称搜索。')
  return nodes
}

const CHUNK_BYTES = 128 * 1024
async function createDocument(input: KnowledgeDocumentCreateInput): Promise<KnowledgeDocumentCreateResult> {
  const { sourceId, targetId, title, mode, targetName, generation, value } = input
  const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '-').replace(/\.md$/iu, '')
  const file = mode === 'file' ? input.fileAccess
    : new File([value ?? ''], name + (mode === 'url' ? '.url' : '.md'), { type: 'text/plain' })
  if (!file || file.size < 1) throw new Error('请选择非空文件。')
  const { uploadId } = await call<{ uploadId: string }>(sourceId, 'createBegin',
    { targetId, title, mode, targetName, referenceGeneration: generation, filename: file.name, size: file.size })
  const result = await sendDocument<KnowledgeDocumentCreateResult>(sourceId, uploadId, file, 'createFinish')
  return { ...result, message: result.status === 'processing' ? '文档已上传，正在建立索引。' : '已将文档保存到知识库。' }
}

async function sendDocument<T>(sourceId: string, uploadId: string, file: Blob, finish: 'createFinish' | 'changeFinish' | 'libraryPreview',
    scope: { referenceGeneration?: string, referenceEpoch?: string } = {}): Promise<T> {
  let committed = false
  try {
    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
      const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer())
      let chunk = ''
      for (let at = 0; at < bytes.length; at += 8192) chunk += String.fromCharCode(...bytes.subarray(at, at + 8192))
      await call(sourceId, 'createChunk', { uploadId, offset, chunk: btoa(chunk) })
    }
    const result = await call<T>(sourceId, finish, { ...scope, uploadId })
    committed = true
    return result
  } finally {
    if (!committed) await call(sourceId, 'createCancel', { uploadId }).catch(() => {})
  }
}

function scopeOf(source: KnowledgeSource) {
  return { referenceGeneration: source.generation, referenceEpoch: source.epoch }
}

async function inspectDocument(source: KnowledgeSource, nodeId: string, chunkId?: string): Promise<DocumentState> {
  const params = { ...scopeOf(source), nodeId, chunkId }
  type Page = DocumentState & { nextCursor?: string }
  const first = await call<Page>(source.id, 'inspectDocument', params)
  const { nextCursor, ...state } = first
  let cursor = nextCursor
  while (cursor) {
    const page = await call<Page>(source.id, 'inspectDocument', { ...params, cursor, expectedVersion: state.version })
    if (page.nextCursor === cursor || page.version !== state.version) throw new Error('文档已变化，请重新打开。')
    state.content = (state.content ?? '') + (page.content ?? '')
    cursor = page.nextCursor
  }
  return state
}

async function changeDocument(source: KnowledgeSource, input: Omit<DocumentMutation, 'bytes'>, file?: File) {
  const { nodeId, chunkId, action, expectedVersion, title, targetId, content, ...metadata } = input
  const data = file ?? new Blob([action === 'metadata' || action === 'parser' ? JSON.stringify(metadata) : content ?? ''])
  const scope = scopeOf(source)
  const { uploadId } = await call<{ uploadId: string }>(source.id, 'changeBegin', {
    ...scope, nodeId, chunkId, action, expectedVersion, title, targetId, size: data.size, filename: file?.name,
  })
  return sendDocument<MutationResult>(source.id, uploadId, data, 'changeFinish', scope)
}

interface Fragment { fragment: string; next?: string }
async function libraryResponse<T extends object>(source: KnowledgeSource, reply: T | Fragment): Promise<T> {
  if (!('fragment' in reply)) return reply
  const pieces = [reply.fragment]
  let cursor = reply.next
  while (cursor) {
    const page = await call<Fragment>(source.id, 'libraryNext', { ...scopeOf(source), cursor })
    pieces.push(page.fragment)
    cursor = page.next
  }
  return JSON.parse(pieces.join(''))
}

async function libraryActions(source: KnowledgeSource, baseId?: string, selection?: LibraryInput) {
  const reply = await call<LibraryState | Fragment>(source.id, 'libraryActions',
    { ...scopeOf(source), baseId, action: selection?.action, selection: selection?.values })
  return libraryResponse<LibraryState>(source, reply)
}

async function libraryDocuments(source: KnowledgeSource, baseId: string, signal: AbortSignal) {
  const docs = new Map<string, LibraryOption>()
  const visited = new Set<string>()
  const queue = [{ id: baseId, path: '' }]
  for (const { id, path } of queue) {
    signal.throwIfAborted()
    if (visited.has(id)) continue
    visited.add(id)
    const children = await directory(source.id, id, false, true)
    for (const item of children) {
      // WeKnora 的 list_documents 已包含目录内文档，根下额外的「维基页面」由维基操作单独管理。
      if (item.kind === 'folder' && source.type !== 'weknora') queue.push({ id: item.id, path: path + item.title + ' / ' })
      if (source.type === 'llmwiki' && /^(index|log)\.md$/iu.test(item.id)) continue
      if (item.kind === 'doc') docs.set(item.id, { id: item.id, title: path + item.title })
    }
  }
  return [...docs.values()]
}

async function cancelLibrary(source: KnowledgeSource, uploadId?: string) {
  if (uploadId) await call(source.id, 'createCancel', { ...scopeOf(source), uploadId }).catch(() => {})
}

async function previewLibrary(source: KnowledgeSource, { baseId, action, values }: LibraryInput): Promise<LibraryPreview> {
  const file = new Blob([JSON.stringify(values)])
  const scope = scopeOf(source)
  const { uploadId } = await call<{ uploadId: string }>(source.id, 'libraryBegin', { ...scope, baseId, action, size: file.size })
  const reply = await sendDocument<LibraryPreview | Fragment>(source.id, uploadId, file, 'libraryPreview', scope)
  try {
    const preview = await libraryResponse<LibraryPreview>(source, reply)
    return { ...preview, uploadId: preview.readOnly ? undefined : uploadId }
  } catch (error) {
    await cancelLibrary(source, uploadId)
    throw error
  }
}

async function submitLibrary(source: KnowledgeSource, uploadId: string) {
  try {
    const reply = await call<LibraryResult | Fragment>(source.id, 'changeFinish', { ...scopeOf(source), uploadId })
    return await libraryResponse<LibraryResult>(source, reply)
  } catch (error) {
    await cancelLibrary(source, uploadId)
    throw error
  }
}

export function referenceText(references: KnowledgeReference[]): string {
  return references.map(({ sourceId, sourceName, nodeId, title, generation }) => {
    const identity = { source: sourceId, nodeId, referenceGeneration: generation }
    return '[' + sourceName + ' · ' + title + '] ' + JSON.stringify(identity)
  }).join('\n')
}

export const knowledge = {
  ...sourceActions,
  createDocument, inspectDocument, changeDocument,
  libraryActions, libraryDocuments, previewLibrary, cancelLibrary, submitLibrary,
  exportLibrary: (source: KnowledgeSource, filename: string, content: string) =>
    call<boolean>(source.id, 'libraryExport', { ...scopeOf(source), filename, content }),
  listWriteTargets: (source: string) => directory(source, undefined, true),
  listBases: (source: string, _refresh?: boolean) => directory(source),
  listChildren: (source: string, parentId: string, _refresh?: boolean) => directory(source, parentId),
  listChunks: (source: string, nodeId: string, cursor?: string) =>
    call<KnowledgeChunkPage>(source, 'chunks', { nodeId, cursor, structured: true }),
  getDocDetail: (source: string, nodeId: string, _refresh?: boolean) =>
    call<KnowledgeDocDetail>(source, 'read', { nodeId, structured: true }),
  graphOverview: (source: string) => call<KnowledgeSubGraph>(source, 'graph'),
  graphExpand: (source: string, nodeId: string) => call<KnowledgeSubGraph>(source, 'expand', { nodeId }),
  graphSearch: (source: string, query: string) => call<KnowledgeGraphNode[]>(source, 'search', { query, structured: true }),
  async search(query: string, sourceIds?: string[], limit = 20): Promise<KnowledgeSearchResponse> {
    const sources = (await sourceActions.listSources()).filter(source => source.enabled)
    const source = sourceIds ? sources.find(item => item.id === sourceIds[0]) : undefined
    if (!sources.length || (sourceIds && !source)) throw new Error('请重新选择已启用的知识源。')
    const { hits, failedSources } = source
      ? { hits: (await call<SearchHit[]>(source.id, 'search', { query, referenceGeneration: source.generation }))
        .map(hit => ({ ...hit, generation: source.generation, sourceLabel: source.name })), failedSources: [] }
      : await call<{ hits: SearchHit[], failedSources: string[] }>(sources[0].id, 'searchAll', { query })
    return {
      items: hits.slice(0, limit).map(hit => ({ ...hit, kind: 'doc', sourceId: hit.source, sourceName: hit.sourceLabel })),
      errors: failedSources.map(sourceName => ({ sourceName, sourceId: sources.find(item => item.name === sourceName)?.id || '',
        message: '未能搜索这个知识源，请稍后重试。' })),
    }
  },
  async openPreview(source: string, nodeId: string) {
    const url = new URL(await call<string>(source, 'preview', { nodeId }))
    if (url.protocol === 'https:') {
      window.location.assign(url.href)
      return
    }
    try {
      await navigator.clipboard.writeText(url.href)
      toast.success('已复制预览链接。')
    } catch {
      toast.error('无法复制预览链接，请检查剪贴板权限。')
    }
  },
}
