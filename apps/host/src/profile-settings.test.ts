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
test('设置交接期间可重读外观和布局，四个写入口均拒绝修改，归还后合并最新值', async t => {
  const { settings, file, root } = profile(t);
  const route = (pathname: string, body = {}) => settings.route(pathname, body, noop);
  const layout = createDefaultLayout();
  assert.ok(layout.content.type === 'split');
  layout.content.direction = 'column';
  await route('/api/settings/layout/set', { layout });
  await route('/api/settings/appearance/set', { patch: { uiSize: 18 } });
  const before = await route('/api/profile');
  assert.deepEqual(before, {
    appearance: await settings.handle({ action: 'get', section: 'appearance' }, noop), layout,
  });

  await settings.handle({ action: 'pause' }, noop);
  for (const pathname of [
    '/api/settings/appearance/set', '/api/settings/appearance/reset',
    '/api/settings/layout/set', '/api/settings/layout/reset',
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
  assert.deepEqual(await restarted.route('/api/profile', {}, noop), { appearance: after, layout });
  await route('/api/settings/appearance/reset');
  assert.deepEqual(await route('/api/settings/layout/reset'), createDefaultLayout());
  assert.deepEqual(fs.readdirSync(root), []);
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
