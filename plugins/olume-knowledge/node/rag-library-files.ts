// RAGFlow /api/v1/files 与 /datasets 使用相同凭据。只列出服务返回给当前账号的文件和目录。
import { extname } from 'node:path'
import { row, rows, type Row } from './provider-read.js'
import { additions, exportOriginals } from './rag-library-batch.js'
import { action, baseVersion, completed, datasetInfo, matches, plan, required, selected, selector,
  stringField, textField, verified, writable, type Context } from './rag-library-tools.js'

interface Entry {
  id: string
  parent: string
  name: string
  title: string
  type: string
  source: unknown
  size: unknown
  updated: unknown
  links: Row[]
}
const group = '文件空间'
const ids = ['fileList', 'createFolder', 'createVirtual', 'fileUpload', 'fileDownload', 'moveFiles',
  'fileParents', 'renameFile', 'linkFiles', 'unlinkFiles', 'deleteFiles']

// 根目录用首个响应的 parent_folder 标识。后续请求都带 parent_id，避免重复初始化根目录。
// 仅在打开文件操作时读取。目录树也用于复核删除、移动或转换文件夹涉及的每个子项。
async function directory(c: Context) {
  const entries = new Map<string, Entry>()
  const folders = ['']
  for (const folder of folders) {
    let parent = folder
    let count = 0
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({ page: String(page), page_size: '30' })
      if (parent) query.set('parent_id', parent)
      const result = row(await c.request('/files?' + query))
      if (!parent) {
        const root = row(result.parent_folder)
        parent = c.services.part(root.id)
        entries.set(parent, { id: parent, name: '/', title: '/', type: 'folder', parent: '',
          source: root.source_type, size: 0, updated: root.update_time, links: [] })
      }
      const prefix = entries.get(parent)?.title
      required(prefix)
      const files = rows(result.files)
      for (const file of files) {
        const id = c.services.part(file.id)
        if (entries.has(id) || file.parent_id !== parent) throw new Error('directoryChanged')
        required(typeof file.name === 'string' && file.name && typeof file.type === 'string')
        const isFolder = file.type === 'folder'
        const links = rows(file.kbs_info ?? []).sort((a, b) => String(a.document_id).localeCompare(String(b.document_id)))
        entries.set(id, { id, parent, name: file.name, type: file.type, title: prefix + file.name + (isFolder ? '/' : ''),
          size: file.size, updated: file.update_time, source: file.source_type, links })
        if (isFolder) folders.push(id)
      }
      count += files.length
      if (typeof result.total === 'number' ? count >= result.total : files.length < 30) break
      if (!files.length) throw new Error('directoryChanged')
    }
  }
  return entries
}

function downloadable(item: Entry) {
  return item.type !== 'folder' && item.type !== 'virtual'
}

export async function fileActions(c: Context) {
  const entries = matches(c, ...ids) ? [...(await directory(c)).values()] : []
  const options = (items: Entry[]) => items.map(({ id, title }) => ({ id, title }))
  const targets = entries.filter(item => item.parent)
  const folders = options(entries.filter(item => item.type === 'folder'))
  const destination = selector('folder', '目标目录', folders)
  const selection = selector('entries', '选择文件或目录', options(targets), true)
  const bases = matches(c, 'linkFiles') ? await c.services.listChildren(c.source) : []
  return [
    action('fileParents', '查看上级目录', group, '核对文件或目录的直属上级和完整路径。',
      [selector('entry', '选择文件或目录', options(targets))], true),
    action('fileList', '查看文件目录', group, '查看目录内容、文件大小及已关联的知识库。',
      [selector('folder', '选择目录', folders)], true),
    action('createFolder', '新建文件夹', group, '在文件空间新建目录。', [destination, textField('name', '文件夹名称')]),
    action('createVirtual', '新建虚拟文件', group, '创建没有二进制原件的虚拟文件。', [destination, textField('name', '文件名称')]),
    action('fileUpload', '批量上传文件', group, '上传到文件空间。需要在知识库检索时，可再关联到库。',
      [destination, { key: 'files', kind: 'files', label: '选择本机文件', required: true }]),
    action('fileDownload', '下载文件原件', group, '将所选原件打包为 ZIP。',
      [selector('entries', '选择文件', options(targets.filter(downloadable)), true)], true),
    action('moveFiles', '移动文件或目录', group, '移动所选项目及其全部子项，保留原名。', [selection, destination]),
    action('renameFile', '重命名文件或目录', group, '保留文件扩展名。可同时移动到其他目录。',
      [selector('entry', '选择文件或目录', options(targets)), textField('name', '新名称'), { ...destination, required: false }]),
    action('linkFiles', '关联到知识库', group, '追加会保留已有文档。替换会删除未选知识库中的关联文档、分块和索引。',
      [selection, selector('datasets', '选择知识库', bases.map(({ id, title }) => ({ id, title })), true),
        { ...selector('mode', '关联方式', [{ id: 'add', title: '追加关联' }, { id: 'replace', title: '替换全部关联' }], false, false), value: 'add' }]),
    action('unlinkFiles', '解除全部关联', group, '将删除所选项目在各知识库中的关联文档、分块和索引，保留文件空间中的原件。', [selection]),
    action('deleteFiles', '删除文件或目录', group, '永久删除所选项目、全部子项和关联的知识库文档，无法撤销。',
      [selector('entries', '选择文件或目录', options(targets.filter(item => item.source !== 'knowledgebase')), true)]),
  ]
}

function name(c: Context) {
  const value = stringField(c, 'name').trim()
  required(!/[\\/\x00-\x1f\x7f]/u.test(value) && value !== '.' && value !== '..' && [...value].length <= 255)
  return value
}

function unique(entries: Map<string, Entry>, parent: string, names: string[], except?: string) {
  const requested = new Set(names)
  if (requested.size !== names.length) throw new Error('documentExists')
  for (const item of entries.values()) {
    if (item.parent === parent && item.id !== except && requested.has(item.name)) throw new Error('documentExists')
  }
}

function describe(entry: Entry) {
  const links = entry.links.map(link => '「' + (link.kb_name ?? link.kb_id) + '」').join('、')
  return entry.title + ' · ' + (entry.size ?? 0) + ' 字节' + (links ? ' · 关联' + links : '')
}

function addToFolder(c: Context, entries: Map<string, Entry>, folder: Entry) {
  const parent_id = folder.id
  if (matches(c, 'fileList')) {
    const children = [...entries.values()].filter(item => item.parent === parent_id)
    return plan(c, folder.title, children, children.map(describe), undefined, children.length)
  }
  if (matches(c, 'fileUpload')) {
    const files = additions(c)
    unique(entries, parent_id, files.map(file => file.filename))
    return plan(c, '上传至「' + folder.title + '」', folder, files.map(file => file.filename + ' · ' + file.bytes.length + ' 字节'), async () => {
      const body = new FormData()
      body.set('parent_id', parent_id)
      for (const file of files) body.append('file', new Blob([file.bytes]), file.filename)
      const result = rows(await c.request('/files', body))
      verified(result.length === files.length && new Set(result.map(item => item.id)).size === files.length)
      verified(result.every(item => typeof item.id === 'string' && item.id && item.parent_id === parent_id))
      return completed('已经上传 ' + result.length + ' 个文件。')
    }, files.length)
  }
  const title = name(c)
  unique(entries, parent_id, [title])
  const type = matches(c, 'createFolder') ? 'folder' : 'virtual'
  return plan(c, '新建「' + folder.title + title + '」', folder, [], async () => {
    const item = row(await c.request('/files', { parent_id, name: title, type }))
    verified(typeof item.id === 'string' && item.id && item.type === type && item.parent_id === parent_id && typeof item.name === 'string')
    return completed('已新建「' + item.name + '」。')
  })
}

function move(c: Context, entries: Map<string, Entry>, targets: Entry[], affected: Entry[], folder?: Entry) {
  const item = targets[0]
  const next = matches(c, 'renameFile') ? name(c) : undefined
  if (next && item.type !== 'folder' && extname(next).toLowerCase() !== extname(item.name).toLowerCase()) {
    throw new Error('formatUnsupported')
  }
  if (folder) required(!affected.some(file => file.id === folder.id))
  else required(next)
  required(next ? next !== item.name || (folder && folder.id !== item.parent) : targets.every(file => file.parent !== folder?.id))
  unique(entries, folder?.id ?? item.parent, next ? [next] : targets.map(file => file.name), next ? item.id : undefined)
  const summary = next ? '将「' + item.title + '」改为「' + (folder?.title ?? entries.get(item.parent)?.title) + next + '」'
    : '移至「' + folder?.title + '」'
  return plan(c, summary, [affected, folder], affected.map(describe), async () => {
    await c.request('/files/move', { src_file_ids: targets.map(file => file.id), dest_file_id: folder?.id, new_name: next })
    return completed(next ? '已重命名。' : '已移动。')
  }, affected.length)
}

async function linkOrDelete(c: Context, targets: Entry[], affected: Entry[]) {
  const removing = matches(c, 'deleteFiles')
  if (removing && affected.some(item => item.source === 'knowledgebase')) throw new Error('writeDenied')
  const linking = matches(c, 'linkFiles')
  const mode = linking ? stringField(c, 'mode') : 'replace'
  required(mode === 'replace' || mode === 'add')
  const kb_ids = linking ? selected(c, 'datasets') : []
  const leaves = affected.filter(item => item.type !== 'folder')
  const deleted = mode === 'add' ? [] : leaves.flatMap(file => file.links).filter(link => !kb_ids.includes(String(link.kb_id)))
  if (!removing) required(linking ? leaves.length : deleted.length)
  const versions = []
  const titles = []
  for (const id of kb_ids) {
    const base = await datasetInfo(c, id)
    if (!writable(base)) throw new Error('writeDenied')
    versions.push(baseVersion(base))
    titles.push('「' + base.name + '」')
  }
  const details = affected.map(describe)
  for (const link of deleted) {
    const node = c.services.part(link.kb_id) + ':' + c.services.part(link.document_id)
    const { state } = await c.services.inspectForBatch(c.source, node)
    if (!state.actions.includes('delete')) throw new Error('writeDenied')
    versions.push([node, state.version])
    details.push('将删除「' + (link.kb_name ?? link.kb_id) + '」中的「' + state.title + '」')
  }
  const target = removing ? '永久删除所选文件及目录' : (mode === 'add' ? '追加关联至' : '替换关联为') + (titles.join('、') || '无')
  const summary = (deleted.length ? '同时删除 ' + deleted.length + ' 篇关联文档。' : '') + target
  return plan(c, summary, [affected, versions], details, async () => {
    if (removing) {
      await c.request('/files', { ids: targets.map(file => file.id) }, 'DELETE')
      return completed('已删除所选项目。')
    }
    // 只传核对过的叶子 ID，防止确认后新增的子文件被后台任务一并转换。
    await c.request('/files/link-to-datasets?mode=' + mode, { file_ids: leaves.map(file => file.id), kb_ids })
    return completed('关联变更已提交，请稍后刷新核对后台结果。', true)
  }, affected.length)
}

export async function filePlan(c: Context) {
  if (!matches(c, ...ids)) throw new Error('unsupportedAction')
  const entries = await directory(c)
  const folderId = stringField(c, 'folder', true)
  const folder = entries.get(folderId)
  if (folderId && folder?.type !== 'folder') throw new Error('documentChanged')
  if (matches(c, 'fileList', 'createFolder', 'createVirtual', 'fileUpload')) {
    required(folder)
    return addToFolder(c, entries, folder)
  }
  const selectedIds = matches(c, 'renameFile', 'fileParents') ? [stringField(c, 'entry')] : selected(c, 'entries')
  const targets = selectedIds.map(id => {
    const target = entries.get(id)
    if (!target?.parent) throw new Error('documentChanged')
    return target
  })
  if (matches(c, 'fileParents')) {
    const item = targets[0]
    const path = '/files/' + item.id
    const parent = row(row(await c.request(path + '/parent')).parent_folder)
    const ancestors = rows(row(await c.request(path + '/ancestors')).parent_folders)
    if (parent.id !== item.parent || ancestors.some(folder => !entries.has(c.services.part(folder.id)))) throw new Error('directoryChanged')
    return plan(c, item.title, [parent.id, ancestors.map(item => item.id)],
      ['上级目录 · ' + entries.get(item.parent)?.title, ...ancestors.map(folder => String(entries.get(String(folder.id))?.title))])
  }
  if (matches(c, 'fileDownload')) {
    required(targets.every(downloadable))
    return exportOriginals(c, targets.map(item => ({ id: item.id, title: item.name })))
  }
  // 列表按父目录在前的顺序收集。禁止重复提交同一目录和它的后代。
  const affected = new Map(targets.map(item => [item.id, item]))
  for (const item of entries.values()) {
    if (!affected.has(item.parent)) continue
    required(!affected.has(item.id))
    affected.set(item.id, item)
  }
  const scope = [...affected.values()]
  if (matches(c, 'moveFiles', 'renameFile')) return move(c, entries, targets, scope, folder)
  return linkOrDelete(c, targets, scope)
}
