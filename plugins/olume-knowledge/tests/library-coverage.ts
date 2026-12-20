import { after } from 'node:test'
import { deepEqual } from 'node:assert/strict'
import type { KnowledgeSourceType } from '../node/types.js'

// 与上游管理入口逐项对照。记录成功的查询和实际提交，预演成功不计入写入覆盖。
const expected = {
  llmwiki: 'wikiBacklinks wikiUpdateIndex wikiImport wikiContext wikiInit wikiStatus wikiIndex wikiLog wikiLint wikiRebuild wikiRepair wikiFix wikiLinks wikiDelete wikiIngestPages wikiSources wikiIngest wikiReingest wikiRemove',
  weknora: 'createBase baseInfo pinBase updateBase duplicateBase copyBase taskProgress generateProfile tagList tagCreate tagUpdate tagDelete batchDelete batchReparse batchTags batchFolder renameFolder rebuildIndex batchMove clearBase deleteBase faqList faqSearch faqCreate faqUpdate faqSimilar faqBatch faqDelete faqImport faqExport faqProgress faqDisplay wikiStats wikiGraph wikiLint wikiAutoFix wikiRebuild wikiIssues wikiIssueStatus wikiFolders wikiFolderCreate wikiFolderUpdate wikiFolderDelete batchDownload batchStop batchUpload batchSummary chunkBatch chunkClear questionSave questionDelete questionRegenerate parseHistory parsePreview imageList imageEdit imageSettings imageValidate',
  ima: 'noteSearch noteJson noteAppend noteImport addReference baseInfo checkNames importUrls batchUpload addNotes',
  dify: 'createDataset deleteDatasets datasetInfo updateDataset deleteDataset createTag renameTag deleteTag bindTags unbindTags listFields createField renameField deleteField enableBuiltins disableBuiltins batchCreate batchEnable batchDisable batchReparse batchDelete batchExport batchArchive batchUnarchive batchMetadata batchAddChunks batchEnableChunks batchDisableChunks batchDeleteChunks batchUpload batchDownload',
  ragflow: 'searchDatasets searchDataset wikiPages knowledgeAvailable fileParents documentInfo documentThumbnails documentAssets chunkDetails editChunkFields startDocumentTasks stopDocumentTasks parserCatalog ingestionComponents createDataset deleteDatasets datasetInfo updateDataset deleteDataset batchCreate batchEnable batchDisable batchReparse batchDelete batchExport batchStop batchMetadata batchAddChunks batchEnableChunks batchDisableChunks batchDeleteChunks metadataConfig documentMetadataConfig metadataSummary applyParser checkEmbedding ingestionLogs graph documentGraph deleteGraph wikiPage editWiki skills deleteSkills batchUpload batchDownload fileList createFolder createVirtual fileUpload fileDownload moveFiles renameFile linkFiles unlinkFiles deleteFiles aggregateTags flattenedMetadata compilationStatus wikiTopics wikiAlteration wikiGraph wikiStructure navigation navigationChildren skillPage documentClaims ingestionSummary ingestionDetail ingestionProgress ingestionMessages compilationTemplates wikiPresets templateGroups templateGroup createTemplateGroup updateTemplateGroup deleteTemplateGroup pipelines pipeline clearSkills',
} satisfies Record<Exclude<KnowledgeSourceType, 'gbrain' | 'bisheng'>, string>

// 后台任务、流水线和按库同步另有协议与权限，分别要求各自的测试实际执行。
const pipelineActions = ['pipelineSources', 'pipelineNode', 'pipelineUpload', 'pipelineRun', 'pipelineStatus', 'workspaceModels', 'selectEmbeddingModel', 'selectRerankModel']
const taskActions = ['ingestionTasks', 'stopIngestionTasks', 'removeIngestionTasks']
const initializationActions = ['initializationInfo', 'initializationUpdate', 'initializationRun']
const syncActions = ['syncSources', 'syncTypes', 'syncInfo', 'syncCreate', 'syncRename', 'syncSettings', 'syncResources', 'syncAncestors', 'syncLogs', 'syncLog', 'syncRun', 'syncPause', 'syncResume', 'syncValidate', 'syncDelete']
const weknoraExtra = ['kbShares', 'kbShareCreate', 'kbShareUpdate', 'kbShareDelete', 'kbShared', 'kbOrgShares', 'kbOrgBases', 'kbGraph', 'kbHybrid', 'kbSearch', 'kbFiles', 'kbMoveTargets', 'kbWikiIndex', 'kbWikiSearch', 'kbWikiAcross', 'kbPreview', 'kbDownload', 'kbGalleryFile']
const difyExtra = ['difyRetrieve', 'difyCreateText', 'difyUpdateSegment', 'difyReprocess']
const connectorActions = ['connectorList', 'connectorInfo', 'connectorLogs', 'connectorSyncLogs', 'connectorCreate', 'connectorUpdate', 'connectorDelete', 'connectorRebuild', 'connectorResume', 'connectorTest']
const spaceActions = ['fsListDocuments', 'fsBulkDeleteDocuments', 'fsReindexDocuments', 'fsGetDocument', 'fsUpdateDocumentMetadata', 'fsDeleteDocument', 'fsGetDocumentOutline', 'fsListDocumentRevisions', 'fsListDocumentChunks', 'fsGetDocumentChunk', 'fsGetCompilationJob', 'fsCancelCompilationJob', 'fsRetryCompilationJob', 'fsGetBulkJob', 'fsCreateQuery', 'fsGetSettings', 'fsUpdateSettings', 'fsListSources', 'fsCreateSource', 'fsGetSource', 'fsUpdateSource', 'fsDeleteSource', 'fsTestSource', 'fsSourceCrawl', 'fsListSourcePages', 'fsImportPages', 'fsListSourceFiles', 'fsImportFiles', 'fsListResearchTasks', 'fsCreateResearchTask', 'fsPlanResearchTask', 'fsGetResearchTask', 'fsCancelResearchTask', 'fsListResearchTaskPartials', 'fsListTraces', 'fsGetTrace', 'fsTraceEvidence', 'fsTraceConflicts', 'fsTraceMissing', 'fsListLogicalDocuments', 'fsGetLogicalDocument', 'fsDeleteLogicalDocument', 'fsResolveDocumentReference', 'fsGetDeletionJob', 'fsRetryDeletionJob', 'fsResumeResearchTask', 'fsListBackgroundTasks', 'fsGetProfileMigration', 'fsSyncSource', 'fsPreviewSourceCrawl', 'fsImportSelectedSourceCrawl', 'fsImportSourceWorkflow', 'fsGetSourceSyncPolicy', 'fsUpdateSourceSyncPolicy', 'fsListSourceConnections', 'fsCreateSourceConnection', 'fsRefreshSourceConnection', 'fsListSourceWorkflows', 'fsGetSourceWorkflow', 'fsCancelSourceWorkflow', 'fsRetrySourceWorkflow', 'fsListCrawlPreviewPages', 'fsSelectCrawlPreviewPages', 'fsGetDeletionBatch', 'fsListDocumentProcessingTasks', 'fsGetDocumentProcessingTask', 'fsListSourceProviders', 'fsUploadQueryImage']
const groups = {
  'dify-knowledge-fs': { dify: spaceActions },
  'rag-connectors': { ragflow: connectorActions },
  'tencent-extended': { weknora: weknoraExtra },
  'dify-advanced': { dify: difyExtra },
  'rag-management': { dify: expected.dify.split(' '), ragflow: expected.ragflow.split(' ') },
  'tencent-management': { weknora: expected.weknora.split(' '), ima: expected.ima.split(' ') },
  'wiki-management': { llmwiki: expected.llmwiki.split(' ') },
  'dify-pipeline': { dify: pipelineActions },
  'rag-tasks': { ragflow: taskActions },
  'tencent-initialization': { weknora: initializationActions },
  'tencent-sync': { weknora: syncActions },
} satisfies Record<string, Partial<Record<keyof typeof expected, string[]>>>
const observed = new Map<string, Set<string>>()

export function recordManagement(kind: keyof typeof expected, action: string) {
  if (!observed.has(kind)) observed.set(kind, new Set())
  observed.get(kind)?.add(action)
}

if (process.env.OLUME_DOCUMENT_CONTRACTS === '1') after(() => {
  for (const [file, providers] of Object.entries(groups)) {
    if (!process.argv[1]?.endsWith(file + '.test.ts')) continue
    for (const [source, actions] of Object.entries(providers)) {
      deepEqual([...(observed.get(source) ?? [])].sort(), [...actions].sort(), source + ' 的管理行为与核验清单不一致')
      console.log('管理能力校验通过 ' + file + ' ' + source + ' ' + actions.length)
    }
  }
})
