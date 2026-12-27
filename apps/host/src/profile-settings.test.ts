// Copyright 2026 XD Inc. Apache-2.0. 改自 v0.1.198 profile-settings.test.mjs 和 wave4-media-appearance.test.ts。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as nodeTest, type TestContext } from 'node:test';
import { normalizeAppearanceSettings } from '../../desktop/src/shared/appearanceSettings.js';
import { createDefaultLayout } from '../../desktop/src/shared/layoutTree.js';
import { createProfileSettings } from './profile-settings.js';

const test = process.platform === 'win32' ? nodeTest.skip : nodeTest;
const noop = () => {};
function profile(t: TestContext) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-host-settings-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'settings');
  fs.mkdirSync(root, { mode: 0o700 });
  const settings = createProfileSettings(root, noop, process.pid);
  return {
    home, root, file: path.join(root, 'appearance-settings.json'), settings,
    patch: (value: object, check = noop) => settings.handle({ action: 'set', section: 'appearance', value }, check),
  };
}

test('Host 合并已有桌面字段，保留未知偏好，过滤只读字段，全量复位仅删除外观文件', async t => {
  const { settings, file, patch, root } = profile(t);
  fs.writeFileSync(file, JSON.stringify({ uiSize: 18, wallpaperId: 'olume-business', future: { key: 1 } }));
  const result = await patch({ motion: 0, customWallpaperUrl: 'untrusted', customizedKeys: ['motion'] });
  assert.ok('motion' in result && result.motion === 0 && result.uiSize === 18 && result.customWallpaperUrl === '');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(stored, { uiSize: 18, wallpaperId: 'olume-business', future: { key: 1 }, motion: 0 });
  assert.equal(normalizeAppearanceSettings(stored).wallpaperId, 'olume-business');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await settings.handle({ action: 'set', section: 'autoResume', value: false }, noop);
  await settings.handle({ action: 'reset', section: 'appearance' }, noop);
  assert.deepEqual(fs.readdirSync(root), ['interrupted-turn-auto-resume-settings.json']);
  assert.equal(settings.autoResume(), false);
});

test('提交前身份变化、并发复位和磁盘写失败均不覆盖原值或留下临时文件，后续可重试', async t => {
  const { file, root, patch } = profile(t);
  const saved = JSON.stringify({ uiSize: 18 });
  fs.writeFileSync(file, saved);
  const staged = () => fs.readdirSync(root).some(name => name.endsWith('.tmp'));
  await assert.rejects(patch({ motion: 0 }, () => {
    if (staged()) throw new Error('写入方已改变');
  }), /写入方已改变/);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  assert.equal(staged(), false);
  await assert.rejects(patch({ motion: 0 }, () => {
    if (staged()) fs.unlinkSync(file);
  }), { code: 'PRECONDITION_FAILED' });
  assert.deepEqual(fs.readdirSync(root), []);
  fs.writeFileSync(file, saved);
  const fault = t.mock.method(fs, 'fsyncSync', () => { throw new Error('磁盘已满'); });
  await assert.rejects(patch({ motion: 0 }), /磁盘已满/);
  fault.mock.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  assert.equal(staged(), false);
  await patch({ motion: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { motion: 0, uiSize: 18 });
});

test('交接记录损坏或不属于当前控制端时拒绝恢复，写入不能绕过交接记录', async t => {
  const { root, settings, patch } = profile(t);
  const file = path.join(root, 'host-settings-handover.json');
  for (const data of ['{', JSON.stringify({ version: 1, pid: process.pid + 1 })]) {
    fs.writeFileSync(file, data);
    assert.throws(() => settings.restore(), { code: 'PRECONDITION_FAILED' });
    await assert.rejects(patch({ motion: 0 }), { code: 'PRECONDITION_FAILED' });
    assert.equal(fs.readFileSync(file, 'utf8'), data);
  }
});

test('交接时拒绝写入，重新读取失败保持暂停，修复后从新内容合并', async t => {
  const { settings, root, file, patch } = profile(t);
  await patch({ uiSize: 17 });
  await settings.handle({ action: 'pause' }, noop);
  const replacement = createProfileSettings(root, noop, process.pid);
  replacement.restore();
  const write = () => replacement.handle({ action: 'set', section: 'appearance', value: { motion: 0 } }, noop);
  await assert.rejects(write(), { code: 'PRECONDITION_FAILED' });
  fs.writeFileSync(file, '{');
  assert.deepEqual(await replacement.handle({ action: 'resume' }, noop), { writable: false });
  await assert.rejects(write(), { code: 'PRECONDITION_FAILED' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  fs.writeFileSync(file, '{"uiSize":20}');
  assert.deepEqual(await replacement.handle({ action: 'resume' }, noop), { writable: true });
  await write();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { uiSize: 20, motion: 0 });
});

test('设置文件、目录更换与超限内容不能被跟随或改写', async t => {
  const { home, root, file, patch, settings } = profile(t);
  const original = path.join(home, 'original');
  fs.writeFileSync(original, '{"uiSize":20}');
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(original, file);
    await assert.rejects(patch({ motion: 0 }));
    fs.unlinkSync(file);
    assert.equal(fs.readFileSync(original, 'utf8'), '{"uiSize":20}');
  }
  for (const invalid of ['{', 'null', '[]', ' '.repeat(16 * 1024) + '{}']) {
    fs.writeFileSync(file, invalid);
    await assert.rejects(patch({ motion: 0 }));
    await assert.rejects(settings.handle({ action: 'reset', section: 'appearance' }, noop));
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  }
  fs.renameSync(root, root + '-retired');
  fs.mkdirSync(root);
  await assert.rejects(patch({ uiSize: 19 }));
  assert.deepEqual(fs.readdirSync(root), []);
});

test('包含大块扩展字段的合法布局和自动恢复偏好可跨实例保存', async t => {
  const { root, settings } = profile(t);
  const layout = { ...createDefaultLayout(), extension: 'x'.repeat(257 * 1024) };
  const file = path.join(root, 'interrupted-turn-auto-resume-settings.json');
  const extension = 'x'.repeat(4097);
  fs.writeFileSync(file, JSON.stringify({ enabled: true, extension }));
  await settings.handle({ action: 'set', section: 'layout', value: layout }, noop);
  const replacement = createProfileSettings(root, noop, process.pid);
  replacement.restore();
  assert.deepEqual(await replacement.handle({ action: 'get', section: 'layout' }, noop), layout);
  assert.equal(replacement.autoResume(), true);
  await replacement.handle({ action: 'set', section: 'autoResume', value: false }, noop);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: false, extension });
});

test('自动恢复设置损坏时保留原文件，禁用自动执行，不影响手动管理', async t => {
  const { settings, root } = profile(t);
  const file = path.join(root, 'interrupted-turn-auto-resume-settings.json');
  for (const invalid of ['{"enabled":"false"}', '[true]', '{', '{}']) {
    fs.writeFileSync(file, invalid);
    assert.equal(settings.autoResume(), false);
    await assert.rejects(settings.handle({ action: 'set', section: 'autoResume', value: true }, noop));
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  }
});

// v198 service.test.mjs 的设置写入拒绝矩阵。原 CLI 只测单域写入，未覆盖正式路由、
// 交接中的只读快照及旧身份请求。这里用临时目录经公开路由验证，属于 Host 行为测试。
test('设置交接期间可重读配置，所有写入口均拒绝修改，归还后合并最新值', async t => {
  const { settings, file, root } = profile(t);
  const route = (pathname: string, body = {}) => settings.route(pathname, body, noop);
  const layout = createDefaultLayout();
  assert.ok(layout.content.type === 'split');
  layout.content.direction = 'column';
  await route('/api/settings/layout/set', { layout });
  await route('/api/settings/appearance/set', { patch: { uiSize: 18 } });
  const before = await route('/api/profile');
  const sidebar = { pinnedOrder: [], hiddenProjectKeys: [], hiddenMainViewGhostIds: [] };
  const appShortcuts = { overrides: {}, platform: process.platform };
  assert.deepEqual(before, {
    appearance: await settings.handle({ action: 'get', section: 'appearance' }, noop), layout, sidebar, appShortcuts,
  });

  await settings.handle({ action: 'pause' }, noop);
  for (const pathname of [
    '/api/settings/appearance/set', '/api/settings/appearance/reset',
    '/api/settings/layout/set', '/api/settings/layout/reset',
    '/api/settings/sidebar/set', '/api/settings/shortcuts/set',
  ]) {
    await assert.rejects(route(pathname), { code: 'PRECONDITION_FAILED' }, pathname);
  }
  assert.deepEqual(await route('/api/profile'), before);
  fs.writeFileSync(file, '{"uiSize":20}');
  const observed = await route('/api/profile');
  assert.ok('appearance' in observed && 'uiSize' in observed.appearance);
  assert.equal(observed.appearance.uiSize, 20);
  await settings.handle({ action: 'resume' }, noop);
  const after = await route('/api/settings/appearance/set', { motion: 0 });
  assert.ok('uiSize' in after);
  assert.deepEqual([after.uiSize, after.motion], [20, 0]);
  assert.deepEqual(await route('/api/settings/layout/set', layout), layout);

  const restarted = createProfileSettings(root, noop, process.pid);
  restarted.restore();
  assert.deepEqual(await restarted.route('/api/profile', {}, noop), { appearance: after, layout, sidebar, appShortcuts });
  await route('/api/settings/appearance/reset');
  assert.deepEqual(await route('/api/settings/layout/reset'), createDefaultLayout());
  assert.deepEqual(fs.readdirSync(root), []);
});

// v0.1.206 sidebar-settings-change.test.ts。隔离 Host 通过现有交接协议串行读取后再发布。
test('侧边栏逐项合并桌面最新改动，重启复读，拒绝整份回写、旧账号及过期提交', async t => {
  const { settings, root } = profile(t);
  const file = path.join(root, 'sidebar-settings.json');
  const url = '/api/settings/sidebar/set';
  const dataOwnerId = 'user-1';
  const pin = { op: 'pinnedOrder', dataOwnerId, mutation: { kind: 'promote', entryId: 'local:/work/pinned' } };
  const write = (body: Record<string, unknown>, check = noop) => settings.route(url, body, check, dataOwnerId);
  await settings.handle({ action: 'pause' }, noop);
  fs.writeFileSync(file, JSON.stringify({ hiddenProjectKeys: ['local:/work/alpha'], future: ['preserve'] }));
  await assert.rejects(write(pin), { code: 'PRECONDITION_FAILED' });
  await settings.handle({ action: 'resume' }, noop);
  await write({ value: pin });
  await write({ op: 'mainViewHidden', dataOwnerId, ghostId: 'fixture-ghost', hidden: true });
  const saved = await write({ op: 'projectHidden', dataOwnerId, projectKey: '/work/beta', hidden: true });
  assert.deepEqual(saved, {
    pinnedOrder: [pin.mutation.entryId], hiddenProjectKeys: ['local:/work/alpha', 'local:/work/beta'],
    hiddenMainViewGhostIds: ['fixture-ghost'],
  });
  const before = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(before), { ...saved, future: ['preserve'] });
  await assert.rejects(write({ ...saved, dataOwnerId }), { code: 'INVALID_PARAMS' });
  await assert.rejects(write({ ...pin, dataOwnerId: 'user-2' }), { code: 'PRECONDITION_FAILED' });
  await assert.rejects(write({ ...pin, mutation: { kind: 'reorder', baseOrder: [], order: ['same', 'same'] } }),
    { code: 'INVALID_PARAMS' });
  await assert.rejects(write({ value: pin, hidden: true }), { code: 'INVALID_PARAMS' });
  await assert.rejects(settings.handle({ action: 'reset', section: 'sidebar' }, noop), { code: 'INVALID_PARAMS' });
  await assert.rejects(write({ op: 'mainViewHidden', dataOwnerId, ghostId: 'fixture-ghost', hidden: false }, () => {
    if (fs.readdirSync(root).some(name => name.endsWith('.tmp'))) throw new Error('切换账号');
  }), /切换账号/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(root), ['sidebar-settings.json']);
  const restart = createProfileSettings(root, noop, process.pid);
  restart.restore();
  assert.deepEqual(await restart.handle({ action: 'get', section: 'sidebar' }, noop), saved);
});

test('拖动排序期间保留新置顶项并尊重已移除项，显式清空后旧快照不能复活', async t => {
  const { settings } = profile(t);
  const set = (mutation: object) => settings.route('/api/settings/sidebar/set',
    { op: 'pinnedOrder', dataOwnerId: 'owner', mutation }, noop, 'owner');
  const legacy = { kind: 'migrate-legacy', order: ['a', 'b', 'c'] };
  await set(legacy);
  await set({ kind: 'promote', entryId: 'd' });
  await set({ kind: 'remove', entryId: 'b' });
  const result = await set({ kind: 'reorder', baseOrder: legacy.order, order: ['c', 'b', 'a'] });
  assert.ok('pinnedOrder' in result);
  assert.deepEqual(result.pinnedOrder, ['d', 'c', 'a']);
  await set({ kind: 'reorder', baseOrder: result.pinnedOrder, order: [] });
  const replay = await set(legacy);
  assert.ok('pinnedOrder' in replay);
  assert.deepEqual(replay.pinnedOrder, []);
});

// v0.1.206 app-shortcuts-file.test.ts。裸映射、桌面 v1 文件及平台冲突共用桌面共享定义。
test('快捷键首次修改时迁移旧映射，保留其他键位，冲突和整份覆盖均不写入', async t => {
  const { settings, root } = profile(t);
  const file = path.join(root, 'app-shortcuts.v1.json');
  const set = (body: Record<string, unknown>) => settings.route('/api/settings/shortcuts/set', body, noop);
  const platform = process.platform;
  const combo = { code: 'KeyK', meta: platform === 'darwin', ctrl: platform !== 'darwin', alt: true, shift: false };
  const prior = { 'toggle-sidebar': null };
  fs.writeFileSync(file, JSON.stringify(prior));
  const before = await settings.route('/api/profile', {}, noop);
  assert.ok('appShortcuts' in before);
  assert.deepEqual(before.appShortcuts, { overrides: prior, platform });
  // 上游用 rename-task，当前桌面定义尚未包含该指令，这里验证双方都支持的应用快捷键。
  const result = await set({ overrides: { op: 'set', id: 'toggle-inbox', combo } });
  const overrides = { ...prior, 'toggle-inbox': combo };
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { overrides, platform });
  const saved = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(saved), { version: 1, overrides });
  await assert.rejects(set({ op: 'set', id: 'toggle-sidebar', combo }), { code: 'INVALID_PARAMS' });
  await assert.rejects(set({ op: 'set', id: 'toggle-inbox', combo: {} }), { code: 'INVALID_PARAMS' });
  await assert.rejects(set({ overrides }), { code: 'INVALID_PARAMS' });
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  assert.deepEqual(await set({ op: 'clear', id: 'toggle-inbox' }), { overrides: prior, platform });
  assert.deepEqual(await set({ op: 'reset' }), { overrides: {}, platform });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, overrides: {} });
});

test('快捷键只编辑当前桌面支持的指令，未知键位保留原值', async t => {
  const { settings, root } = profile(t);
  const file = path.join(root, 'app-shortcuts.v1.json');
  const preserved = { version: 1, overrides: { 'future-action': null }, extra: [1] };
  fs.writeFileSync(file, JSON.stringify(preserved));
  const set = (op: Record<string, unknown>) => settings.route('/api/settings/shortcuts/set', op, noop);
  await assert.rejects(set({ op: 'set', id: 'future-action', combo: null }), { code: 'INVALID_PARAMS' });
  await set({ op: 'set', id: 'toggle-sidebar', combo: null });
  await set({ op: 'reset' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), preserved);
});

test('不重写未知快捷键文件版本，其他设置仍可单独使用', async t => {
  const { settings, root } = profile(t);
  const file = path.join(root, 'app-shortcuts.v1.json');
  const future = '{"version":2,"overrides":{"future":null}}';
  fs.writeFileSync(file, future);
  await assert.rejects(settings.route('/api/settings/shortcuts/set', { op: 'reset' }, noop), { code: 'PRECONDITION_FAILED' });
  assert.equal(fs.readFileSync(file, 'utf8'), future);
  assert.deepEqual(await settings.handle({ action: 'get', section: 'sidebar' }, noop),
    { pinnedOrder: [], hiddenProjectKeys: [], hiddenMainViewGhostIds: [] });
});

test('设置路由不暴露交接、账号或其他设置，拒绝过期身份与含歧义的复位', async t => {
  const { settings, patch, file } = profile(t);
  await patch({ uiSize: 18 });
  const stale = () => { throw new Error('旧身份'); };
  await assert.rejects(settings.route('/api/profile', {}, stale), /旧身份/);
  await assert.rejects(settings.route('/api/settings/appearance/reset', {}, stale), /旧身份/);
  await assert.rejects(settings.route('/api/settings/appearance/reset', { fields: ['motion'] }, noop),
    { code: 'INVALID_PARAMS' });
  for (const path of ['/api/settings/autoResume/set', '/api/settings/resume', '/api/auth/state']) {
    await assert.rejects(settings.route(path, {}, noop), { code: 'INVALID_PARAMS' });
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { uiSize: 18 });
});
