// WeKnora v0.9.1 的官方图库、分块预览及解析历史。接口来源见 knowledge-tencent-017.md。
import { row, rows, type Row } from './provider-read.js';
import { validId } from './tencent-weknora.js';
import { documents } from './tencent-management-chunks.js';
import { action, done, envelope, field, json, paged, plan, readonlyPlan, select, selected, text, type Scope } from './tencent-management-shared.js';
import type { LibraryInput, LibraryPlan } from './types.js';

const group = '图片与解析';
const stages: Record<string, string> = {
  processing: '处理中', running: '运行中', completed: '已完成', success: '成功', succeeded: '成功',
  failed: '失败', pending: '等待中', cancelled: '已取消', canceled: '已取消', skipped: '已跳过',
};
const status = (value: unknown) => stages[String(value)] ?? String(value || '未返回状态');
const description = (data: Row) => [data.source_name, data.caption, data.ocr_text].filter(Boolean).join(' · ') || String(data.id);
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export async function images(scope: Scope) {
  const result = await paged(scope.api, scope.base + '/images', 'docs');
  return result.map(item => ({ id: String(item.id), title: description(item).slice(0, 110), data: item }));
}

export async function imageDetails(scope: Scope, id: string, asset: Row) {
  const chunkId = validId(String(asset.chunk_id));
  const docId = validId(String(asset.knowledge_id));
  const index = Number(id.slice(chunkId.length + 1));
  if (!Number.isSafeInteger(index) || index < 0 || id !== chunkId + '#' + index) throw new Error('documentChanged');
  const chunk = await scope.api.request('chunks/by-id/' + chunkId);
  if (chunk.knowledge_id !== docId || chunk.knowledge_base_id !== scope.kb || chunk.id !== chunkId) throw new Error('writeDenied');
  const all = rows(typeof chunk.image_info === 'string' ? json(chunk.image_info) : chunk.image_info);
  const image = all[index];
  if (!image || (image.caption ?? '') !== (asset.caption ?? '') || (image.ocr_text ?? '') !== (asset.ocr_text ?? '')) {
    throw new Error('documentChanged');
  }
  return { image, all, chunkId, docId, version: chunk.content_revision, title: String(asset.source_name || asset.knowledge_id) };
}

export async function inspectionActions(scope: Scope, input?: LibraryInput) {
  const name = input?.action;
  const list = name === 'parseHistory' ? await documents(scope) : [];
  const choices = name === 'imageEdit' ? await images(scope) : [];
  const id = input?.action === 'imageEdit' && text(input, 'image', true);
  const current = id ? (await imageDetails(scope, id, selected(choices, id).data)).image : undefined;
  const pipelines = name === 'imageValidate' ? rows((await envelope(scope.api, 'image-pipelines')).data) : [];
  return [
    action(group, 'parseHistory', '查看解析历史', '查询当前或历史解析阶段、耗时和失败原因。', [
      select('document', '选择文档', list, undefined, true),
      field('attempt', '解析次数（留空为最近一次）', 'number', '', false),
    ], true),
    action(group, 'parsePreview', '预览分块', '把样本文本发到当前 WeKnora 服务试算分块，不写入知识库。', [
      field('sample', '样本文本', 'textarea'), field('config', '分块设置', 'json', pretty(scope.info.chunking_config ?? {})),
    ], true),
    action(group, 'imageList', '查看图片信息', '列出图片来源、说明、识别文字和属性。', [
      field('query', '关键词（可选）', 'text', '', false),
      field('filter', '检索设置（可选）', 'json', '{}', false, '支持 search_in、sort_by、sort_order、is_enabled、attr_filters 和 attr_rules。'),
    ], true),
    action(group, 'imageSettings', '图库属性与处理流程', '查看当前图库可搜索的属性、处理流程及其参数。', [], true),
    action(group, 'imageValidate', '校验图片处理设置', '由服务端检查图片处理参数，不更改设置。', [
      select('pipeline', '处理流程', pipelines.map(item => ({ id: String(item.id), title: String(item.name || item.id) })), undefined, true),
      field('params', '处理参数', 'json', pretty(scope.info.image_pipeline_params ?? {})),
    ], true),
    action(group, 'imageEdit', '编辑图片信息', '覆盖所选图片的描述和识别文字，保留原图及其他图片。', [
      select('image', '选择图片', choices.map(({ id, title }) => ({ id, title })), undefined, true),
      field('caption', '图片描述', 'textarea', String(current?.caption ?? ''), false),
      field('ocr', '识别文字', 'textarea', String(current?.ocr_text ?? ''), false),
    ]),
  ];
}

function trace(data: Row) {
  const details: string[] = [];
  const pending = data.trace ? [row(data.trace)] : [];
  for (const span of pending) {
    details.push([span.name, status(span.status), span.duration_ms != null && span.duration_ms + ' 毫秒',
      span.error_code, span.error_message].filter(Boolean).join(' · '));
    pending.push(...rows(span.children ?? []));
  }
  if (data.last_error) {
    const failure = row(data.last_error);
    details.push('最近失败 · ' + [failure.stage, failure.code, failure.message].filter(Boolean).join(' · '));
  }
  return details;
}

export async function inspectionPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api } = scope;
  const get = (key: string) => text(input, key);
  if (input.action === 'parseHistory') {
    const doc = selected(await documents(scope), get('document'));
    const attempt = text(input, 'attempt', true);
    if (attempt && !/^[1-9]\d*$/u.test(attempt)) throw new Error('invalidRequest');
    const data = await api.request('knowledge/' + doc.id + '/spans' + (attempt ? '?attempt=' + attempt : ''));
    if (data.knowledge_id !== doc.id || (attempt && String(data.attempt) !== attempt)) throw new Error('documentChanged');
    return readonlyPlan(doc.title + ' · 第 ' + data.attempt + ' 次，共 ' + data.latest_attempt + ' 次 · ' + status(data.parse_status), trace(data));
  }
  if (input.action === 'parsePreview') {
    const sample = input.values.sample;
    if (typeof sample !== 'string' || !sample.trim()) throw new Error('invalidRequest');
    if ([...sample].length > 64 * 1024) throw new Error('uploadTooLarge');
    const data = await api.request('chunker/preview', 'POST', { text: sample, chunking_config: row(json(get('config'))) });
    const stats = row(data.stats);
    return readonlyPlan('共 ' + stats.count + ' 个分块，平均 ' + stats.avg_chars + ' 字符' +
      (stats.truncated_to ? '，服务仅展示前 ' + stats.truncated_to + ' 个' : ''),
    rows(data.chunks ?? []).map(part => '第 ' + part.seq + ' 块 · ' + part.size_chars + ' 字符\n' + part.content));
  }
  if (input.action === 'imageList') {
    const filter = row(json(text(input, 'filter', true) || '{}'));
    const allowed = ['search_in', 'sort_by', 'sort_order', 'is_enabled', 'attr_filters', 'attr_rules'];
    if (!Object.keys(filter).every(key => allowed.includes(key))) throw new Error('invalidRequest');
    const items = await paged(api, scope.base + '/images', 'docs', { ...filter, keyword: text(input, 'query', true) });
    const details = items.map(item => description(item) + (item.attrs ? '\n' + pretty(item.attrs) : ''));
    return readonlyPlan('共 ' + details.length + ' 张图片', details);
  }
  if (input.action === 'imageSettings') {
    const config = await api.request(scope.base + '/gallery-config');
    const schema = await api.request('image-attrs/schema');
    const pipelines = await envelope(api, 'image-pipelines');
    return readonlyPlan('图库配置与可用参数', ['当前配置\n' + pretty(config), '属性定义\n' + pretty(schema), '处理流程\n' + pretty(pipelines.data)]);
  }
  if (input.action === 'imageValidate') {
    const data = await api.request('image-pipelines/validate', 'POST', { pipeline_id: get('pipeline'), params: row(json(get('params'))) });
    if (typeof data.valid !== 'boolean') throw new Error('invalidResponse');
    return readonlyPlan(data.valid ? '参数校验通过' : '请调整以下参数', rows(data.violations ?? []).map(item =>
      [item.field, item.message_key].filter(Boolean).join(' · ')));
  }
  if (input.action !== 'imageEdit' || typeof input.values.caption !== 'string' || typeof input.values.ocr !== 'string') {
    throw new Error('invalidRequest');
  }
  const id = get('image');
  const record = await imageDetails(scope, id, selected(await images(scope), id).data);
  const { caption, ocr } = input.values;
  if (caption === record.image.caption && ocr === record.image.ocr_text) throw new Error('invalidRequest');
  return plan(input, record, '更新「' + record.title + '」中的图片 ' + get('image'),
    ['描述\n' + (caption || '清空'), '识别文字\n' + (ocr || '清空')], async () => {
      record.image.caption = caption;
      record.image.ocr_text = ocr;
      await envelope(api, 'knowledge/image/' + record.docId + '/' + record.chunkId, 'PUT', { image_info: JSON.stringify(record.all) });
      return done('图片信息已更新。');
    });
}
