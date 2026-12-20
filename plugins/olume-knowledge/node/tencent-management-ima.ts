// ima-skills 1.1.10 / knowledge-base 公开的库信息、重名检查、批量网页与文件导入。
import { extname } from 'node:path';
import { row, rows, type Row } from './provider-read.js';
import { webImportUrl } from './transport.js';
import { imaFileNameType, imaFileType } from './tencent-ima-upload.js';
import { action, batches, field, lines, multi, plan, readonlyPlan, select, text, uploadField, uploadFiles } from './tencent-management-shared.js';
import type { KnowledgeDocumentWriteInput, LibraryOption, LibraryInput, LibraryPlan, LibraryState } from './types.js';

export function imaActions(title: string, writable: boolean, notes: LibraryOption[] = []): LibraryState {
  const folder = field('folder', '目标目录（留空为根目录）', 'text', '', false, '填写已有目录路径，层级间用 / 分隔。');
  const actions = [action('知识库', 'baseInfo', '查看知识库详情', '查看知识库介绍和推荐问题。', [], true)];
  if (writable) actions.push(
    action('知识库', 'checkNames', '批量检查重名', '按文件名和文件类型查询重名，不上传文件。',
      [folder, field('names', '文件名（含扩展名，每行一个）', 'textarea')], true),
    action('知识库', 'importUrls', '批量导入网页', '每批最多 10 条，由 ima 抓取网址并保存到所选目录。', [
      folder, field('urls', '网页地址（每行一条）', 'textarea'),
    ]),
    action('知识库', 'addNotes', '批量添加个人笔记', '所选笔记将加入本库，库成员可能看到内容。保留个人笔记原文。',
      [folder, multi('notes', '选择我的笔记', notes)]),
    action('知识库', 'addReference', '添加网页、公众号或会话', '按原始标题和链接或会话编号直接保存到所选库。其他成员可能看到内容。', [
      folder, field('title', '标题'), select('kind', '类型', [{ id: 'web', title: '网页或微信公众号文章' },
        { id: 'session', title: 'ima 会话' }], 'web'), field('ref', '网页地址或会话编号'),
    ]),
    action('知识库', 'batchUpload', '批量上传文件', '逐个上传至 ima。保留副本时，先核对新名称再确认。', [
      folder, uploadField(), { ...select('duplicate', '遇到同名文件时', [
        { id: 'stop', title: '停止上传' }, { id: 'copy', title: '保留带时间戳的副本' },
      ], 'stop', true), required: false },
      field('stamp', '副本时间戳（仅重名时使用）', 'text', new Date().toISOString().replace(/\D/gu, '').slice(0, 14), false),
    ]),
  );
  return { title, actions, reason: writable ? '公开接口支持新增资料。修改库设置、覆盖原件和删除请在 ima 客户端操作。' : '当前知识库不在可添加列表。' };
}

export async function imaPlan(input: LibraryInput, kb: string, folder: string | undefined,
    request: (path: string, body: Row) => Promise<Row>, upload: (file: KnowledgeDocumentWriteInput) => Promise<string>): Promise<LibraryPlan> {
  if (input.action === 'baseInfo') {
    const data = await request('wiki/v1/get_knowledge_base', { ids: [kb] });
    const info = row(row(data.infos)[kb]);
    if (info.id !== kb || !info.name) throw new Error('writeDenied');
    const questions = Array.isArray(info.recommended_questions) ? info.recommended_questions : [];
    return readonlyPlan(String(info.name), [String(info.description || '暂无简介'), ...questions.map(q => '推荐问题 · ' + String(q))]);
  }
  const target = { knowledge_base_id: kb, folder_id: folder };
  const label = text(input, 'folder', true) || '根目录';
  if (input.action === 'addReference') {
    const kind = text(input, 'kind');
    const title = text(input, 'title');
    const ref = text(input, 'ref');
    if (kind !== 'session' && kind !== 'web' || kind === 'session' && !/^[\w=-]+$/u.test(ref)) throw new Error('invalidRequest');
    const url = kind === 'web' ? new URL(webImportUrl(ref)) : undefined;
    const wechat = url?.hostname === 'mp.weixin.qq.com' && /^\/s(?:\/|$)/u.test(url.pathname);
    const payload = url ? { media_type: wechat ? 6 : 2, web_info: { content_id: url.href } }
      : { media_type: 12, session_info: { content_id: ref } };
    return plan(input, target, '把「' + title + '」添加到「' + label + '」',
      [url ? (wechat ? '公众号文章 · ' : '网页 · ') + url.origin + url.pathname : 'ima 会话 · ' + ref], async () => {
        const data = await request('wiki/v1/add_knowledge', { ...target, title, ...payload });
        if (typeof data.media_id !== 'string' || !data.media_id) throw new Error('writeUncertain');
        return { status: 'processing', message: '已提交「' + title + '」' };
      });
  }
  if (input.action === 'importUrls') {
    const urls = [...new Set(lines(input, 'urls').map(webImportUrl))];
    if (!urls.length) throw new Error('invalidRequest');
    const details = urls.map(url => new URL(url).origin + new URL(url).pathname);
    return plan(input, target, '导入 ' + urls.length + ' 条网页到「' + label + '」', details, () => batches(urls, 10, async batch => {
      const data = await request('wiki/v1/import_urls', { ...target, folder_id: folder || kb, urls: batch });
      const results = row(data.results);
      const failed = batch.filter(url => {
        if (!Object.hasOwn(results, url) || !results[url]) return true;
        const result = row(results[url]);
        return result.ret_code !== 0 || !result.media_id;
      });
      if (failed.length === batch.length) throw new Error('writeUncertain');
      if (failed.length) return { status: 'partial', message: (batch.length - failed.length) + ' 条已提交，' + failed.length + ' 条未确认',
        details: failed.map(url => '未确认 · ' + details[urls.indexOf(url)]) };
      return { status: 'processing', message: '已提交 ' + batch.length + ' 条网页' };
    }), urls.length);
  }
  if (input.action !== 'batchUpload' && input.action !== 'checkNames') throw new Error('unsupportedAction');
  const files = input.action === 'batchUpload' ? uploadFiles(input) : [];
  const names = files.length ? files.map(file => {
    imaFileType(file.filename, file.bytes);
    return file.filename;
  }) : [...new Set(lines(input, 'names'))];
  if (!names.length) throw new Error('invalidRequest');
  const checks: string[] = [];
  const repeated: string[] = [];
  for (let start = 0; start < names.length; start += 2000) {
    const params = names.slice(start, start + 2000).map(name => ({ name, media_type: imaFileNameType(name).mediaType }));
    const data = await request('wiki/v1/check_repeated_names', { ...target, params });
    const result = new Map(rows(data.results).map(item => [item.name, item.is_repeated]));
    for (const { name } of params) {
      if (typeof result.get(name) !== 'boolean') throw new Error('invalidResponse');
      if (result.get(name)) repeated.push(name);
      checks.push((result.get(name) ? '已重名' : '未重名') + ' · ' + name);
    }
  }
  if (!files.length) return readonlyPlan('已检查 ' + names.length + ' 个名称，' + repeated.length + ' 个重名', checks);
  if (repeated.length) {
    if (text(input, 'duplicate', true) !== 'copy') throw new Error('documentExists');
    const stamp = text(input, 'stamp');
    if (!/^\d{14}$/u.test(stamp)) throw new Error('invalidRequest');
    const existing = new Set(names);
    for (const file of files) {
      if (!repeated.includes(file.filename)) continue;
      const extension = extname(file.filename);
      const copy = file.filename.slice(0, -extension.length) + '_' + stamp + extension;
      if (existing.has(copy)) throw new Error('documentExists');
      existing.add(copy);
      file.filename = file.title = copy;
    }
    for (let start = 0; start < files.length; start += 2000) {
      const params = files.slice(start, start + 2000).map(file => ({ name: file.filename, media_type: imaFileNameType(file.filename).mediaType }));
      const result = rows((await request('wiki/v1/check_repeated_names', { ...target, params })).results);
      for (const file of params) if (result.find(r => r.name === file.name)?.is_repeated !== false) throw new Error('documentExists');
    }
  }
  const pending = files.map(file => file.filename);
  return plan(input, [target, pending], '上传 ' + files.length + ' 个文件到「' + label + '」', pending, () => batches(files, 1, async ([file]) => {
    await upload({ ...file, targetId: input.baseId! });
    return { status: 'processing', message: '已上传「' + file.filename + '」' };
  }), files.length);
}
