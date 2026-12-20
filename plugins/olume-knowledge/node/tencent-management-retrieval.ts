// WeKnora 0.9.1 原生知识检索、图谱和文件接口。所有额外选库都限定在当前 MCP 端点可见范围内。
import { canExtractText, extractDocumentText } from './document-text.js';
import { row, rows, type Row } from './provider-read.js';
import { action, envelope, field, json, list, multi, readonlyPlan, select, selected, text, uploadFiles, type Scope } from './tencent-management-shared.js';
import { documents } from './tencent-management-chunks.js';
import { imageDetails, images } from './tencent-management-inspection.js';
import { validId, type WeKnoraApi } from './tencent-weknora.js';
import type { LibraryField, LibraryInput, LibraryPlan } from './types.js';

const read = (id: string, name: string, effect: string, fields: LibraryField[] = []) => action('检索与原件', id, name, effect, fields, true);
const query = field('query', '关键词');
const limit = field('limit', '结果数量', 'number', '10');
const optional = (key: string, title: string) => field(key, title, 'text', '', false);
const number = (value: string, min = 0) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min) throw new Error('invalidRequest');
  return n;
};

export async function retrievalActions(scope: Scope, input?: LibraryInput) {
  const current = input?.action;
  const others = scope.bases.filter(kb => kb.id !== scope.kb);
  const additional = multi('bases', '同时检索其他知识库（可选）', others, false);
  const options = field('options', '高级参数（可选 JSON）', 'json', '{}', false,
    '可设置 vector_threshold、keyword_threshold、disable_keywords_match、disable_vector_match、rerank 等原生字段。');
  const actions = [
    read('kbGraph', '查询知识图谱', '按实体名称检索关系和来源分块，区分大小写。数量填 0 使用上游默认值。', [
      query, field('nodes', '实体上限（最多 100）', 'number', '50'), field('relations', '关系上限（最多 200）', 'number', '100'),
      field('chunks', '来源分块上限（最多 50）', 'number', '20')]),
    read('kbHybrid', '混合检索', '使用服务端向量与关键词检索，可指定排序模型，可能产生模型费用。', [
      optional('query', '检索内容（使用预计算向量时可留空）'), limit, additional, options]),
    read('kbSearch', '图文检索', '输入文字或选择一张图片，将通过当前服务执行检索，可能产生模型费用。', [
      optional('query', '检索内容'), field('files', '查询图片（可选，最大 8 MiB）', 'files', undefined, false), limit, additional, options]),
    read('kbFiles', '搜索文件与查看最近文件', '在当前知识库按名称和格式查找资料。关键词留空时查看最近文件。', [
      optional('query', '文件名关键词'), optional('types', '文件类型，例如 pdf,docx')]),
    read('kbMoveTargets', '查询可移动目标', '列出服务端返回的类型、向量模型均兼容且本连接可以访问的目标库。'),
  ];
  if (scope.wiki) actions.push(
    read('kbWikiIndex', '查看完整维基索引', '逐类获取后续页，支持超过 200 页的目录。'),
    read('kbWikiSearch', '搜索本库维基', '从当前知识库搜索维基页面。', [query, limit]),
    read('kbWikiAcross', '跨库搜索维基', '搜索当前库及所选知识库的维基页面。', [query, limit, additional]));
  if (scope.info.type !== 'faq') {
    const docs = current === 'kbDownload' || current === 'kbPreview' ? await documents(scope) : [];
    const doc = select('document', '选择文档', docs, undefined, true);
    const gallery = current === 'kbGalleryFile' ? await images(scope) : [];
    actions.push(
      read('kbDownload', '下载单份原件', '通过原件下载接口获取选中文档，需有下载权限。', [doc]),
      read('kbPreview', '预览原件正文', '在本机提取支持格式的文本，不会打开文件或执行其中的代码。', [doc]),
      read('kbGalleryFile', '下载图库图片', '仅通过本库的文件接口读取。上游限制了指定知识库范围的密钥。', [
        select('image', '选择图片', gallery.map(({ id, title }) => ({ id, title })), undefined, true)]));
  }
  return actions;
}

// MCP wiki_index 未开放 cursor。受限时原目录明确标记不完整，授权 REST 后按每个类别独立翻页。
export async function fullIndex(api: WeKnoraApi, kb: string) {
  const path = 'knowledgebase/' + validId(kb) + '/wiki/index?limit=200';
  const result = await api.request(path);
  const items: Row[] = [];
  const slugs = new Set<string>();
  for (const first of rows(result.groups ?? [])) {
    let group = first;
    const cursors = new Set<string>();
    const start = items.length;
    for (;;) {
      for (const page of rows(group.items ?? [])) {
        if (typeof page.slug !== 'string' || !page.slug || slugs.has(page.slug)) throw new Error('directoryChanged');
        slugs.add(page.slug);
        items.push({ ...page, type: first.type });
      }
      const next = group.next_cursor;
      if (!next) break;
      if (typeof next !== 'string' || cursors.has(next) || typeof first.type !== 'string') throw new Error('directoryChanged');
      cursors.add(next);
      const reply = await api.request(path + '&' + new URLSearchParams({ types: first.type, cursor: next }));
      if (reply.version !== result.version) throw new Error('directoryChanged');
      const resumed = rows(reply.groups).find(g => g.type === first.type);
      if (!resumed) throw new Error('directoryChanged');
      group = resumed;
    }
    if (typeof first.total === 'number' && first.total !== items.length - start) throw new Error('directoryChanged');
  }
  return items;
}

async function nativeFile(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api } = scope;
  if (input.action === 'kbGalleryFile') {
    const id = text(input, 'image');
    const asset = selected(await images(scope), id);
    const { image } = await imageDetails(scope, id, asset.data);
    // 绝不跟随外部图片或签名地址。仅将当前分块中由服务端登记的存储引用交给本库的文件代理。
    const ref = [image.url, image.image_url, image.original_url, asset.data.url, asset.data.original_url]
      .find(v => typeof v === 'string' && /^(?:resource|local|cos|s3|minio|oss|tos):\/\//u.test(v));
    if (typeof ref !== 'string' || /[?#\x00-\x1f]|\.\./u.test(ref)) throw new Error('formatUnsupported');
    const response = await api.response(scope.base + '/files?' + new URLSearchParams({ file_path: ref }));
    const ext = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
      ['image/bmp', 'bmp'], ['image/avif', 'avif']]).get(response.headers.get('content-type')?.split(';')[0] ?? '');
    if (!ext) throw new Error('formatUnsupported');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error('invalidResponse');
    return { ...readonlyPlan('已读取图库图片', [asset.title]), exportName: '图库图片.' + ext, exportBase64: bytes.toString('base64') };
  }
  const doc = selected(await documents(scope), text(input, 'document'));
  const path = 'knowledge/' + doc.id;
  const meta = await api.request(path);
  if (meta.id !== doc.id || meta.knowledge_base_id !== scope.kb) throw new Error('writeDenied');
  const name = String(meta.file_name || doc.title).replace(/[\\/:*?"<>|\x00-\x1f]/gu, '_');
  if (!name || /^\.+$/u.test(name)) throw new Error('invalidResponse');
  const preview = input.action === 'kbPreview';
  const response = await api.response(path + (preview ? '/preview' : '/download'));
  if (!preview && !/^attachment\b/iu.test(response.headers.get('content-disposition') ?? '')) throw new Error('invalidResponse');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (preview) {
    if (!canExtractText(name)) throw new Error('formatUnsupported');
    return readonlyPlan(name, [await extractDocumentText(name, bytes)]);
  }
  return { ...readonlyPlan('已获取原件', [name, bytes.length + ' 字节']), exportName: name, exportBase64: bytes.toString('base64') };
}

async function fileSearch(scope: Scope, input: LibraryInput) {
  const keyword = text(input, 'query', true);
  const params = new URLSearchParams({ keyword, file_types: text(input, 'types', true), limit: '100', recent: String(!keyword) });
  const values: string[] = [];
  const seen = new Set<string>();
  for (;;) {
    params.set('offset', String(seen.size));
    const data = await envelope(scope.api, 'knowledge/search?' + params);
    const files = rows(data.data ?? []);
    for (const file of files) {
      if (typeof file.id !== 'string' || seen.has(file.id)) throw new Error('directoryChanged');
      seen.add(file.id);
      if (file.knowledge_base_id === scope.kb) values.push([file.title || file.file_name, file.file_type, file.id].join(' · '));
    }
    if (!data.has_more) break;
    if (!files.length) throw new Error('directoryChanged');
  }
  return readonlyPlan('本库共 ' + values.length + ' 份文件', values);
}

export async function retrievalPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api, kb, base } = scope;
  const act = input.action;
  const query = text(input, 'query', true);
  if (['kbPreview', 'kbDownload', 'kbGalleryFile'].includes(act)) return nativeFile(scope, input);
  if (act === 'kbFiles') return fileSearch(scope, input);
  if (act === 'kbMoveTargets') {
    const targets = rows((await envelope(api, base + '/move-targets')).data);
    const names = scope.bases.filter(b => b.id !== kb && targets.some(t => t.id === b.id)).map(b => b.title + ' · ' + b.id);
    return readonlyPlan('可移动到 ' + names.length + ' 个库', names);
  }
  if (act === 'kbGraph') {
    const graph = await api.request(base + '/graph-search', 'POST', { query, max_nodes: number(text(input, 'nodes')),
      max_relations: number(text(input, 'relations')), max_source_chunks: number(text(input, 'chunks')) });
    if (graph.knowledge_base_id !== kb) throw new Error('writeDenied');
    const entities = rows(graph.entities ?? []);
    const relationships = rows(graph.relationships ?? []);
    const names = new Map(entities.map(n => [n.id, n.name]));
    const details = [...entities.map(n => '实体 · ' + n.name), ...relationships.map(r =>
      [names.get(r.source_id) || r.source_id, r.type, names.get(r.target_id) || r.target_id].join(' → ')),
    ...rows(graph.source_chunks ?? []).map(c => [c.title, c.content].join('\n'))];
    const title = entities.length + ' 个实体、' + relationships.length + ' 条关系' + (row(graph.meta ?? {}).truncated ? '（服务端已截断）' : '');
    return { ...readonlyPlan(title, details), exportText: JSON.stringify(graph, null, 2), exportName: '知识图谱.json' };
  }
  const bases = [kb, ...list(input, 'bases', true).map(id => selected(scope.bases, id).id)];
  const limit = number(text(input, 'limit', true) || '10', 1);
  if (act.startsWith('kbWiki') && scope.wiki) {
    const pages = act === 'kbWikiIndex' ? await fullIndex(api, kb)
      : act === 'kbWikiAcross' ? rows((await envelope(api, 'wiki-search', 'POST', { query, limit, knowledge_base_ids: bases })).data ?? [])
      : rows((await api.request('knowledgebase/' + kb + '/wiki/search?' + new URLSearchParams({ q: query, limit: String(limit) }))).pages ?? []);
    return readonlyPlan('共 ' + pages.length + ' 个维基页面', pages.map(page => {
      if (page.knowledge_base_id && !bases.includes(String(page.knowledge_base_id))) throw new Error('writeDenied');
      return [page.title, page.slug, page.summary || page.snippet].filter(Boolean).join(' · ');
    }));
  }
  if (act !== 'kbSearch' && act !== 'kbHybrid') throw new Error('unsupportedAction');
  const hybrid = act === 'kbHybrid';
  const options = row(json(text(input, 'options', true) || '{}'));
  const allowed = ['keyword_threshold', 'vector_threshold', 'disable_keywords_match', 'disable_vector_match', 'rerank', 'tag_ids',
    ...(hybrid ? ['query_embedding', 'skip_context_enrichment', 'only_recommended', 'scope_tag_ids'] : ['parent_slot_aggregation'])];
  if (Object.keys(options).some(key => !allowed.includes(key))) throw new Error('invalidRequest');
  const body: Row = { ...options, match_count: limit, knowledge_base_ids: bases, [hybrid ? 'query_text' : 'query']: query };
  const files = text(input, 'files', true);
  if (!hybrid && files && files !== '[]') {
    const picked = uploadFiles(input);
    if (picked.length !== 1) throw new Error('invalidRequest');
    if (picked[0].bytes.length > 8 * 1024 * 1024) throw new Error('uploadTooLarge');
    body.query_image = picked[0].bytes.toString('base64');
  }
  if (!query && !body.query_image && !options.query_embedding) throw new Error('invalidRequest');
  const result = await envelope(api, hybrid ? base + '/hybrid-search' : 'knowledge-search', 'POST', body);
  const hits = rows(result.data ?? []);
  return readonlyPlan('检索到 ' + hits.length + ' 个分块', hits.map(item => {
    if (item.knowledge_base_id && !bases.includes(String(item.knowledge_base_id))) throw new Error('writeDenied');
    return [item.knowledge_title, item.knowledge_id, typeof item.score === 'number' && '得分 ' + item.score,
      item.content && '\n' + item.content].filter(Boolean).join(' · ');
  }));
}
