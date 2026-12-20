import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { manageLibrary, stageLibrary } from '../node/library-management.js'
import { createRagAdapter } from '../node/rag-apis.js'
import type { KnowledgeSource, LibraryInput } from '../node/types.js'
import { recordManagement } from './library-coverage.js'

// 从 Dify 2f409bc9 KnowledgeFS 控制器逐项提取方法及路径。独立于运行时代码和动作门禁。
const cases: [string, string, string, Record<string, unknown>?, boolean?][] = [
  ['fsListDocuments', 'GET', '/documents'],
  ['fsBulkDeleteDocuments', 'DELETE', '/documents/bulk', {documentIds: ['pick']}, true],
  ['fsReindexDocuments', 'POST', '/documents/reindex', {documentIds: ['pick']}, true],
  ['fsGetDocument', 'GET', '/documents/:document_id'],
  ['fsUpdateDocumentMetadata', 'PATCH', '/documents/:document_id', {patch: {name: '改名'}}],
  ['fsDeleteDocument', 'DELETE', '/documents/:document_id', undefined, true],
  ['fsGetDocumentOutline', 'GET', '/documents/:document_id/outline'],
  ['fsListDocumentRevisions', 'GET', '/documents/:document_id/revisions'],
  ['fsListDocumentChunks', 'GET', '/documents/:document_id/revisions/:revision/chunks'],
  ['fsGetDocumentChunk', 'GET', '/documents/:document_id/revisions/:revision/chunks/:chunk_id'],
  ['fsGetCompilationJob', 'GET', '/jobs/:job_id'],
  ['fsCancelCompilationJob', 'DELETE', '/jobs/:job_id'],
  ['fsRetryCompilationJob', 'POST', '/jobs/:job_id/retry'],
  ['fsGetBulkJob', 'GET', '/bulk-jobs/:job_id'],
  ['fsCreateQuery', 'POST', '/queries/admission', {query: '检索', mode: 'fast'}],
  ['fsQueryStream', 'POST', '/knowledge-fs/query-stream'],
  ['fsGetSettings', 'GET', '/settings'],
  ['fsUpdateSettings', 'PATCH', '/settings', {retrieval: {topK: 5}}],
  ['fsListSources', 'GET', '/sources'],
  ['fsCreateSource', 'POST', '/sources', {type: 'web', uri: 'https://example.org/doc', name: '示例', connectionId: 'pick'}],
  ['fsGetSource', 'GET', '/sources/:source_id'],
  ['fsUpdateSource', 'PATCH', '/sources/:source_id', {name: '新名称'}],
  ['fsDeleteSource', 'DELETE', '/sources/:source_id', undefined, true],
  ['fsTestSource', 'POST', '/sources/:source_id/test'],
  ['fsSourceCrawl', 'POST', '/sources/:source_id/crawl', undefined, true],
  ['fsListSourcePages', 'GET', '/sources/:source_id/pages'],
  ['fsImportPages', 'POST', '/sources/:source_id/import', {pages: [{type: 'doc', workspaceId: 'ws', pageId: 'page'}]}, true],
  ['fsListSourceFiles', 'GET', '/sources/:source_id/files'],
  ['fsImportFiles', 'POST', '/sources/:source_id/import-files', {files: [{id: 'file', name: '文章'}]}, true],
  ['fsListResearchTasks', 'GET', '/research-tasks'],
  ['fsCreateResearchTask', 'POST', '/research-tasks', {query: '什么是知识库', budgetUsd: 1}, true],
  ['fsPlanResearchTask', 'POST', '/research-tasks/plan', {query: '规划'}],
  ['fsGetResearchTask', 'GET', '/research-tasks/:task_id'],
  ['fsCancelResearchTask', 'DELETE', '/research-tasks/:task_id'],
  ['fsListResearchTaskPartials', 'GET', '/research-tasks/:task_id/partials'],
  ['fsListTraces', 'GET', '/traces'],
  ['fsGetTrace', 'GET', '/traces/:trace_id'],
  ['fsTraceEvidence', 'GET', '/traces/:trace_id/evidence'],
  ['fsTraceConflicts', 'GET', '/traces/:trace_id/conflicts'],
  ['fsTraceMissing', 'GET', '/traces/:trace_id/missing'],
  ['fsListLogicalDocuments', 'GET', '/logical-documents'],
  ['fsGetLogicalDocument', 'GET', '/logical-documents/:document_id'],
  ['fsDeleteLogicalDocument', 'DELETE', '/logical-documents/:document_id', undefined, true],
  ['fsResolveDocumentReference', 'GET', '/document-references/resolve'],
  ['fsGetDeletionJob', 'GET', '/deletion-jobs/:job_id'],
  ['fsRetryDeletionJob', 'POST', '/deletion-jobs/:job_id/retry', undefined, true],
  ['fsResumeResearchTask', 'POST', '/research-tasks/:task_id/resume'],
  ['fsListBackgroundTasks', 'GET', '/background-tasks'],
  ['fsGetProfileMigration', 'GET', '/settings/migrations/:migration_id'],
  ['fsSyncSource', 'POST', '/sources/:source_id/sync', undefined, true],
  ['fsPreviewSourceCrawl', 'POST', '/sources/:source_id/crawl-preview', undefined, true],
  ['fsImportSelectedSourceCrawl', 'POST', '/sources/:source_id/crawl-import', {sourceUrls: ['https://example.org/p']}, true],
  ['fsImportSourceWorkflow', 'POST', '/sources/:source_id/workflow-imports', {items: [{id: 'file', providerItemId: 'item', name: '资料'}], kind: 'online-drive-import'}, true],
  ['fsGetSourceSyncPolicy', 'GET', '/sources/:source_id/sync-policy'],
  ['fsUpdateSourceSyncPolicy', 'PUT', '/sources/:source_id/sync-policy', {enabled: true, mode: 'interval'}],
  ['fsListSourceConnections', 'GET', '/source-connections'],
  ['fsCreateSourceConnection', 'POST', '/source-connections', {configuration: {region: 'cn'}, providerId: 'plugin', name: '已有连接'}],
  ['fsRefreshSourceConnection', 'POST', '/source-connections/:connection_id/refresh'],
  ['fsListSourceWorkflows', 'GET', '/source-workflows'],
  ['fsGetSourceWorkflow', 'GET', '/source-workflows/:run_id'],
  ['fsCancelSourceWorkflow', 'POST', '/source-workflows/:run_id/cancel', {reason: '关闭'}],
  ['fsRetrySourceWorkflow', 'POST', '/source-workflows/:run_id/retry'],
  ['fsListCrawlPreviewPages', 'GET', '/source-workflows/:run_id/pages'],
  ['fsSelectCrawlPreviewPages', 'POST', '/source-workflows/:run_id/selection', {pageIds: ['page']}, true],
  ['fsGetDeletionBatch', 'GET', '/deletion-batches/:batch_id'],
  ['fsListDocumentProcessingTasks', 'GET', '/logical-documents/:document_id/processing-tasks'],
  ['fsGetDocumentProcessingTask', 'GET', '/logical-documents/:document_id/processing-tasks/:task_id'],
  ['fsListSourceProviders', 'GET', '/source-providers'],
  ['fsUploadQueryImage', 'POST', '/query-images'],
]

const source: KnowledgeSource = { id: 'ks_' + 'a'.repeat(24), name: '隔离验收', type: 'dify', baseUrl: 'https://kb.example/proxy',
  authMode: 'bearer', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '' }
const origin = 'https://kb.example'
const prefix = '/proxy/v1/knowledge-fs/spaces/control'
const base = { control_space_id: 'control' }
const file = { name: '问答.png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=' }

function fixture() {
  const secret = randomUUID()
  const key = randomUUID()
  const grant = randomUUID()
  const calls: { method: string; path: string; data: Record<string, unknown>; headers: Headers; url: URL }[] = []
  const state = { version: 7, fail: '' }
  const adapter = createRagAdapter('dify', async (target, init) => {
    const url = new URL(String(target))
    equal(url.origin, origin)
    equal(init?.redirect, 'error')
    const stream = url.pathname === '/proxy/v1/knowledge-fs/query-stream'
    ok(url.pathname.startsWith(prefix + '/') || stream)
    const headers = new Headers(init?.headers)
    equal(headers.get('authorization'), 'Bearer ' + (stream ? grant : key))
    const path = stream ? '/knowledge-fs/query-stream' : url.pathname.slice(prefix.length)
    const method = init?.method ?? ''
    const data = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    calls.push({ path, method, headers, url, data })
    if (state.fail === 'denied') return new Response(null, { status: 403 })
    if (stream) {
      equal(headers.get('X-Trace-ID'), 'trace')
      equal(data.knowledgeSpaceId, 'internal')
      return new Response('event: ' + (state.fail === 'stream' ? 'error' : 'completed') + '\ndata: {"answer":"回答"}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const record = { id: 'pick', version: state.version, revision: 11, row_version: 17, sync_policy: { revision: 13 },
      token: secret, configuration: { unsafe: secret }, metadata: { password: secret }, url: 'https://example.org/image?signature=' + secret }
    if (method === 'GET') {
      if (path === '/sources/pick/files') {
        const next = !url.searchParams.has('continuationToken')
        return Response.json({ buckets: [{ files: [{ id: next ? 'entry1' : 'entry2' }], is_truncated: next, continuation_token: secret }] })
      }
      if (path === '/source-connections') return Response.json({ data: [record] })
      if (path === '/documents') {
        const next = !url.searchParams.has('cursor') || state.fail === 'cycle'
        return Response.json({ data: [{ ...record, id: next ? 'pick' : 'other' }], next_cursor: next ? secret : null })
      }
      return Response.json(record)
    }
    if (path === '/queries/admission') return Response.json({ operation_id: 'createQuery', token: grant,
      trace_id: 'trace', url: 'https://other.example/stream', request: { ...data, knowledgeSpaceId: 'internal' } })
    if (path === '/query-images') {
      ok(init?.body instanceof FormData)
      const image = init.body.get('file')
      ok(image instanceof File)
      equal(image.type, 'image/png')
      return Response.json({ upload_file_id: randomUUID(), byte_size: image.size, mime_type: image.type }, { status: 201 })
    }
    if (path === '/documents/bulk') return Response.json({ total: 1, results: [{ document_id: 'pick', status: state.fail === 'rejected' ? 'rejected' : 'accepted' }] }, { status: 202 })
    if (path === '/documents/reindex') return Response.json({ total: data.all ? 2 : 1, items: [{ status: 'queued' }], bulk_job_id: 'bulk' }, { status: 202 })
    if (method === 'DELETE' && !/jobs|research-tasks/u.test(path)) return Response.json({ job: { id: 'delete', target_id: 'pick' } }, { status: 202 })
    if (path === '/settings') return Response.json({ settings: record })
    if (path.endsWith('/sync-policy')) return Response.json({ ...record, source_id: 'pick' })
    if (path.endsWith('/plan')) return Response.json({ budget: {}, steps: [], retrieval_plan: {} })
    return Response.json({ ...record, valid: true })
  }, key)
  function clean(value: unknown) {
    for (const forbidden of [grant, key, secret]) ok(!JSON.stringify(value).includes(forbidden), '返回内容不得含密钥或续页令牌')
  }
  async function review(action: string, values: LibraryInput['values']) {
    const stage = stageLibrary({ action })
    const bytes = Buffer.from(JSON.stringify(values))
    const before: number = calls.length
    const preview = await manageLibrary(adapter, source, stage, bytes, 'preview', false)
    ok('readOnly' in preview)
    ok(calls.slice(before).every(call => call.method === 'GET'))
    clean(preview)
    return { preview, commit: async () => {
      const result = await manageLibrary(adapter, source, stage, bytes, 'commit', false)
      ok('status' in result)
      clean(result)
      return result
    } }
  }
  return { adapter, calls, review, state }
}

test('每项 KnowledgeFS 管理操作走来源级目录和确认，命中官方 69 条固定方法路径', async () => {
  const { adapter, calls, review } = fixture()
  const catalog = await adapter.libraryActions(source)
  equal(calls.length, 0)
  const actions = catalog.actions.filter(item => item.id.startsWith('fs'))
  equal(actions.length, 68)
  for (const [id, method, pattern, settings, once] of cases) {
    if (id === 'fsQueryStream') continue
    const action = actions.find(item => item.id === id)
    ok(action?.fields?.some(field => field.key === 'control_space_id' && field.required))
    const values: LibraryInput['values'] = { ...base }
    const path = pattern.replace(/:(\w+)/gu, (_, field: string) => values[field] = field === 'revision' ? '1' : 'pick')
    if (settings) values.settings = JSON.stringify(settings)
    if (id === 'fsDeleteSource') values.documents = 'keep'
    if (id === 'fsResolveDocumentReference') Object.assign(values, { document_asset_id: 'pick', document_asset_version: '1' })
    if (id === 'fsUploadQueryImage') values.files = JSON.stringify([file])
    const before: number = calls.length
    const { preview, commit } = await review(id, values)
    equal(preview.readOnly, method === 'GET')
    if (!preview.readOnly) {
      const result = await commit()
      ok(result.status === 'processing' || result.status === 'completed')
    }
    const sent: typeof calls = calls.slice(before).filter(call => call.method === method && call.path === path)
    ok(sent.length, id + ' 必须使用对应的上游方法和路径')
    const request = sent[0]
    if (once) match(request.headers.get('Idempotency-Key') ?? '', /^[\w-]{36}$/u)
    if (id === 'fsUpdateSourceSyncPolicy') deepEqual(request.data, { ...settings, expectedSourceVersion: 7, expectedRevision: 13 })
    if (id === 'fsDeleteSource') equal(request.url.searchParams.get('documents'), 'keep')
    if (id === 'fsUpdateDocumentMetadata') equal(request.data.expectedRowVersion, 17)
    if (id === 'fsBulkDeleteDocuments') deepEqual(request.data, { documents: [{ documentId: 'pick', expectedRevision: 7 }] })
    if (id === 'fsCreateQuery') equal(calls.at(-1)?.path, '/knowledge-fs/query-stream')
    if (id === 'fsListDocuments' || id === 'fsListSourceFiles') equal(sent.length, 2)
    recordManagement('dify', id)
  }
  equal(cases.length, 69)
})

test('控制空间禁止从 Dataset 继承、拼接路径或注入账号密钥', async () => {
  const { review, calls } = fixture()
  await rejects(review('fsListDocuments', {}), /invalidRequest/)
  for (const control_space_id of ['../other', 'one%2ftwo', 'a?b']) await rejects(review('fsListDocuments', { control_space_id }), /invalidRequest/)
  for (const settings of [{ configuration: { password: 'x' } }, { credentials: { api_key: 'x' } }, { authKind: 'api-key' },
    { configuration: { authorization: 'x' } }, { url: '/datasets/' }]) {
    await rejects(review('fsCreateSourceConnection', { ...base, settings: JSON.stringify(settings) }), /invalidRequest/)
  }
  equal(calls.length, 0)
})

test('版本变化、撤销空间访问、循环游标和问答事件错误都不能误报成功', async () => {
  const { review, calls, state } = fixture()
  const remove = await review('fsDeleteDocument', { ...base, document_id: 'pick' })
  state.version++
  await rejects(remove.commit(), /documentChanged/)
  const source = await review('fsDeleteSource', { ...base, documents: 'cascade', source_id: 'pick' })
  match(source.preview.summary ?? '', /连同文档/u)
  state.fail = 'denied'
  await rejects(source.commit(), /writeDenied/)
  state.fail = 'cycle'
  await rejects(review('fsListDocuments', base), /directoryChanged/)
  ok(calls.every(call => call.method === 'GET'))
  state.fail = 'stream'
  const failed = await review('fsCreateQuery', { ...base, settings: '{"query":"测试"}' })
  await rejects(failed.commit(), /writeUncertain/)
})

test('整库重建预演包含所有页，拒绝批量任务部分受理时误报成功', async () => {
  const { review, state } = fixture()
  const all = await review('fsReindexDocuments', { ...base, settings: '{"all":true}' })
  equal(all.preview.count, 2)
  match(all.preview.summary ?? '', /整个空间/u)
  equal((await all.commit()).status, 'processing')
  state.fail = 'rejected'
  const partial = await review('fsBulkDeleteDocuments', { ...base, settings: '{"documentIds":["pick"]}' })
  equal((await partial.commit()).status, 'partial')
})
