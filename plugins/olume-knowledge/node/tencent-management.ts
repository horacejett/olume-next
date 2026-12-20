// WeKnora v0.9.1 的原生库管理协议，沿用 frontend/src/api/knowledge-base/index.ts、
// client/knowledgebase.go 与 internal/handler/knowledge.go，不将任意路径或任意方法交给页面。
import { shareActions, sharePlan } from './tencent-management-shares.js';
import { retrievalActions, retrievalPlan } from './tencent-management-retrieval.js';
import { initializationActions, initializationPlan } from './tencent-management-initialization.js';
import { syncActions, syncPlan } from './tencent-management-sync.js';
import { inspectionActions, inspectionPlan } from './tencent-management-inspection.js';
import JSZip from 'jszip';
import { MAX_DOCUMENT_BYTES } from './transport.js';
import { row, rows, type Row } from './provider-read.js';
import { checkReceipt, segments, validId, type WeKnoraApi } from './tencent-weknora.js';
import { action, batches, done, envelope, field, json, list, multi, paged, plan, progressLabel, readonlyPlan, select, selected, tags,
  task, text, uploadField, type Scope } from './tencent-management-shared.js';
import { chunkActions, chunkPlan } from './tencent-management-chunks.js';
import { faqActions, faqPlan } from './tencent-management-faq.js';
import { wikiActions, wikiPlan } from './tencent-management-wiki.js';
import type { LibraryAction, LibraryField, LibraryInput, LibraryOption, LibraryPlan, LibraryState } from './types.js';

const typeOptions = [{ id: 'document', title: '文档库' }, { id: 'faq', title: '问答库' }, { id: 'wiki', title: '维基库' }];
const configKeys = [
  'chunking_config', 'indexing_strategy', 'image_processing_config', 'faq_config', 'wiki_config', 'auto_tag_config',
  'profile_config', 'vlm_config', 'asr_config', 'extract_config', 'question_generation_config',
];
const patchKeys = ['parser_file_types', 'parser_engine', 'parser_xlsx_first_row_as_header', 'image_caption_enabled',
  'image_ocr_enabled', 'storage_backend_id'];
const baseAction = (id: string, label: string, effect: string, fields: LibraryField[] = [], readOnly = false) =>
  action('知识库', id, label, effect, fields, readOnly);
const docAction = (id: string, label: string, effect: string, fields: LibraryField[] = []) =>
  action('文档与目录', id, label, effect, [field('documents', '选择文档', 'documents'), ...fields]);
const tagAction = (id: string, label: string, effect: string, fields: LibraryField[] = [], readOnly = false) =>
  action('标签', id, label, effect, fields, readOnly);

function optionsOf(items: LibraryOption[]) {
  return items.map(({ id, title }) => ({ id, title }));
}

async function modelChoices(api: WeKnoraApi) {
  try {
    const models = rows((await envelope(api, 'models')).data);
    return models.flatMap(model => typeof model.id === 'string' && model.id
      ? [{ id: model.id, title: String(model.name || model.id), type: model.type }] : []);
  } catch {
    // 管理模型需要独立授权。无此权限仍可使用管理员提供的模型编号。
    return [];
  }
}

async function settings(api: WeKnoraApi, info: Row, create: boolean, load: boolean) {
  const models = load ? await modelChoices(api) : [];
  const fields: LibraryField[] = [
    field('name', '库名称', 'text', String(info.name ?? ''), true),
    field('description', '简介', 'textarea', String(info.description ?? ''), false),
  ];
  if (create) fields.push(select('type', '知识库类型', typeOptions, 'document'));
  for (const [key, label, kind] of [['embedding_model_id', '向量模型', 'embedding'], ['summary_model_id', '摘要模型', 'knowledgeQA']]) {
    const choices = optionsOf(models.filter(model => String(model.type).toLowerCase() === kind.toLowerCase()));
    const value = String(info[key] ?? '');
    if (value && !choices.some(model => model.id === value)) choices.push({ id: value, title: value });
    fields.push(choices.length ? { ...select(key, label, choices, value), required: false } :
      field(key, label + '编号', 'text', value, false, '如服务未配置默认模型，请填写 WeKnora 中的模型编号。'));
  }
  fields.push({ ...field('settings', '高级设置（可选 JSON）', 'json', '{}', false,
    '按 WeKnora 原生参数填写分块、索引、维基或解析设置。未填写的设置保持不变。'), refresh: true });
  return fields;
}

function settingsBody(input: LibraryInput, info: Row, create: boolean) {
  const config = row(json(text(input, 'settings', true) || '{}'));
  const allowed = new Set([...configKeys, ...(create ? ['vector_store_id'] : patchKeys)]);
  if (Object.keys(config).some(k => !allowed.has(k))) throw new Error('invalidRequest');
  const data: Row = { ...config };
  for (const name of ['name', 'description', 'embedding_model_id', 'summary_model_id']) {
    if (!(name in input.values) && name !== 'name') continue;
    const value = text(input, name, name !== 'name');
    if (value !== (info[name] ?? '') || name === 'name') data[name] = value;
  }
  if (create) {
    data.type = selected(typeOptions, text(input, 'type')).id;
    if (data.type === 'wiki') data.indexing_strategy = { wiki_enabled: true, ...row(config.indexing_strategy ?? {}) };
  }
  return data;
}

export async function sourceActions(api: WeKnoraApi, name: string, selection?: LibraryInput): Promise<LibraryState> {
  return { title: name, reason: '新建和管理知识库需 manage_kbs 权限。新库还需加入 MCP 端点的可见范围。',
    actions: [baseAction('createBase', '新建知识库', '在当前 WeKnora 空间新建知识库，不复制现有文档。',
      await settings(api, {}, true, selection?.action === 'createBase'))] };
}

export function createPlan(api: WeKnoraApi, bases: LibraryOption[], input: LibraryInput) {
  if (input.action !== 'createBase' || input.baseId) throw new Error('unsupportedAction');
  const data = settingsBody(input, {}, true);
  const label = selected(typeOptions, String(data.type)).title;
  return plan(input, bases, '新建' + label + '「' + data.name + '」', [], async () => {
    const result = await api.request('knowledge-bases', 'POST', data);
    checkReceipt(result.id && result.name === data.name);
    return done('知识库已创建。若目录暂未显示，请核对 MCP 端点的知识库范围。', ['知识库编号 ' + result.id]);
  });
}

function tagFields(data?: Row) {
  return [field('name', '标签名称', 'text', String(data?.name ?? '')),
    field('color', '标签颜色', 'text', String(data?.color ?? ''), false),
    field('sort', '排序序号', 'number', String(data?.sort_order ?? 0), false)];
}

async function folderTree(scope: Scope) {
  const tree = await scope.api.request(scope.base + '/knowledge/folders');
  const options: LibraryOption[] = [];
  const walk = (nodes: Row[]) => {
    for (const node of nodes) {
      if (typeof node.path !== 'string' || !node.path) throw new Error('invalidResponse');
      options.push({ id: node.path, title: node.path + ' · ' + node.total_count + ' 篇' });
      if (node.children) walk(rows(node.children));
    }
  };
  walk(rows(tree.folders ?? []));
  return { tree, options };
}

export async function baseActions(scope: Scope, selection?: LibraryInput): Promise<LibraryState> {
  const { api, kb, name, info, bases } = scope;
  const current = selection?.action;
  const others = bases.filter(target => target.id !== kb);
  const actions: LibraryAction[] = [
    baseAction('baseInfo', '查看知识库详情', '查看库类型、文档数量、索引和模型设置。', [], true),
    baseAction('pinBase', '置顶或取消置顶', '切换个人置顶状态。需要绑定用户身份的服务密钥。'),
    baseAction('updateBase', '修改知识库设置', '修改名称、简介或指定配置，变更索引设置可能需要重建索引。',
      await settings(api, info, false, current === 'updateBase')),
    baseAction('duplicateBase', '复制库设置', '建立空白副本，不复制文档、索引或分享。'),
    baseAction('copyBase', '复制知识库', '复制到已有库时将替换其原有内容，且目标库成员可能看到新资料。',
      [select('target', '复制到', [{ id: '@new', title: '创建新库' }, ...others], '@new')]),
    baseAction('taskProgress', '查询任务进度', '显示服务端复制或移动任务的最新进度。', [
      select('kind', '任务类型', [{ id: 'copy', title: '复制知识库' }, { id: 'move', title: '移动文档' }], 'copy'),
      field('task', '任务编号'),
    ], true),
  ];
  if (info.type === 'document') actions.push(baseAction('generateProfile', '生成知识库简介', '使用服务端模型重新生成简介，可能产生模型费用。'));
  const targetTags = ['tagUpdate', 'tagDelete', 'batchTags'].includes(current || '') ? await tags(scope) : [];
  const selectedTag = targetTags.find(tag => tag.id === selection?.values.tag);
  const tag = select('tag', '标签', optionsOf(targetTags), undefined, true);
  actions.push(tagAction('tagList', '查看全部标签', '列出标签与文档、分块引用数量。', [], true),
    tagAction('tagCreate', '新建标签', '在当前库建立标签。', tagFields()),
    tagAction('tagUpdate', '编辑标签', '更新标签名称、颜色和排序。', [tag, ...tagFields(selectedTag?.data)]),
    tagAction('tagDelete', '删除标签', '可仅删除空标签，或连同关联内容一起删除。删除内容可能无法撤销。', [
      tag, select('mode', '处理方式', [{ id: 'empty', title: '仅删除空标签' }, { id: 'force', title: '删除标签及关联内容' },
        { id: 'content', title: '仅删除关联内容，保留标签' }], 'empty'),
    ]));
  if (info.type === 'faq') actions.push(...await faqActions(scope, selection));
  else {
    const folders = current === 'renameFolder' ? (await folderTree(scope)).options : [];
    actions.push(action('文档与目录', 'batchUpload', '批量上传文件', '按文件名逐个上传并启动解析，服务端去重时停止。', [uploadField()]),
      { ...docAction('batchDownload', '下载原件压缩包', '每 200 份自动分卷。服务端会跳过没有原文件的条目。'), readOnly: true },
      docAction('batchStop', '批量停止解析', '逐个取消所选文档当前正在排队或运行的解析任务。'),
      docAction('batchDelete', '批量删除文档', '所选文档及其索引将被删除，可能无法撤销。'),
      docAction('batchReparse', '批量重新解析', '重新建立所选文档的分块和索引，可能覆盖手工修改。',
        [field('process', '解析设置（可选 JSON）', 'json', '{}', false)]),
      docAction('batchTags', '批量设置标签', '用新标签替换所有选中文档的原标签。不选择标签将移除原标签。',
        [multi('tags', '新标签', optionsOf(targetTags), false)]),
      docAction('batchFolder', '批量更改目录', '移动文档到指定目录，目录不存在时由服务创建。',
        [field('folder', '目标目录（留空为根目录）', 'text', '', false)]),
      action('文档与目录', 'renameFolder', '重命名或移动目录', '所有子目录和文档将一并移动，同名目录会合并。',
        [select('from', '当前目录', folders, undefined, true), field('to', '目标路径')]),
      baseAction('rebuildIndex', '重建全库索引', '重新解析文档并重建索引，可能覆盖手工修改并产生费用。'));
    actions.push(docAction('batchSummary', '批量重新生成摘要', '逐篇使用服务端模型生成摘要，可能覆盖手工摘要并产生模型费用。'),
      ...await chunkActions(scope, selection), ...await inspectionActions(scope, selection));
    if (others.length) actions.push(docAction('batchMove', '跨库移动文档', '所选文档会从原库移走，目标库的访问权限可能不同。',
      [select('target', '目标库', others), select('mode', '索引方式', [
        { id: 'reparse', title: '重新解析' }, { id: 'reuse_vectors', title: '复用向量' }], 'reparse')]));
  }
  actions.push(...await retrievalActions(scope, selection), ...await shareActions(scope, selection));
  actions.push(...initializationActions, ...await syncActions(scope, selection));
  if (scope.wiki) actions.push(...await wikiActions(scope, selection));
  actions.push(baseAction('clearBase', '清空知识库内容', '删除库内全部知识条目，保留知识库。需完全访问权限，可能无法撤销。'),
    baseAction('deleteBase', '删除整个知识库', '删除整个知识库及其中的资料，相关引用和分享会失效，可能无法撤销。'));
  const viewer = info.my_permission === 'viewer';
  return { title: name, actions: viewer ? actions.filter(entry => entry.readOnly || entry.id === 'pinBase') : actions,
    reason: viewer ? '当前为只读权限。' : '服务会按密钥的读取、内容写入和管理权限分别校验操作。' };
}

// 避免把服务返回的临时文件 URL、内部存储配置和身份信息传到界面或放入确认正文。
function snapshot(info: Row) {
  return [info.id, info.name, info.type, info.updated_at, info.description, info.is_pinned,
    info.knowledge_count, info.chunk_count, info.my_permission, info.embedding_model_id, info.summary_model_id,
    configKeys.map(key => info[key])];
}

async function inventory(scope: Scope) {
  const path = scope.info.type === 'faq' ? '/faq/entries' : '/knowledge';
  const values = await paged(scope.api, scope.base + path, scope.info.type === 'faq' ? 'nested' : 'docs');
  if (values.some(item => item.knowledge_base_id !== scope.kb)) throw new Error('writeDenied');
  return values.map(item => [item.id, item.title || item.standard_question, item.updated_at, item.folder_path, item.file_hash, item.tags, item.tag_id]);
}

async function operationTarget(scope: Scope, input: LibraryInput) {
  const target = selected(scope.bases, text(input, 'target'));
  if (target.id === scope.kb) throw new Error('invalidRequest');
  const info = await scope.api.request('knowledge-bases/' + validId(target.id));
  if (info.id !== target.id || info.my_permission === 'viewer') throw new Error('writeDenied');
  return { ...target, snapshot: snapshot(info), info };
}

async function documents(scope: Scope, ids: string[]) {
  const values: Row[] = [];
  for (let offset = 0; offset < ids.length; offset += 20) {
    const query = new URLSearchParams();
    const group = ids.slice(offset, offset + 20);
    for (const id of group) query.append('ids', validId(id));
    query.set('kb_id', scope.kb);
    const docs = rows((await envelope(scope.api, 'knowledge/batch?' + query)).data);
    for (const id of group) {
      const doc = docs.find(item => item.id === id);
      if (!doc || doc.knowledge_base_id !== scope.kb) throw new Error('writeDenied');
      values.push(doc);
    }
  }
  return values;
}

// WeKnora knowledge_download.go 每次最多 200 项。与 Dify 原件导出一样，仅包装原生 ZIP，不展开远程内容。
async function downloadOriginals(scope: Scope, ids: string[]) {
  const batchSize = 200;
  const archive = new JSZip();
  let bytes = 0;
  for (let start = 0; start < ids.length; start += batchSize) {
    const group = ids.slice(start, start + batchSize);
    const response = await scope.api.response(scope.base + '/knowledge/batch-download', 'POST', { ids: group });
    const zip = Buffer.from(await response.arrayBuffer());
    if (response.headers.get('content-type')?.split(';')[0] !== 'application/zip' ||
        zip.length < 22 || zip.readUInt32LE() !== 0x04034b50) throw new Error('invalidResponse');
    bytes += zip.length;
    if (bytes > MAX_DOCUMENT_BYTES) throw new Error('uploadTooLarge');
    if (ids.length <= batchSize) return zip;
    archive.file((start / batchSize + 1) + '-原件分卷.zip', zip);
  }
  const combined = await archive.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  if (combined.length > MAX_DOCUMENT_BYTES) throw new Error('uploadTooLarge');
  return combined;
}

async function documentPlan(scope: Scope, input: LibraryInput, decode: (id: string) => string[]) {
  const { api, kb } = scope;
  const ids = list(input, 'documents').map(id => {
    const [kind, doc, extra] = decode(id);
    if (kind !== 'doc' || !doc || extra) throw new Error('invalidRequest');
    return doc;
  });
  const docs = await documents(scope, ids);
  const details = docs.map(doc => String(doc.title || doc.file_name || doc.id) + ' · ' + doc.id);
  const state = [kb, docs.map(doc => [doc.id, doc.title, doc.updated_at, doc.parse_status, doc.folder_path, doc.file_hash, doc.tags, doc.description, doc.summary_status])];
  const count = ids.length;
  if (input.action === 'batchDownload') {
    const zip = await downloadOriginals(scope, ids);
    return { ...readonlyPlan('已打包可下载的原件，服务端会略过无原件条目', details, state),
      exportBase64: zip.toString('base64'), exportName: '知识库原件.zip' };
  }
  if (input.action === 'batchSummary') {
    return plan(input, state, '重新生成 ' + count + ' 篇文档的摘要', details,
      () => batches(ids, 1, async ([id]) => {
        const data = await api.request('knowledge/' + id + '/regenerate-summary', 'POST', {});
        checkReceipt(data.id === id && data.knowledge_base_id === kb);
        if (data.summary_status === 'failed') throw new Error('indexingFailed');
        return data.summary_status === 'completed' ? done('摘要已更新') :
          { status: 'processing', message: '已提交摘要任务' };
      }), count);
  }
  if (input.action === 'batchStop') {
    const active = docs.filter(doc => ['pending', 'processing', 'finalizing'].includes(String(doc.parse_status)));
    if (!active.length) throw new Error('documentChanged');
    return plan(input, state, '停止 ' + active.length + ' 篇文档的解析，跳过其余 ' + (count - active.length) + ' 篇',
      active.map(doc => String(doc.title || doc.id)), () => batches(active, 1, async ([doc]) => {
        const id = String(doc.id);
        const data = await api.request('knowledge/' + id + '/cancel-parse', 'POST');
        checkReceipt(data.id === id && data.knowledge_base_id === kb);
        return done('已取消文档解析');
      }), active.length);
  }
  if (input.action === 'batchMove') {
    const target = await operationTarget(scope, input);
    if (docs.some(doc => doc.parse_status !== 'completed')) throw new Error('documentChanged');
    const mode = text(input, 'mode');
    if (!['reuse_vectors', 'reparse'].includes(mode)) throw new Error('invalidRequest');
    return plan(input, [state, target.snapshot], '移动 ' + count + ' 篇文档到「' + target.title + '」', details, async () => {
      const data = await api.request('knowledge/move', 'POST', {
        source_kb_id: kb, target_kb_id: target.id, knowledge_ids: ids, mode,
      });
      checkReceipt(data.source_kb_id === kb && data.target_kb_id === target.id && data.knowledge_count === count);
      return task('已提交跨库移动任务', data);
    }, count);
  }
  if (input.action === 'batchTags') {
    const available = await tags(scope);
    const chosen = list(input, 'tags', true).map(tag => selected(available, tag));
    const message = chosen.length ? '替换为「' + chosen.map(tag => tag.title).join('、') + '」' : '清除原标签';
    return plan(input, [state, chosen], count + ' 篇文档将' + message, details, () => batches(ids, 20, async group => {
      const body = { kb_id: kb, knowledge_ids: group, tag_ids: chosen.map(tag => tag.id) };
      await envelope(api, 'knowledge/tags', 'PUT', body);
      return done('文档标签已更新');
    }), count);
  }
  if (input.action === 'batchFolder') {
    const folder = text(input, 'folder', true);
    if (folder) segments(folder);
    return plan(input, state, '移动 ' + count + ' 篇文档至' + (folder || '根目录'), details, () => batches(ids, 200, async group => {
      const data = await api.request('knowledge/folder', 'POST', { kb_id: kb, knowledge_ids: group, folder_path: folder });
      checkReceipt(data.folder_path === folder && Number.isSafeInteger(data.moved_count));
      return done('已移动 ' + data.moved_count + ' 篇文档');
    }), count);
  }
  const deleting = input.action === 'batchDelete';
  if (!deleting && input.action !== 'batchReparse') throw new Error('unsupportedAction');
  const process = deleting ? {} : row(json(text(input, 'process', true) || '{}'));
  return plan(input, state, (deleting ? '删除' : '重新解析') + ' ' + count + ' 篇文档', details, () =>
    batches(ids, 200, async group => {
      const data = await api.request('knowledge/' + (deleting ? 'batch-delete' : 'batch-reparse'), 'POST', {
        kb_id: kb, ids: group, process_config: Object.keys(process).length ? process : undefined,
      });
      checkReceipt(data[deleting ? 'deleted_count' : 'reparse_count'] === group.length);
      return task(deleting ? '已提交删除任务' : '已提交重新解析任务', data);
    }), count);
}

async function tagPlan(scope: Scope, input: LibraryInput) {
  const all = await tags(scope);
  if (input.action === 'tagList') return readonlyPlan('共 ' + all.length + ' 个标签', all.map(tag =>
    tag.title + ' · ' + tag.data.knowledge_count + ' 篇文档 · ' + tag.data.chunk_count + ' 个分块'));
  const creating = input.action === 'tagCreate';
  const current = creating ? undefined : selected(all, text(input, 'tag'));
  const path = scope.base + '/tags' + (current ? '/' + validId(current.id) : '');
  if (current && input.action === 'tagDelete') {
    const mode = text(input, 'mode');
    const options = [
      { id: 'empty', query: '', label: '仅删除空标签' },
      { id: 'force', query: '?force=true', label: '删除标签及关联内容' },
      { id: 'content', query: '?content_only=true', label: '删除关联内容，保留标签' },
    ];
    const choice = selected(options, mode);
    const affected = mode === 'empty' ? [] : await inventory(scope);
    return plan(input, [current, affected], choice.label + '「' + current.title + '」',
      ['引用 ' + current.data.knowledge_count + ' 篇文档，' + current.data.chunk_count + ' 个分块'], async () => {
        await envelope(scope.api, path + choice.query, 'DELETE');
        return done('标签已处理');
      });
  }
  if (!creating && input.action !== 'tagUpdate') throw new Error('unsupportedAction');
  const name = text(input, 'name');
  if (all.some(tag => tag.title === name && tag.id !== current?.id)) throw new Error('documentExists');
  const sort = Number(text(input, 'sort', true));
  if (!Number.isSafeInteger(sort)) throw new Error('invalidRequest');
  const data = { name, color: text(input, 'color', true), sort_order: sort };
  return plan(input, all, (current ? '修改标签「' + current.title + '」为' : '新建标签') + '「' + name + '」',
    ['颜色 ' + (data.color || '默认') + ' · 排序 ' + sort], async () => {
      const result = await scope.api.request(path, creating ? 'POST' : 'PUT', data);
      checkReceipt(result.knowledge_base_id === scope.kb && result.name === name && result.id && (!current || result.id === current.id));
      return done(creating ? '标签已创建' : '标签已更新');
    });
}

async function wholeLibrary(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { kb, api, name, base, info } = scope;
  const docs = await inventory(scope);
  const state: unknown[] = [snapshot(info), docs];
  const details = [docs.length + (info.type === 'faq' ? ' 条问答' : ' 篇文档')];
  if (input.action === 'deleteBase') {
    if (scope.wiki) {
      const pages = await paged(api, 'knowledgebase/' + kb + '/wiki/pages', 'wiki');
      if (pages.some(page => page.knowledge_base_id !== kb)) throw new Error('writeDenied');
      state.push(pages);
      details.push(pages.length + ' 个维基页面');
    }
    return plan(input, state, '永久删除「' + name + '」和库中全部资料', details, async () => {
      await envelope(api, base, 'DELETE');
      return done('知识库已删除');
    });
  }
  if (input.action === 'clearBase') {
    return plan(input, state, '清空「' + name + '」的全部知识条目，保留库本身', details, async () => {
      const result = await api.request(base + '/knowledge', 'DELETE');
      checkReceipt(Number.isSafeInteger(result.deleted_count));
      return result.deleted_count === 0 ? done('知识库已为空') :
        { status: 'processing', message: '已提交清空任务，涉及 ' + result.deleted_count + ' 个知识条目。请刷新查看。' };
    });
  }
  if (input.action === 'rebuildIndex') {
    return plan(input, state, '重建「' + name + '」的索引', details, async () => {
      const result = await api.request(base + '/rebuild-index', 'POST');
      checkReceipt(Number.isSafeInteger(result.document_count));
      if (result.document_count === 0) return done('没有需要重建的文档');
      checkReceipt(Array.isArray(result.task_ids) && result.task_ids.length > 0);
      return { status: 'processing', message: '已提交 ' + result.document_count + ' 篇文档的重建任务',
        details: result.task_ids.map(id => '任务编号 ' + id) };
    });
  }
  if (input.action !== 'copyBase') throw new Error('unsupportedAction');
  const destination = text(input, 'target');
  const target = destination === '@new' ? undefined : await operationTarget(scope, input);
  if (target) {
    const next = { ...scope, kb: target.id, info: target.info, base: 'knowledge-bases/' + target.id };
    const contents = await inventory(next);
    state.push(target.snapshot, contents);
    details.push('将替换目标「' + target.title + '」原有的 ' + contents.length + ' 条内容');
  }
  return plan(input, state, target ? '覆盖「' + target.title + '」原有内容，复制「' + name + '」到该库' :
    '把「' + name + '」复制到新库', details, async () => {
      const data = await api.request('knowledge-bases/copy', 'POST', { source_id: kb, target_id: target?.id });
      checkReceipt(data.source_id === kb && data.target_id && data.target_id !== kb && (!target || data.target_id === target.id));
      return task('已提交复制任务，目标库编号 ' + data.target_id, data);
    });
}

export async function basePlan(scope: Scope, input: LibraryInput, decode: (id: string) => string[]): Promise<LibraryPlan> {
  const { api, kb, base, info, name } = scope;
  if (/^kb(?:Share|Org)/u.test(input.action)) return sharePlan(scope, input);
  if (input.action.startsWith('kb')) return retrievalPlan(scope, input);
  if (input.action.startsWith('initialization')) return initializationPlan(scope, input);
  if (input.action.startsWith('sync')) return syncPlan(scope, input);
  if (input.action.startsWith('parse') || input.action.startsWith('image')) return inspectionPlan(scope, input);
  if (input.action.startsWith('chunk') || input.action.startsWith('question')) return chunkPlan(scope, input);
  if (input.action.startsWith('batch')) return documentPlan(scope, input, decode);
  if (input.action.startsWith('tag')) return tagPlan(scope, input);
  if (input.action.startsWith('faq') && info.type === 'faq') return faqPlan(scope, input);
  if (input.action.startsWith('wiki') && scope.wiki) return wikiPlan(scope, input);
  const state = snapshot(info);
  switch (input.action) {
    case 'baseInfo':
      return readonlyPlan('「' + name + '」' + (typeOptions.find(option => option.id === info.type)?.title ?? '知识库'), [
        String(info.description || '暂无简介'),
        (info.knowledge_count ?? 0) + ' 篇文档 · ' + (info.chunk_count ?? 0) + ' 个分块',
        '向量模型 ' + (info.embedding_model_id || '未指定') + ' · 摘要模型 ' + (info.summary_model_id || '未指定'),
        '索引方式 ' + (Object.entries(row(info.indexing_strategy ?? {})).flatMap(([key, enabled]) => {
          const label = new Map([['vector_enabled', '向量'], ['keyword_enabled', '关键词'], ['wiki_enabled', '维基'], ['graph_enabled', '图谱']]).get(key);
          return enabled && label ? [label] : [];
        }).join('、') || '未指定'),
      ]);
    case 'pinBase': {
      // 上游仅在 ListKnowledgeBases 中附加当前用户的置顶状态，详情里的默认值不可信。
      const current = rows((await envelope(api, 'knowledge-bases')).data).find(item => item.id === kb);
      if (!current || typeof current.is_pinned !== 'boolean') throw new Error('writeDenied');
      const message = current.is_pinned ? '取消置顶' : '置顶';
      return plan(input, [state, current.is_pinned], message + '「' + name + '」', [], async () => {
        const result = await api.request(base + '/pin', 'PUT');
        checkReceipt(result.id === kb && result.is_pinned === !current.is_pinned);
        return done('知识库已' + message);
      });
    }
    case 'updateBase': {
      const data = settingsBody(input, info, false);
      return plan(input, state, '修改「' + name + '」的设置，名称为「' + data.name + '」',
        [JSON.stringify(data, null, 2)], async () => {
          const result = await api.request(base, 'PATCH', data);
          checkReceipt(result.id === kb && result.name === data.name);
          return done('知识库设置已更新');
        });
    }
    case 'generateProfile':
      return plan(input, state, '为「' + name + '」重新生成简介', [], async () => {
        const result = await envelope(api, base + '/profile/generate', 'POST');
        checkReceipt(result.data);
        return done('已生成知识库简介');
      });
    case 'duplicateBase':
      return plan(input, state, '复制「' + name + '」的设置到新库', [], async () => {
        const data = await api.request(base + '/duplicate', 'POST');
        checkReceipt(data.source_id === kb && data.target_id && data.target_id !== kb);
        return done('已建立空白副本', ['新库编号 ' + data.target_id]);
      });
    case 'taskProgress': {
      const id = text(input, 'task');
      if (!/^[\w:-]+$/u.test(id)) throw new Error('invalidRequest');
      const move = text(input, 'kind') === 'move';
      const result = await api.request((move ? 'knowledge/move' : 'knowledge-bases/copy') + '/progress/' + encodeURIComponent(id));
      if (result.task_id !== id || (move ? result.source_kb_id : result.source_id) !== kb) throw new Error('writeDenied');
      return readonlyPlan((move ? '移动' : '复制') + '任务进度 ' + result.progress + '%',
        ['状态 ' + progressLabel(result.status), '已处理 ' + result.processed + ' / ' + result.total]);
    }
    case 'renameFolder': {
      const { tree, options } = await folderTree(scope);
      const from = selected(options, text(input, 'from')).id;
      const to = text(input, 'to');
      segments(to);
      if (to === from || to.startsWith(from + '/')) throw new Error('invalidRequest');
      const affected = (await inventory(scope)).filter(item => item[3] === from || String(item[3]).startsWith(from + '/'));
      return plan(input, [tree, affected], '移动目录「' + from + '」到「' + to + '」', affected.map(d => String(d[1])), async () => {
        const result = await api.request(base + '/knowledge/folders', 'PUT', { from, to });
        checkReceipt(result.folder_path === to && Number.isSafeInteger(result.moved_count));
        return done('已移动 ' + result.moved_count + ' 篇文档');
      });
    }
    case 'clearBase': case 'deleteBase': case 'copyBase': case 'rebuildIndex': return wholeLibrary(scope, input);
    default: throw new Error('unsupportedAction');
  }
}
