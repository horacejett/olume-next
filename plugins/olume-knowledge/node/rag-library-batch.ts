// 两端按原生批量 API 提交。仅单项 API 逐条执行，失败后不重放已经提交的内容。
import type { JsonObject } from 'dify-client'
import JSZip from 'jszip'
import { titledFilename } from './document-text.js'
import { row, rows } from './provider-read.js'
import { MAX_DOCUMENT_BYTES } from './transport.js'
import { difyFields, type Snapshot } from './rag-mutations.js'
import { action, completed, inOrder, jsonField, matches, object, parse, plan, required, selected, selector,
  stringField, verified, type Context } from './rag-library-tools.js'
import type { DocumentAction, LibraryField, LibraryOption, LibraryResult } from './types.js'

const documents: LibraryField = { key: 'documents', label: '选择文档', kind: 'documents', required: true }
const docActions = {
  batchEnable: 'enable', batchDisable: 'disable', batchArchive: 'archive', batchUnarchive: 'unarchive',
  batchDelete: 'delete', batchReparse: 'reparse', batchStop: 'stop', batchMetadata: 'metadata',
} satisfies Record<string, DocumentAction>
const chunkActions = { batchEnableChunks: 'enable', batchDisableChunks: 'disable', batchDeleteChunks: 'deleteChunk' } as const
const group = '批量文档'
const chunkGroup = '批量分块'

function scopedDocument(c: Context, node: string) {
  const { dataset, document } = c.services.splitDoc(node)
  if (dataset !== c.dataset) throw new Error('writeDenied')
  return document
}

export async function allChunks(c: Context, node: string) {
  scopedDocument(c, node)
  let cursor: string | undefined
  const entries = new Map<string, string>()
  do {
    const page = await c.services.listChunks(c.source, node, cursor)
    const before = entries.size
    for (const chunk of page.items) {
      if (chunk.excerpt || chunk.docId !== node || entries.has(chunk.id)) throw new Error('documentChanged')
      entries.set(c.services.part(chunk.id), chunk.text)
    }
    cursor = page.nextCursor
    if (cursor && before === entries.size) throw new Error('directoryChanged')
  } while (cursor)
  return entries
}

export async function batchActions(c: Context) {
  const list = [
    action('batchUpload', '批量上传原件', group, '逐个上传原始文件，遇到同名文件或失败时停止。',
      [{ key: 'files', label: '选择本机文件', kind: 'files', required: true }]),
    action('batchDownload', '打包下载原件', group, c.sdk ? '将上传的原文件打包为 ZIP。超过 100 篇时分卷打包。'
      : '将所选文档的原文件打包为 ZIP。', [documents], true),
    action('batchCreate', '批量新建文档', group, '按标题新建独立的 Markdown 文档并建立索引，不覆盖同名文件。',
      [jsonField('items', '文档列表', [], '每项填写 name（标题）和 text（全文）。')]),
    action('batchEnable', '批量启用文档', group, '所选文档将参与检索。', [documents]),
    action('batchDisable', '批量停用文档', group, '所选文档将停止参与检索。', [documents]),
    action('batchReparse', '批量重新解析', group, '将重新生成所选文档的索引，手工修改的分块可能丢失。', [documents]),
    action('batchDelete', '批量删除文档', group, '将永久删除所选文档及其分块和索引，已有引用可能失效。', [documents]),
    action('batchExport', '导出文档分块', group, '导出所选文档可读的分块文本和标识，不含二进制原件。', [documents], true),
  ]
  if (c.sdk) {
    list.push(action('batchArchive', '批量归档文档', group, '归档后文档将不参与检索。', [documents]),
      action('batchUnarchive', '批量取消归档', group, '将恢复所选归档文档。', [documents]))
    const names = rows(c.base.doc_metadata ?? []).map(field => String(field.name))
    if (names.length) list.push(action('batchMetadata', '批量更新文档属性', group, '仅修改所填的字段，保留其他属性。',
      [documents, jsonField('metadata', '属性和值', {}, '可用字段为 ' + names.join('、'))]))
  } else {
    list.push(action('batchStop', '批量停止解析', group, '将停止所选任务，已产生的分块可能被清理。', [documents]),
      action('batchMetadata', '批量修改文档属性', group, '仅更新或删除所列属性。删除后可能影响检索过滤。', [documents,
        jsonField('updates', '更新属性', [], '每项填写 key 和 value，可用 match 限定原值。'),
        jsonField('deletes', '删除属性', [], '每项填写 key，可用 value 限定要删除的值。')]))
  }
  const chunkMode = matches(c, ...Object.keys(chunkActions), 'batchAddChunks')
  const docs = chunkMode ? await c.services.listChildren(c.source, c.dataset) : []
  const select = selector('document', '选择文档', docs.map(({ id, title }) => ({ id, title })))
  const node = c.input.values.document
  let options: LibraryOption[] = []
  if (matches(c, ...Object.keys(chunkActions)) && typeof node === 'string' && node) {
    if (!docs.some(item => item.id === node)) throw new Error('documentChanged')
    options = [...await allChunks(c, node)].map(([id, text], index) => ({
      id, title: (index + 1) + ' · ' + text.replace(/\s+/gu, ' ').slice(0, 96),
    }))
  }
  const fields = [select, selector('chunks', '选择分块', options, true, false)]
  list.push(
    action('batchAddChunks', '批量新增分块', chunkGroup, '为选中文档添加分块，不替换上传原件。', [select,
      jsonField('items', '分块列表', [], c.sdk ? '每项填写 content，可附 answer、keywords 和 attachment_ids。'
        : '每项填写 content，可附 important_keywords、questions、tag_kwd、tag_feas、image_base64。')]),
    action('batchEnableChunks', '批量启用分块', chunkGroup, '所选分块将参与检索。', fields),
    action('batchDisableChunks', '批量停用分块', chunkGroup, '所选分块将停止参与检索。', fields),
    action('batchDeleteChunks', '批量删除分块', chunkGroup, '将永久删除所选分块，保留其他分块和原文件。', fields),
  )
  return list
}

export function additions(c: Context) {
  const uploading = matches(c, 'batchUpload', 'fileUpload')
  const objects = rows(parse(c, uploading ? 'files' : 'items'))
  required(objects.length)
  const entries = objects.map(item => {
    required(typeof item.name === 'string' && item.name.trim())
    const title = item.name.trim()
    const filename = uploading ? title : titledFilename(title, 'document.md')
    required(!/[\\/\x00-\x1f\x7f]/u.test(filename) && filename.length <= 255)
    if (uploading) {
      required(typeof item.base64 === 'string' && item.base64 && filename !== '.' && filename !== '..')
      const bytes = Buffer.from(item.base64, 'base64')
      required(bytes.toString('base64') === item.base64)
      return { title, filename, bytes }
    }
    required(typeof item.text === 'string' && item.text.trim())
    return { title, filename, bytes: new TextEncoder().encode(item.text), content: item.text }
  })
  if (new Set(entries.map(entry => entry.filename)).size !== entries.length) throw new Error('documentExists')
  return entries
}

async function createMany(c: Context) {
  const entries = additions(c)
  const names = new Set((await c.services.listChildren(c.source, c.dataset)).map(item => item.title))
  if (entries.some(item => names.has(item.filename))) throw new Error('documentExists')
  const details = entries.map(item => item.filename + ' · ' + item.bytes.length + ' 字节')
  return plan(c, '新建 ' + entries.length + ' 篇文档', details, details,
    () => inOrder(entries, item => item.title, item => c.services.createDocument(c.source, { ...item, targetId: c.dataset }),
      '已提交文档并开始建立索引。', true), entries.length)
}

async function exportDocuments(c: Context) {
  const targets = []
  for (const node of selected(c, 'documents')) {
    const id = scopedDocument(c, node)
    const doc = await c.services.readDocument(c.source, c.dataset, id)
    if (!doc || doc.id !== id || (doc.dataset_id ?? doc.kb_id ?? c.dataset) !== c.dataset ||
      typeof doc.name !== 'string') throw new Error('documentChanged')
    targets.push({ id, node, title: doc.name })
  }
  if (matches(c, 'batchExport')) {
    const data = []
    for (const { id, node, title } of targets) {
      const list = await allChunks(c, node)
      data.push({ id, title, chunks: [...list].map(([id, content]) => ({ id, content })) })
    }
    return { ...plan(c, '导出所选文档的分块', data, data.map(item => item.title + ' · ' + item.chunks.length + ' 个分块'),
      undefined, data.length), exportName: '知识库文档分块.json', exportText: JSON.stringify(data, null, 2) }
  }

  return exportOriginals(c, targets)
}

export async function exportOriginals(c: Context, targets: { id: string; title: string }[]) {
  const zip = new JSZip()
  const size = c.sdk ? 100 : 1
  let bytes = 0
  let archive: Buffer | undefined
  for (let offset = 0; offset < targets.length; offset += size) {
    const slice = targets.slice(offset, offset + size)
    const block = await c.services.originals(c.source, c.dataset || undefined, slice.map(item => item.id))
    bytes += block.length
    if (bytes > MAX_DOCUMENT_BYTES) throw new Error('uploadTooLarge')
    // Dify 自带 ZIP，单批直接交付。多批保留各自压缩包，避免解压远端不受信任的文件。
    if (c.sdk && targets.length <= size) archive = block
    else {
      const filename = c.sdk ? '原件分卷.zip' : slice[0].title.replace(/[\\/:*?"<>|\x00-\x1f]/gu, '_')
      zip.file((offset / size + 1) + '-' + filename, block)
    }
  }
  const exportBase64 = archive ? archive.toString('base64') : await zip.generateAsync({ type: 'base64' })
  return { ...plan(c, '导出所选原件', targets, targets.map(item => item.title), undefined, targets.length),
    exportName: c.dataset ? '知识库原件.zip' : '文件空间原件.zip', exportBase64 }
}

async function documentsFor(c: Context, action?: DocumentAction) {
  const ids = selected(c, 'documents')
  for (const node of ids) scopedDocument(c, node)
  const snapshots: Snapshot[] = []
  for (const node of ids) {
    const snapshot = await c.services.inspectForBatch(c.source, node)
    if (action && !snapshot.state.actions.includes(action)) throw new Error('writeDenied')
    snapshots.push(snapshot)
  }
  return snapshots
}

function metadataPlan(c: Context, targets: Snapshot[]) {
  const ids = targets.map(target => target.document)
  const titles = targets.map(target => target.state.title)
  const versions = targets.map(target => target.state.version)
  const sdk = c.sdk
  if (sdk) {
    const changes = object(c, 'metadata')
    required(Object.keys(changes).length)
    const operations = targets.map(item => ({ document_id: item.document, metadata_list: difyFields(item, changes), partial_update: true }))
    return plan(c, '更新属性 ' + Object.keys(changes).join('、'), versions, [...titles, JSON.stringify(changes)], async () => {
      const reply = await sdk.updateDocumentsMetadata(c.dataset, { operation_data: operations })
      verified(reply.data.result === 'success')
      return completed('已提交所选文档的属性变更。')
    }, ids.length)
  }
  const updates = rows(parse(c, 'updates', []))
  const deletes = rows(parse(c, 'deletes', []))
  required(updates.length + deletes.length)
  for (const item of [...updates, ...deletes]) required(typeof item.key === 'string' && item.key.trim())
  for (const item of updates) required(item.value != null)
  const data = { selector: { document_ids: ids }, updates, deletes }
  return plan(c, '修改所选文档的元数据', versions, [...titles, JSON.stringify({ updates, deletes })], async () => {
    const result = row(await c.request('/datasets/' + c.dataset + '/documents/metadatas', data, 'PATCH'))
    verified(result.matched_docs === ids.length && typeof result.updated === 'number' && result.updated <= ids.length)
    return completed('匹配 ' + ids.length + ' 篇文档，已修改 ' + result.updated + ' 篇。')
  }, ids.length)
}

async function runDocuments(c: Context, targets: Snapshot[], operation: DocumentAction): Promise<LibraryResult> {
  const ids = targets.map(target => target.document)
  const path = '/datasets/' + c.dataset
  if (c.sdk) {
    if (operation === 'delete' || operation === 'reparse') {
      return inOrder(targets, item => item.state.title, item => c.services.mutateDocument(c.source, {
        action: operation, nodeId: c.dataset + ':' + item.document, expectedVersion: item.state.version,
      }), operation === 'delete' ? '已删除所选文档。' : '已提交所选文档重新解析。', operation === 'reparse')
    }
    required(operation === 'archive' || operation === 'unarchive' || operation === 'enable' || operation === 'disable')
    const reply = await c.sdk.updateDocumentStatus(c.dataset, operation === 'unarchive' ? 'un_archive' : operation, ids)
    verified(reply.data.result === 'success')
    return completed('已提交文档状态变更。', true)
  }
  if (operation === 'delete') {
    const result = row(await c.request(path + '/documents', { ids }, 'DELETE'))
    verified(result.deleted === ids.length)
    return completed('已删除所选文档。')
  }
  if (operation === 'enable' || operation === 'disable') {
    const status = operation === 'enable' ? '1' : '0'
    const result = row(await c.request(path + '/documents/batch-update-status', { doc_ids: ids, status }))
    const failed = targets.filter(item => !result[item.document] || String(row(result[item.document]).status) !== status)
    if (failed.length === ids.length) throw new Error('writeUncertain')
    if (failed.length) return { status: 'partial', message: '部分文档未能切换检索状态。', details: failed.map(item => item.state.title) }
    return completed('已更新检索状态。')
  }
  if (operation === 'stop') {
    const result = await c.request(path + '/chunks', { document_ids: ids }, 'DELETE')
    verified(result == null || row(result).success_count === ids.length)
    return completed('已请求停止所选任务。', true)
  }
  required(operation === 'reparse')
  // 该入口按每篇已有的解析器和管线运行，delete 仅清空这批文档的旧解析结果。
  const reply = await c.request('/documents/ingest', { doc_ids: ids, run: '1', delete: true })
  verified(reply == null || row(reply).success_count === ids.length)
  return completed('已提交重新解析。', true)
}

function chunkBodies(c: Context, target: Snapshot): JsonObject[] {
  const entries = rows(parse(c, 'items'))
  required(entries.length)
  for (const item of entries) {
    required(typeof item.content === 'string' && item.content.trim())
    const lists = c.sdk ? ['keywords', 'attachment_ids'] : ['important_keywords', 'questions', 'tag_kwd']
    if (c.sdk && target.doc.doc_form === 'qa_model') required(typeof item.answer === 'string' && item.answer.trim())
    if (item.answer !== undefined) required(c.sdk && typeof item.answer === 'string')
    for (const key of lists) {
      const list = item[key]
      if (list !== undefined) required(Array.isArray(list) && list.every(value => typeof value === 'string'))
    }
    if (!c.sdk && item.image_base64 !== undefined) required(typeof item.image_base64 === 'string')
    required(Object.keys(item).every(key => key === 'content' || key === 'answer' || lists.includes(key)
      || (!c.sdk && ['tag_feas', 'image_base64'].includes(key))))
  }
  return entries as JsonObject[]
}

async function chunksPlan(c: Context) {
  const node = stringField(c, 'document')
  const document = scopedDocument(c, node)
  const path = '/datasets/' + c.dataset + '/documents/' + document + '/chunks'
  const sdk = c.sdk
  if (matches(c, 'batchAddChunks')) {
    const target = await c.services.inspectForBatch(c.source, node)
    if (!target.state.actions.includes('append')) throw new Error('writeDenied')
    const segments = chunkBodies(c, target)
    return plan(c, '向「' + target.state.title + '」新增分块', target.state.version,
      segments.map(entry => String(entry.content).slice(0, 96)), async () => {
        if (sdk) {
          const result = rows((await sdk.createSegments(c.dataset, document, { segments })).data.data)
          verified(result.length === segments.length && result.every(item => item.id && item.document_id === document))
          return completed('已新增分块。')
        }
        return inOrder(segments, item => String(item.content).slice(0, 48), async item => {
          const result = row(await c.request(path, item))
          const chunk = row(result.chunk)
          verified(chunk.id && chunk.document_id === document && chunk.dataset_id === c.dataset)
        }, '已提交新增分块。', true)
      }, segments.length)
  }
  const operation = chunkActions[c.input.action as keyof typeof chunkActions]
  required(operation)
  const ids = selected(c, 'chunks').map(c.services.part)
  const targets: Snapshot[] = []
  for (const id of ids) {
    const target = await c.services.inspectForBatch(c.source, node, id)
    if (!target.state.actions.includes(operation)) throw new Error('writeDenied')
    targets.push(target)
  }
  return plan(c, '将修改「' + targets[0].state.title + '」中的分块', targets.map(item => item.state.version),
    targets.map(item => item.segment + ' · ' + item.state.content?.slice(0, 80)), async () => {
      if (sdk) {
        return inOrder(targets, item => String(item.segment), async item => {
          const id = c.services.part(item.segment)
          if (operation === 'deleteChunk') {
            const reply = await sdk.deleteSegment(c.dataset, document, id)
            verified(reply.status === 204 || reply.data.result === 'success')
          } else {
            const reply = await sdk.updateSegment(c.dataset, document, id, { segment: { enabled: operation === 'enable' } })
            const changed = row(reply.data.data)
            verified(changed.id === id && changed.document_id === document)
          }
        }, '已完成所选分块的操作。')
      }
      if (operation === 'deleteChunk') {
        const data = row(await c.request(path, { chunk_ids: ids }, 'DELETE'))
        verified(data.deleted_count === ids.length)
      } else {
        await c.request(path, { chunk_ids: ids, available: operation === 'enable' }, 'PATCH')
      }
      return completed('已完成所选分块的操作。')
    }, ids.length)
}

export async function batchPlan(c: Context) {
  if (matches(c, 'batchCreate', 'batchUpload')) return createMany(c)
  if (matches(c, ...Object.keys(chunkActions), 'batchAddChunks')) return chunksPlan(c)
  if (matches(c, 'batchExport', 'batchDownload')) return exportDocuments(c)
  if (!Object.hasOwn(docActions, c.input.action)) throw new Error('unsupportedAction')
  const operation = docActions[c.input.action as keyof typeof docActions]
  const docs = await documentsFor(c, operation)
  if (operation === 'metadata') return metadataPlan(c, docs)
  const titles = docs.map(item => item.state.title)
  return plan(c, '所选文档为 ' + titles.join('、'), docs.map(item => item.state.version), titles,
    () => runDocuments(c, docs, operation), docs.length)
}
