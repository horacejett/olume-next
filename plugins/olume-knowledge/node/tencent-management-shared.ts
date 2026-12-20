// 库管理只在 Worker 内构造预演，只有宿主确认后才能执行 commit。
import type { LibraryAction, LibraryField, LibraryInput, LibraryOption, LibraryPlan, LibraryResult } from './types.js';
import { row, rows, type Row } from './provider-read.js';
import { checkReceipt, versionOf, type WeKnoraApi } from './tencent-weknora.js';

export interface Scope {
  api: WeKnoraApi;
  kb: string;
  base: string;
  info: Row;
  name: string;
  wiki: boolean;
  bases: LibraryOption[];
}

export function action(group: string, id: string, label: string, effect: string, fields: LibraryField[] = [], readOnly = false): LibraryAction {
  return { group, id, label, effect, fields, readOnly };
}

export function field(key: string, label: string, kind: LibraryField['kind'] = 'text',
    value?: string, required = true, hint?: string): LibraryField {
  return { key, label, kind, value, required, hint };
}

export function select(key: string, label: string, options: LibraryOption[], value?: string, refresh = false): LibraryField {
  return { ...field(key, label, 'select', value), options, refresh };
}

export function multi(key: string, label: string, options: LibraryOption[], required = true): LibraryField {
  return { ...field(key, label, 'multi', undefined, required), options, refresh: true };
}

export function text(input: LibraryInput, key: string, optional = false): string {
  const value = input.values[key];
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || (!optional && !value.trim())) throw new Error('invalidRequest');
  return value.trim();
}

export function list(input: LibraryInput, key: string, optional = false) {
  const ids = input.values[key] ?? [];
  if (!Array.isArray(ids) || (!optional && !ids.length) || !ids.every(id => typeof id === 'string' && id.trim())
      || new Set(ids).size !== ids.length) throw new Error('invalidRequest');
  return ids;
}

export function lines(input: LibraryInput, key: string, optional = false) {
  return text(input, key, optional).split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}

export function json(value: string): unknown {
  try { return JSON.parse(value); }
  catch { throw new Error('invalidRequest'); }
}

export function selected<T extends { id: string }>(options: T[], id: string) {
  const match = options.find(option => option.id === id);
  if (!match) throw new Error('writeDenied');
  return match;
}

export function readonlyPlan(summary: string, details: string[], snapshot?: unknown): LibraryPlan {
  return { summary, details, version: versionOf(summary, details, snapshot), commit: async () => { throw new Error('unsupportedAction'); } };
}

export function plan(input: LibraryInput, snapshot: unknown, summary: string,
    details: string[], commit: LibraryPlan['commit'], count = 1): LibraryPlan {
  return { version: versionOf(input, snapshot), summary, details, count, commit };
}

export function done(message: string, details?: string[]): LibraryResult {
  return { status: 'completed', message, details };
}

export function progressLabel(status: unknown) {
  switch (status) {
    case 'queued': case 'pending': return '等待处理';
    case 'processing': case 'running': return '处理中';
    case 'completed': case 'success': return '已完成';
    case 'failed': return '失败';
    case 'cancelled': case 'canceled': return '已取消';
    default: return '状态未知';
  }
}

export function task(message: string, data: Row): LibraryResult {
  checkReceipt(typeof data.task_id === 'string' && data.task_id);
  return { status: 'processing', message, details: ['任务编号 ' + data.task_id] };
}

// 按原生接口单次上限分批，前一批已提交后出现超时或权限变化，不自动重放或继续提交。
export async function batches<T>(items: T[], size: number, send: (batch: T[]) => Promise<LibraryResult>): Promise<LibraryResult> {
  const details: string[] = [];
  let pending = false;
  let partial = false;
  for (let offset = 0; offset < items.length; offset += size) {
    const group = items.slice(offset, offset + size);
    try {
      const result = await send(group);
      if (items.length <= size) return result;
      if (result.status === 'processing') pending = true;
      if (result.status === 'partial') partial = true;
      details.push('第 ' + (offset + 1) + ' 至 ' + (offset + group.length) + ' 项 · ' + result.message, ...result.details ?? []);
    } catch (error) {
      if (!offset) throw error;
      details.push('第 ' + (offset + 1) + ' 至 ' + (offset + group.length) + ' 项未确认成功，后续未提交。请刷新核对。');
      return { status: 'partial', message: '部分批次未完成', details };
    }
  }
  const status = partial ? 'partial' : pending ? 'processing' : 'completed';
  return { status, message: partial ? '部分条目未成功' : '已提交 ' + items.length + ' 项', details };
}

export async function envelope(api: WeKnoraApi, path: string, method = 'GET', body?: Row) {
  const result = row(await (await api.response(path, method, body)).json());
  if (result.success !== true) throw new Error(method === 'GET' ? 'invalidResponse' : 'writeUncertain');
  return result;
}

export async function paged(api: WeKnoraApi, path: string, format: 'nested' | 'docs' | 'wiki' = 'nested', filter?: Row) {
  const values: Row[] = [];
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    const url = path + (path.includes('?') ? '&' : '?') + 'page=' + page + '&page_size=50';
    const data = filter ? await envelope(api, path, 'POST', { ...filter, page, page_size: 50 })
      : format === 'wiki' ? await api.request(url) : await envelope(api, url);
    const body = format === 'nested' ? row(data.data) : data;
    const items = rows((format === 'wiki' ? body.pages : body.data) ?? []);
    for (const item of items) {
      if (!item.id || seen.has(String(item.id))) throw new Error('documentChanged');
      seen.add(String(item.id));
      values.push(item);
    }
    const total = Number(body.total);
    if (!Number.isSafeInteger(total) || total < 0) throw new Error('invalidResponse');
    if (values.length === total) return values;
    if (!items.length || values.length > total) throw new Error('documentChanged');
  }
}

export async function tags(scope: Scope) {
  const values = await paged(scope.api, scope.base + '/tags');
  return values.map(tag => {
    if (tag.knowledge_base_id !== scope.kb || typeof tag.id !== 'string' || typeof tag.name !== 'string') throw new Error('writeDenied');
    return { id: tag.id, title: tag.name, data: tag };
  });
}

export function uploadField() {
  return field('files', '选择要上传的文件', 'files');
}

export { uploadFiles } from './library-files.js';
