// 腾讯 WeKnora v0.9.1 frontend/src/api/datasource/index.ts。此组响应没有 success/data 外层。
import { row, rows, type Row } from './provider-read.js';
import { checkReceipt, validId } from './tencent-weknora.js';
import { action, done, field, lines, plan, readonlyPlan, select, selected, text, type Scope } from './tencent-management-shared.js';
import { webImportUrl } from './transport.js';
import type { LibraryAction, LibraryField, LibraryInput, LibraryPlan } from './types.js';

const root = 'datasource';
const labels = new Map(Object.entries({
  paused: '已暂停', active: '启用中', error: '异常', pending: '等待中', running: '同步中', success: '成功',
  partial: '部分完成', failed: '失败', canceled: '已取消', full: '全量', incremental: '增量', overwrite: '覆盖', skip: '跳过',
}));
const status = (value: unknown) => labels.get(String(value)) ?? '未知';
const safe = (value: unknown) => typeof value === 'string' && !/https?:|[?&#=]|\b(?:password|token|bearer|secret)\b/iu.test(value)
  ? value.replace(/[\x00-\x1f\x7f]/gu, ' ').slice(0, 180) : '已隐藏';
const identifier = (value: unknown) => {
  if (typeof value !== 'string' || !value) throw new Error('invalidResponse');
  return validId(value);
};
const policy = (ds: Row) => [status(ds.sync_mode), '冲突时' + status(ds.conflict_strategy),
  ds.sync_deletions ? '同步删除上游已移除的文档' : '保留上游已移除的文档', ds.sync_schedule ? '计划 ' + safe(ds.sync_schedule) : '仅手动'].join(' · ');
const risk = '同步可能覆盖已编辑的内容，开启同步删除后还会移除上游已删除的文档。';

async function get(scope: Scope, path: string): Promise<unknown> {
  return (await scope.api.response(path)).json();
}
function owned(scope: Scope, item: Row, expected?: string) {
  const id = identifier(item.id);
  if (item.knowledge_base_id !== scope.kb || (expected && id !== expected) ||
    scope.info.tenant_id != null && item.tenant_id !== scope.info.tenant_id) throw new Error('writeDenied');
  return { id, title: safe(item.name) + ' · ' + safe(item.type) + ' · ' + status(item.status) + ' · ' + id, item };
}
async function sources(scope: Scope) {
  const items = rows(await get(scope, root + '?kb_id=' + validId(scope.kb))).map(item => owned(scope, item));
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('directoryChanged');
  return items;
}
const fields = [
  { ...select('mode', '同步方式', [{ id: 'incremental', title: '增量' }, { id: 'full', title: '全量' }]), required: false },
  { ...select('conflict', '同名内容', [{ id: 'overwrite', title: '覆盖' }, { id: 'skip', title: '跳过' }]), required: false },
  { ...select('deletions', '上游已删除时', [{ id: 'true', title: '同步删除' }, { id: 'false', title: '保留本地文档' }]), required: false },
  field('schedule', '定时计划', 'text', '', false, '留空保持原样。填写「关闭」取消定时，或填写六段 cron，例如 CRON_TZ=Asia/Shanghai 0 0 9 * * *。'),
  field('ids', '替换全部资源范围', 'textarea', '', false, '留空保持原样。填写 1 到 50 个从资源目录取得的编号，每行一个，包含需要保留的全部资源。'),
];
export async function syncActions(scope: Scope, selection?: LibraryInput): Promise<LibraryAction[]> {
  const current = selection?.action ?? '';
  const load = current.startsWith('sync') && !['syncSources', 'syncTypes', 'syncCreate'].includes(current);
  const choices = load ? (await sources(scope)).map(({ id, title }) => ({ id, title })) : [];
  const item = (id: string, name: string, effect: string, extra: LibraryField[] = [], read = false) =>
    action('数据源同步', 'sync' + id, name, effect, [select('source', '本库数据源', choices, undefined, true), ...extra], read);
  const simple = (id: string, label: string, effect: string) => action('数据源同步', 'sync' + id, label, effect, [], true);
  const results = [
    simple('Sources', '查看同步数据源', '只列出当前知识库已绑定的数据源。'),
    simple('Types', '查看可用连接器', '列出服务端提供的数据源类型。需要账号的连接器请在 WeKnora 中授权。'),
    item('Info', '查看数据源详情', '查看上次同步、同步策略及凭据配置状态。', [], true),
    item('Logs', '查看同步记录', '每次读取 50 条。', [field('offset', '跳过记录数', 'number', '0', false)], true),
    item('Log', '查看单次同步结果', '使用启动同步或历史记录中的同步编号。', [field('log', '同步编号')], true),
  ];
  if (scope.info.my_permission === 'viewer') return results;
  results.push(
    item('Resources', '浏览可选资源', '通过已保存的连接列出资源，复制目录编号可继续向下浏览。',
      [field('parent', '上级目录编号（留空为根目录）', 'text', '', false)], true),
    item('Ancestors', '查询上级目录', '查询选中资源所在的目录层级。', [field('ids', '资源编号，每行一个', 'textarea')], true),
    action('数据源同步', 'syncCreate', '新增公开订阅', '由 WeKnora 校验并保存公开 RSS、Atom 或 JSON Feed，默认手动同步。', [
      field('name', '数据源名称'), field('feeds', '公开订阅地址，每行一个', 'textarea', '', true, '支持公网 HTTP 和 HTTPS。请勿填写私有订阅、密钥或签名。')]),
    item('Rename', '重命名数据源', '保留原有的连接凭据和资源配置。', [field('name', '新名称')]),
    item('Settings', '修改同步设置', '仅修改填写的设置。资源编号将替换整个同步范围。' + risk, fields),
    item('Run', '立即同步', risk + '提交任务后可在同步记录查看结果。'),
    item('Pause', '暂停定时同步', '暂停后续计划，当前运行中的同步仍会继续。'),
    item('Resume', '恢复定时同步', '按已保存的计划恢复。' + risk),
    item('Validate', '校验已保存的连接', '服务端将使用原有凭据访问数据源，校验结果可能改变连接状态。'),
    item('Delete', '删除数据源', '移除绑定、停用定时计划，服务端会尝试取消未完成的同步。不会批量删除已导入的文档。'),
  );
  return results;
}

// RSS 的 ExternalID 是订阅地址。公开查询参数原样保留，私有订阅只在服务端维护。
function publicFeed(value: string) {
  const url = new URL(webImportUrl(value));
  if (url.hash || /(?:token|password|secret|bearer|credential|session|api[_-]?key|signature)/iu.test(decodeURIComponent(url.pathname))
    || [...url.searchParams].some(([key, val]) => /token|key|auth|pass|sig|secret|session|cookie|credential|^code$|^sid$/iu.test(key)
      || /https?:|bearer\s|eyJ[\w-]+\./iu.test(val))) throw new Error('invalidWebUrl');
  return url.href;
}
function displayId(id: string) {
  if (!/^https?:/iu.test(id)) return safe(id);
  try { publicFeed(id); return id; } catch { return '已隐藏'; }
}

function resource(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || /[\x00-\x1f\x7f]/u.test(value)) throw new Error('invalidRequest');
  return value;
}
function settings(input: LibraryInput) {
  const body: Row = {};
  for (const [key, dest] of [['mode', 'sync_mode'], ['conflict', 'conflict_strategy'], ['deletions', 'sync_deletions']]) {
    const value = text(input, key, true);
    if (value) {
      selected(fields.find(f => f.key === key)?.options ?? [], value);
      body[dest] = key === 'deletions' ? value === 'true' : value;
    }
  }
  const schedule = text(input, 'schedule', true);
  if (schedule) {
    if (schedule !== '关闭' && !/^(?:CRON_TZ=[\w+/-]+\s+)?(?:[\w*?,/-]+\s+){5}[\w*?,/-]+$/u.test(schedule)) throw new Error('invalidRequest');
    body.sync_schedule = schedule === '关闭' ? '' : schedule;
  }
  const ids = lines(input, 'ids', true).map(resource);
  if (ids.length > 50 || new Set(ids).size !== ids.length || ids.some(id => displayId(id) !== id)) throw new Error('invalidRequest');
  if (ids.length) body.resource_ids = ids;
  if (!Object.keys(body).length) throw new Error('invalidRequest');
  return body;
}

function logLine(log: Row, source: string) {
  if (log.data_source_id !== source) throw new Error('writeDenied');
  const counts = [['total', '总数'], ['created', '新增'], ['updated', '更新'], ['deleted', '删除'], ['skipped', '跳过'], ['failed', '失败']];
  return [identifier(log.id), status(log.status), safe(log.started_at), log.finished_at && safe(log.finished_at),
    ...counts.map(([key, name]) => name + ' ' + Number(log['items_' + key] ?? 0))].filter(Boolean).join(' · ');
}

export async function syncPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api } = scope;
  const act = input.action;
  const value = (key: string) => text(input, key);
  if (act === 'syncTypes') {
    const types = rows(await get(scope, root + '/types'));
    return readonlyPlan('可用连接器 ' + types.length + ' 种', types.map(t => safe(t.name) + ' · ' + safe(t.type)));
  }
  const entries = await sources(scope);
  if (act === 'syncSources') return readonlyPlan('本库有 ' + entries.length + ' 个数据源', entries.map(e => e.title));
  if (scope.info.my_permission === 'viewer' && !['syncInfo', 'syncLog', 'syncLogs'].includes(act)) throw new Error('writeDenied');
  if (act === 'syncCreate') {
    const name = value('name');
    if (entries.some(e => e.item.name === name)) throw new Error('documentExists');
    selected(rows(await get(scope, root + '/types')).map(t => ({ id: identifier(t.type) })), 'rss');
    const feeds = [...new Set(value('feeds').split(/[,\r\n]/u).map(line => line.trim()).filter(Boolean).map(publicFeed))];
    if (!feeds.length) throw new Error('invalidRequest');
    const data = { knowledge_base_id: scope.kb, name, type: 'rss', config: { type: 'rss', settings: { feed_urls: feeds.join('\n') } },
      sync_schedule: '', status: 'active', sync_mode: 'incremental', conflict_strategy: 'skip', sync_deletions: false };
    return plan(input, entries, '新增公开订阅「' + name + '」至「' + scope.name + '」', feeds, async () => {
      const response = await api.response(root, 'POST', data);
      const result = row(await response.json());
      checkReceipt(response.status === 201 && result.id && result.knowledge_base_id === scope.kb && result.name === name && result.type === 'rss');
      return done('公开订阅已创建，可手动同步。');
    });
  }
  const { id } = selected(entries, value('source'));
  const path = root + '/' + id;
  const ds = row(await get(scope, path));
  const { title } = owned(scope, ds, id);
  const config = row(ds.config ?? {});
  const ids = Array.isArray(config.resource_ids) ? config.resource_ids.map(resource) : [];
  const details = [policy(ds), '已选资源 ' + ids.length + ' 项', ...ids.map(displayId)];
  if (act === 'syncInfo') {
    const configured = row(row(ds.credentials ?? {}).credentials ?? {}).configured;
    return readonlyPlan(title, [...details, '凭据' + (configured ? '已配置' : '未配置'),
      '已同步 ' + Number(ds.total_items_synced ?? 0) + ' 项', ds.last_sync_at ? '上次同步 ' + safe(ds.last_sync_at) : '暂无同步时间']);
  }
  if (act === 'syncLogs') {
    const offset = Number(text(input, 'offset', true));
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('invalidRequest');
    const logs = rows(await get(scope, path + '/logs?limit=50&offset=' + offset));
    return readonlyPlan(title + ' · 同步记录 ' + logs.length + ' 条', logs.map(log => logLine(log, id)));
  }
  if (act === 'syncLog') {
    const logId = identifier(value('log'));
    const log = row(await get(scope, root + '/logs/' + logId));
    if (log.id !== logId) throw new Error('documentChanged');
    return readonlyPlan(title, [logLine(log, id)]);
  }
  if (act === 'syncResources') {
    const parent = text(input, 'parent', true);
    const result = rows(await get(scope, path + '/resources' + (parent ? '?parent_id=' + encodeURIComponent(resource(parent)) : '')));
    return readonlyPlan(title, result.map(item => [item.has_children ? '目录' : '资源', safe(item.name), displayId(resource(item.external_id))].join(' · ')));
  }
  if (act === 'syncAncestors') {
    const resource_ids = lines(input, 'ids').map(resource);
    if (!resource_ids.length) throw new Error('invalidRequest');
    const data = row(await (await api.response(path + '/resource-ancestors', 'POST', { resource_ids })).json());
    if (!Array.isArray(data.ancestors)) throw new Error('invalidResponse');
    return readonlyPlan(title + ' · 上级目录', data.ancestors.map(id => displayId(resource(id))));
  }
  const snapshot = [scope.kb, scope.info.my_permission, ds];
  if (act === 'syncSettings' || act === 'syncRename') {
    const rename = act === 'syncRename';
    // GORM Update 跳过空值，仅 schedule 与同步删除必须显式保留。凭据、游标、配置原文均不传回。
    const data: Row = rename ? { name: value('name'), type: ds.type, status: ds.status,
      sync_schedule: ds.sync_schedule, sync_deletions: ds.sync_deletions } : settings(input);
    if (ds.type === 'rss' && Array.isArray(data.resource_ids)) {
      // 已绑定凭据的 RSS 不允许把未登记的新地址加入资源列表。
      const available = rows(await get(scope, path + '/resources')).map(item => resource(item.external_id));
      if (data.resource_ids.some(id => !available.includes(id))) throw new Error('writeDenied');
    }
    if (rename && entries.some(e => e.item.name === data.name)) throw new Error('documentExists');
    const after = Array.isArray(data.resource_ids) ? data.resource_ids : ids;
    const summary = rename ? '重命名「' + safe(ds.name) + '」为「' + data.name + '」' : '更新「' + safe(ds.name) + '」 · ' + policy({ ...ds, ...data });
    return plan(input, snapshot, summary, [...details, ...(data.resource_ids ? ['替换后资源 ' + after.length + ' 项', ...after] : [])], async () => {
      const response = await api.response(path + (rename ? '' : '/sync-settings'), rename ? 'PUT' : 'PATCH', data);
      const result = row(await response.json());
      checkReceipt(result.id === id && result.knowledge_base_id === scope.kb && result.type === ds.type);
      for (const key of rename ? ['name'] : Object.keys(data)) {
        checkReceipt(key === 'resource_ids' ? JSON.stringify(row(result.config).resource_ids) === JSON.stringify(after) : result[key] === data[key]);
      }
      return done(rename ? '数据源已重命名。' : '同步设置已保存。');
    });
  }
  const controls = new Map([['syncPause', ['pause', 'paused', '暂停定时同步']], ['syncResume', ['resume', 'active', '恢复定时同步']],
    ['syncRun', ['sync', '', '立即同步']], ['syncDelete', ['', '', '删除数据源']], ['syncValidate', ['validate', 'connected', '校验连接']]]);
  const control = controls.get(act);
  if (!control) throw new Error('unsupportedAction');
  const [route, expected, name] = control;
  return plan(input, snapshot, name + '「' + safe(ds.name) + '」 · ' + id, details, async () => {
    if (!route) {
      checkReceipt((await api.response(path, 'DELETE')).status === 204);
      return done('已删除数据源。');
    }
    const body = row(await (await api.response(path + '/' + route, 'POST', {})).json());
    if (route === 'sync') {
      checkReceipt(body.data_source_id === id && typeof body.id === 'string' && body.id && ['pending', 'running'].includes(String(body.status)));
      return { status: 'processing', message: '已提交同步。请稍后查看同步记录。', details: ['同步编号 ' + identifier(body.id)] };
    }
    checkReceipt(body.status === expected);
    return done(name + '成功。');
  });
}
