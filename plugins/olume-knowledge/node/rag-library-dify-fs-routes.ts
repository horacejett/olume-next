// 由 Dify 2f409bc9 api/controllers/service_api/knowledge_fs/resources.py 的 69 条公开路由整理。
// 文档和空间的权限模型不同。仅使用下表中的固定路由，路径参数不得指定 URL、方法或请求头。
import type { RequestMethod } from 'dify-client'
export interface SpaceRoute {
  id: string
  label: string
  group: string
  method: RequestMethod
  path: string
  query?: string
  fields?: string
  once?: boolean
}

export const spaceRoutes: SpaceRoute[] = [
  { id: 'fsListDocuments', group: '文档', label: '文档列表', method: 'GET', path: '/documents', query: 'limit cursor' },
  { id: 'fsBulkDeleteDocuments', group: '文档', label: '批量删除原件', method: 'DELETE', path: '/documents/bulk', fields: 'documentIds', once: true },
  { id: 'fsReindexDocuments', group: '文档', label: '重建索引', method: 'POST', path: '/documents/reindex', fields: 'all documentIds', once: true },
  { id: 'fsGetDocument', group: '文档', label: '文档详情', method: 'GET', path: '/documents/:document_id' },
  { id: 'fsUpdateDocumentMetadata', group: '文档', label: '修改文档属性', method: 'PATCH', path: '/documents/:document_id', fields: 'patch' },
  { id: 'fsDeleteDocument', group: '文档', label: '删除文档原件', method: 'DELETE', path: '/documents/:document_id', once: true },
  { id: 'fsGetDocumentOutline', group: '文档', label: '文档大纲', method: 'GET', path: '/documents/:document_id/outline' },
  { id: 'fsListDocumentRevisions', group: '文档', label: '修订历史', method: 'GET', path: '/documents/:document_id/revisions', query: 'limit cursor' },
  { id: 'fsListDocumentChunks', group: '文档', label: '修订分块', method: 'GET', path: '/documents/:document_id/revisions/:revision/chunks', query: 'limit cursor query' },
  { id: 'fsGetDocumentChunk', group: '文档', label: '分块详情', method: 'GET', path: '/documents/:document_id/revisions/:revision/chunks/:chunk_id' },
  { id: 'fsGetCompilationJob', group: '任务', label: '编译任务', method: 'GET', path: '/jobs/:job_id' },
  { id: 'fsCancelCompilationJob', group: '任务', label: '取消编译', method: 'DELETE', path: '/jobs/:job_id' },
  { id: 'fsRetryCompilationJob', group: '任务', label: '重试编译', method: 'POST', path: '/jobs/:job_id/retry' },
  { id: 'fsGetBulkJob', group: '任务', label: '批量任务', method: 'GET', path: '/bulk-jobs/:job_id' },
  { id: 'fsCreateQuery', group: '问答与研究', label: '知识问答', method: 'POST', path: '/queries/admission', fields: 'query queryImages mode activeDocumentIds activeEntityIds sessionId' },
  { id: 'fsGetSettings', group: '设置', label: '空间设置', method: 'GET', path: '/settings' },
  { id: 'fsUpdateSettings', group: '设置', label: '更改空间设置', method: 'PATCH', path: '/settings', fields: 'embedding retrieval' },
  { id: 'fsListSources', group: '数据源', label: '数据源列表', method: 'GET', path: '/sources', query: 'limit cursor' },
  { id: 'fsCreateSource', group: '数据源', label: '创建数据源', method: 'POST', path: '/sources', fields: 'connectionId metadata name status type uri' },
  { id: 'fsGetSource', group: '数据源', label: '数据源详情', method: 'GET', path: '/sources/:source_id' },
  { id: 'fsUpdateSource', group: '数据源', label: '修改数据源', method: 'PATCH', path: '/sources/:source_id', fields: 'metadata name providerParameters syncAfterUpdate status uri' },
  { id: 'fsDeleteSource', group: '数据源', label: '删除数据源', method: 'DELETE', path: '/sources/:source_id', query: 'documents', once: true },
  { id: 'fsTestSource', group: '数据源', label: '测试数据源连接', method: 'POST', path: '/sources/:source_id/test' },
  { id: 'fsSourceCrawl', group: '数据源', label: '采集网页', method: 'POST', path: '/sources/:source_id/crawl', once: true },
  { id: 'fsListSourcePages', group: '数据源', label: '浏览在线文档', method: 'GET', path: '/sources/:source_id/pages', query: 'limit cursor parentId view' },
  { id: 'fsImportPages', group: '数据源', label: '导入在线页面', method: 'POST', path: '/sources/:source_id/import', fields: 'pages', once: true },
  { id: 'fsListSourceFiles', group: '数据源', label: '浏览网盘文件', method: 'GET', path: '/sources/:source_id/files', query: 'bucket maxKeys prefix' },
  { id: 'fsImportFiles', group: '数据源', label: '导入网盘文件', method: 'POST', path: '/sources/:source_id/import-files', fields: 'files', once: true },
  { id: 'fsListResearchTasks', group: '问答与研究', label: '研究任务列表', method: 'GET', path: '/research-tasks', query: 'limit cursor' },
  { id: 'fsCreateResearchTask', group: '问答与研究', label: '创建研究任务', method: 'POST', path: '/research-tasks', fields: 'query queryImages mode topK budgetUsd limits metadata', once: true },
  { id: 'fsPlanResearchTask', group: '问答与研究', label: '制定研究计划', method: 'POST', path: '/research-tasks/plan', fields: 'query queryImages mode topK budgetUsd' },
  { id: 'fsGetResearchTask', group: '问答与研究', label: '研究任务详情', method: 'GET', path: '/research-tasks/:task_id' },
  { id: 'fsCancelResearchTask', group: '问答与研究', label: '取消研究任务', method: 'DELETE', path: '/research-tasks/:task_id' },
  { id: 'fsListResearchTaskPartials', group: '问答与研究', label: '阶段性研究成果', method: 'GET', path: '/research-tasks/:task_id/partials', query: 'limit cursor' },
  { id: 'fsListTraces', group: '问答与研究', label: '问答记录', method: 'GET', path: '/traces', query: 'limit cursor source' },
  { id: 'fsGetTrace', group: '问答与研究', label: '追踪详情', method: 'GET', path: '/traces/:trace_id' },
  { id: 'fsTraceEvidence', group: '问答与研究', label: '追踪证据', method: 'GET', path: '/traces/:trace_id/evidence', query: 'limit cursor' },
  { id: 'fsTraceConflicts', group: '问答与研究', label: '追踪冲突', method: 'GET', path: '/traces/:trace_id/conflicts', query: 'limit cursor' },
  { id: 'fsTraceMissing', group: '问答与研究', label: '追踪缺失项', method: 'GET', path: '/traces/:trace_id/missing', query: 'limit cursor' },
  { id: 'fsListLogicalDocuments', group: '文档', label: '逻辑文档列表', method: 'GET', path: '/logical-documents', query: 'limit cursor' },
  { id: 'fsGetLogicalDocument', group: '文档', label: '逻辑文档详情', method: 'GET', path: '/logical-documents/:document_id' },
  { id: 'fsDeleteLogicalDocument', group: '文档', label: '删除逻辑文档', method: 'DELETE', path: '/logical-documents/:document_id', once: true },
  { id: 'fsResolveDocumentReference', group: '文档', label: '解析文档引用', method: 'GET', path: '/document-references/resolve', query: 'document_asset_id document_asset_version' },
  { id: 'fsGetDeletionJob', group: '任务', label: '删除进度', method: 'GET', path: '/deletion-jobs/:job_id' },
  { id: 'fsRetryDeletionJob', group: '任务', label: '重试删除', method: 'POST', path: '/deletion-jobs/:job_id/retry', once: true },
  { id: 'fsResumeResearchTask', group: '问答与研究', label: '恢复研究任务', method: 'POST', path: '/research-tasks/:task_id/resume' },
  { id: 'fsListBackgroundTasks', group: '任务', label: '后台任务列表', method: 'GET', path: '/background-tasks', query: 'limit cursor task_ids' },
  { id: 'fsGetProfileMigration', group: '设置', label: '模型迁移进度', method: 'GET', path: '/settings/migrations/:migration_id' },
  { id: 'fsSyncSource', group: '数据源', label: '同步数据源', method: 'POST', path: '/sources/:source_id/sync', once: true },
  { id: 'fsPreviewSourceCrawl', group: '数据源', label: '预览网页采集', method: 'POST', path: '/sources/:source_id/crawl-preview', once: true },
  { id: 'fsImportSelectedSourceCrawl', group: '数据源', label: '导入采集结果', method: 'POST', path: '/sources/:source_id/crawl-import', fields: 'sourceUrls pages replaceExistingSelection sourceUpdate desiredSyncPolicy', once: true },
  { id: 'fsImportSourceWorkflow', group: '数据源', label: '提交来源导入工作流', method: 'POST', path: '/sources/:source_id/workflow-imports', fields: 'items kind sourceUpdate desiredSyncPolicy', once: true },
  { id: 'fsGetSourceSyncPolicy', group: '数据源', label: '查看同步策略', method: 'GET', path: '/sources/:source_id/sync-policy' },
  { id: 'fsUpdateSourceSyncPolicy', group: '数据源', label: '修改同步策略', method: 'PUT', path: '/sources/:source_id/sync-policy', fields: 'customIntervalSeconds enabled mode' },
  { id: 'fsListSourceConnections', group: '连接与工作流', label: '连接列表', method: 'GET', path: '/source-connections', query: 'limit cursor' },
  { id: 'fsCreateSourceConnection', group: '连接与工作流', label: '创建端点连接', method: 'POST', path: '/source-connections', fields: 'authKind configuration name providerId' },
  { id: 'fsRefreshSourceConnection', group: '连接与工作流', label: '刷新来源连接', method: 'POST', path: '/source-connections/:connection_id/refresh' },
  { id: 'fsListSourceWorkflows', group: '连接与工作流', label: '来源工作流列表', method: 'GET', path: '/source-workflows', query: 'limit cursor sourceId' },
  { id: 'fsGetSourceWorkflow', group: '连接与工作流', label: '来源工作流详情', method: 'GET', path: '/source-workflows/:run_id' },
  { id: 'fsCancelSourceWorkflow', group: '连接与工作流', label: '取消来源工作流', method: 'POST', path: '/source-workflows/:run_id/cancel', fields: 'reason' },
  { id: 'fsRetrySourceWorkflow', group: '连接与工作流', label: '重试来源工作流', method: 'POST', path: '/source-workflows/:run_id/retry' },
  { id: 'fsListCrawlPreviewPages', group: '连接与工作流', label: '采集预览页面', method: 'GET', path: '/source-workflows/:run_id/pages', query: 'limit cursor' },
  { id: 'fsSelectCrawlPreviewPages', group: '连接与工作流', label: '选择并导入采集页面', method: 'POST', path: '/source-workflows/:run_id/selection', fields: 'pageIds', once: true },
  { id: 'fsGetDeletionBatch', group: '任务', label: '批量删除进度', method: 'GET', path: '/deletion-batches/:batch_id' },
  { id: 'fsListDocumentProcessingTasks', group: '文档', label: '文档处理任务列表', method: 'GET', path: '/logical-documents/:document_id/processing-tasks', query: 'limit cursor' },
  { id: 'fsGetDocumentProcessingTask', group: '文档', label: '文档处理任务详情', method: 'GET', path: '/logical-documents/:document_id/processing-tasks/:task_id' },
  { id: 'fsListSourceProviders', group: '连接与工作流', label: '来源提供方', method: 'GET', path: '/source-providers' },
  { id: 'fsUploadQueryImage', group: '问答与研究', label: '上传问答图片', method: 'POST', path: '/query-images' },
]

export const spacePrefix = '/knowledge-fs/spaces/'
export const spaceStream = '/knowledge-fs/query-stream'
const parameter = /^[\p{L}\p{N}_.:@~-]+$/u

export function spaceId(value: unknown) {
  if (typeof value !== 'string' || !parameter.test(value) || value === '.' || value === '..') throw new Error('invalidRequest')
  return value
}

export function spacePath(route: SpaceRoute, args: Record<string, string>) {
  return spacePrefix + spaceId(args.control_space_id) + route.path.replace(/:(\w+)/gu, (_, key: string) => {
    if (key === 'revision' && !/^[1-9]\d*$/u.test(args[key])) throw new Error('invalidRequest')
    return spaceId(args[key])
  })
}

export function spaceAllowed(method: string, path: string) {
  if (path === spaceStream) return method === 'POST'
  if (!path.startsWith(spacePrefix)) return false
  const [space, ...parts] = path.slice(spacePrefix.length).split('/')
  if (!space || !parts.length) return false
  spaceId(space)
  return spaceRoutes.some(route => {
    if (route.method !== method) return false
    const pattern = route.path.slice(1).split('/')
    return pattern.length === parts.length && pattern.every((segment, i) => segment.startsWith(':')
      ? segment === ':revision' ? /^[1-9]\d*$/u.test(parts[i]) : !!spaceId(parts[i])
      : segment === parts[i])
  })
}
