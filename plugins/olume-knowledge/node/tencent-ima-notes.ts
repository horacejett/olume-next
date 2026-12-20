// 腾讯 ima-skills 1.1.10 notes/references/api.md 与 scripts/note-images.cjs 协议适配。
// 使用插件现有选取文件与同源 API。笔记内容里的任意本机路径都不能获得文件读取权限。
import { rows, row, type Row } from './provider-read.js';
import { imageType } from './tencent-ima-upload.js';
import { action, batches, done, field, plan, readonlyPlan, select, selected, text, uploadFiles } from './tencent-management-shared.js';
import { checkReceipt, versionOf } from './tencent-weknora.js';
import { webImportUrl, type providerFetch } from './transport.js';
import type { LibraryAction, LibraryInput, LibraryOption, LibraryPlan } from './types.js';

type Request = (path: string, body: Row) => Promise<Row>;
interface NoteTarget extends LibraryOption { updatedAt?: string }
const modes = [{ id: 'content', title: '正文' }, { id: 'title', title: '标题' }];
const sorting = ['修改时间', '创建时间', '标题', '大小'].map((title, i) => ({ id: String(i), title }));
const group = '个人笔记';
export function noteActions(notes: LibraryOption[]): LibraryAction[] {
  const target = select('note', '选择我的笔记', notes, undefined, true);
  return [
    action(group, 'noteSearch', '高级搜索笔记', '仅检索个人笔记，连续读取所有匹配结果。',
      [field('query', '关键词'), select('mode', '检索范围', modes, 'content'), select('sort', '排序方式', sorting, '0')], true),
    action(group, 'noteJson', '查看结构化笔记', '用 ima 的 JSON 格式读取所选笔记，可另存为文件。', [target], true),
    action(group, 'noteImport', '按笔记本名称导入', '将 Markdown 作为新笔记交给 ima。由服务端按名称匹配。如有同名笔记本，请通过新建文档选择具体目标。',
      [field('folderName', '笔记本名称'), field('markdown', 'Markdown 正文', 'textarea')]),
    action(group, 'noteAppend', '追加图文', '逐批追加到所选笔记。预览会读取指定的公开图片，不携带登录凭据。提交失败时停止，已追加内容会保留。', [
      target, field('markdown', 'Markdown 正文（可选）', 'textarea', '', false,
        '按顺序插入图片可写成 ![说明](照片.png) 或填公开图片网址。没有写进正文的所选图片将追加在末尾。'),
      field('files', '选择图片（可选）', 'files', undefined, false, '支持 PNG、JPEG、WebP，每张原图需小于 3 MiB。'),
    ]),
  ];
}

export async function searchNotes(request: Request, query: string, mode: string, sort: string, limit = Infinity) {
  selected(modes, mode);
  selected(sorting, sort);
  const notes = new Map<string, Row>();
  for (let start = 0; start < limit;) {
    const end = Math.min(start + 20, limit);
    const data = await request('note/v1/search_note', { search_type: mode === 'title' ? 0 : 1, sort_type: Number(sort),
      query_info: { [mode]: query }, start, end });
    const before = notes.size;
    for (const result of rows(data.search_note_infos ?? [])) {
      const note = row(result.note_book_info);
      if (typeof note.note_id !== 'string' || !note.note_id) throw new Error('invalidResponse');
      notes.set(note.note_id, note);
      if (notes.size >= limit) break;
    }
    if (data.is_end === true || (data.is_end !== false && !(Number(data.total_hit_num) > end))) break;
    if (before === notes.size) throw new Error('invalidCursor');
    start = end;
  }
  return [...notes.values()];
}

const maxImageBytes = 3 * 1024 * 1024 - 1;
function imageMarkdown(alt: string, bytes: Buffer, expected?: string) {
  if (bytes.length > maxImageBytes) throw new Error('uploadTooLarge');
  const type = imageType(bytes);
  if (!type || expected && type !== expected) throw new Error('formatUnsupported');
  return '![' + alt.replace(/[\r\n\]]/gu, '') + '](data:' + type + ';base64,' + bytes.toString('base64') + ')';
}

async function imageBatches(input: LibraryInput, fetchForOrigin: typeof providerFetch) {
  const markdown = input.values.markdown ?? '';
  if (typeof markdown !== 'string') throw new Error('invalidRequest');
  const files = input.values.files ? uploadFiles(input) : [];
  const images = new Map(files.map(f => [f.filename, f.bytes]));
  const used = new Set<string>();
  const parts: { label: string; content: string }[] = [];
  function addText(content: string) {
    if (content.trim()) parts.push({ label: '文字 · ' + content.length + ' 字符', content });
  }
  let offset = 0;
  for (const match of markdown.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/gu)) {
    addText(markdown.slice(offset, match.index));
    offset = match.index + match[0].length;
    const src = match[2].trim();
    const data = src.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/iu);
    let content: string;
    let label: string;
    if (data) {
      const bytes = Buffer.from(data[2], 'base64');
      if (bytes.toString('base64') !== data[2]) throw new Error('formatUnsupported');
      content = imageMarkdown(match[1], bytes, data[1].toLowerCase());
      label = '内嵌图片';
    } else if (images.has(src)) {
      used.add(src);
      content = imageMarkdown(match[1], images.get(src)!);
      label = src;
    } else {
      const url = new URL(webImportUrl(src));
      const download = fetchForOrigin(url.origin, { readAttachment: true, attachmentLimit: maxImageBytes,
        publicOrigin: url.protocol === 'http:' ? url.origin : undefined });
      const response = await download(url, { method: 'GET', redirect: 'error' });
      if (!response.ok) throw new Error('requestFailed');
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      content = imageMarkdown(match[1], Buffer.from(await response.arrayBuffer()), type === 'application/octet-stream' ? '' : type);
      label = url.hostname;
    }
    parts.push({ label: '图片 · ' + label, content });
  }
  addText(markdown.slice(offset));
  for (const [name, bytes] of images) {
    if (!used.has(name)) parts.push({ label: '图片 · ' + name, content: imageMarkdown(name, bytes) });
  }
  if (!parts.length) throw new Error('invalidRequest');
  return parts;
}

export async function notePlan(input: LibraryInput, request: Request, notes: NoteTarget[],
    fetchForOrigin: typeof providerFetch): Promise<LibraryPlan> {
  if (input.action === 'noteSearch') {
    const result = await searchNotes(request, text(input, 'query'), text(input,'mode'), text(input,'sort'));
    return readonlyPlan('共找到 ' + result.length + ' 篇笔记', result.map(note =>
      [note.title || '未命名笔记', note.note_id, note.summary].filter(Boolean).join(' · ')));
  }
  if (input.action === 'noteImport') {
    const folder_name = text(input,'folderName');
    const content = input.values.markdown;
    if (typeof content !== 'string' || !content.trim()) throw new Error('invalidRequest');
    return plan(input, folder_name, '导入至笔记本「' + folder_name + '」', ['正文共 ' + content.length + ' 字符'], async () => {
      const result = await request('note/v1/import_doc', { content_format: 1, content, folder_name });
      checkReceipt(typeof result.note_id === 'string' && result.note_id);
      return done('已新建笔记。');
    });
  }
  const { id: note_id, title, updatedAt } = selected(notes, text(input, 'note'));
  const note = await request('note/v1/get_doc_content', { note_id, target_content_format: input.action === 'noteJson' ? 2 : 0 });
  if (typeof note.content !== 'string') throw new Error('invalidResponse');
  if (input.action === 'noteJson') {
    const content = JSON.stringify(JSON.parse(note.content), null, 2);
    return { ...readonlyPlan(title, [content]), exportName: '个人笔记.json', exportText: content };
  }
  if (input.action !== 'noteAppend') throw new Error('unsupportedAction');
  const parts = await imageBatches(input, fetchForOrigin);
  return plan(input, [note_id, title, updatedAt, versionOf(note.content), ...parts.map(p => versionOf(p.content))],
    '向「' + title + '」追加 ' + parts.length + ' 批图文', parts.map(p => p.label), () => batches(parts, 1, async ([part]) => {
      const result = await request('note/v1/append_doc', { content_format: 1, content: part.content, note_id });
      checkReceipt(result.note_id === note_id);
      return done('已追加' + part.label);
    }), parts.length);
}
