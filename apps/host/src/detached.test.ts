// OLUME 修改自 Cindy v0.1.192 scripts/lifecycle.e2e.mjs。只允许实验目录和当前进程拥有的回收通道。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { settingsDirectory } from './test-support/control-scope.js';
import { test as nodeTest, type TestContext } from 'node:test';
import { controlRequest, publishHostEndpoint, readHostEndpoint, readHostProcessStatus, requestHostStop } from './control.mjs';
import { createDetachedSandbox } from './test-support/detached.js';

const test = process.platform === 'win32' ? nodeTest.skip : nodeTest;
function fixture(t: TestContext) {
  const box = createDetachedSandbox();
  t.after(() => box.dispose());
  return box;
}

test('短命启动器退出后新启动器复用原进程，任务可跨启动器领取，受控停止后撤销端点', { timeout: 25_000 }, async t => {
  const box = fixture(t);
  const first = await box.attach();
  assert.equal(first.started, true);
  const id = randomUUID();
  assert.equal((await box.request('start', id)).type, 'running');
  const second = await box.attach();
  assert.equal(second.started, false);
  assert.equal(second.pid, first.pid);
  assert.equal(second.instanceId, first.instanceId);
  assert.equal((await box.request('collect', id)).result?.messageCount, 2);
  await box.stop();
  assert.equal(readHostEndpoint(box.control), null);
  assert.deepEqual(await requestHostStop(box.control), { stopping: false, running: false });
  const next = await box.attach();
  assert.notEqual(next.instanceId, first.instanceId);
  assert.deepEqual((await box.request('list')).tasks, []);
});

test('仅本机授权实例可受控停止，意外失去验收连接后再次启动可恢复未完成任务', { timeout: 25_000 }, async t => {
  const box = fixture(t);
  const first = await box.attach();
  const endpoint = readHostEndpoint(box.control);
  assert.equal(endpoint.baseUrl, new URL(endpoint.baseUrl).origin);
  assert.equal(new URL(endpoint.baseUrl).hostname, '127.0.0.1');
  const url = endpoint.baseUrl;
  const health = await fetch(url + '/health');
  assert.deepEqual(await health.json(), { status: 'ok', service: 'olume-host' });
  const origin = await fetch(url + '/health', { headers: { origin: 'https://example.invalid' } });
  assert.equal(origin.status, 403);
  await origin.body?.cancel();
  const denied = await fetch(url + '/control/stop', { method: 'POST' });
  assert.equal(denied.status, 401);
  await denied.body?.cancel();
  await assert.rejects(controlRequest(box.control, endpoint, '/control/stop', { instanceId: randomUUID() }), /409/);
  await assert.rejects(controlRequest(box.control, endpoint, '/control/isolated-task', { type: 'switch' }), /400/);
  const old = await readHostProcessStatus(box.control);
  assert.equal(old.running, true);
  assert.ok('runtime' in old && old.runtime?.stamp);
  const input = { action: 'set', section: 'autoResume', value: false };
  const settings = { type: 'settings', input, stamp: old.runtime.stamp };
  await assert.rejects(controlRequest(box.control, endpoint, '/control/isolated-task', { ...settings, extra: 1 }), /400/);
  await assert.rejects(box.local('input-hold', ['missing', null, {}]), /400/);
  const id = randomUUID();
  assert.equal((await box.request('start', id)).type, 'running');
  await box.disconnect();
  assert.equal(readHostEndpoint(box.control), null);
  const next = await box.attach();
  assert.notEqual(next.instanceId, first.instanceId);
  await assert.rejects(controlRequest(box.control, next, '/control/isolated-task', settings), /400/);
  assert.deepEqual(await box.local('settings', { action: 'get', section: 'autoResume' }), { enabled: true });
  assert.equal((await box.request('list')).tasks?.[0]?.taskId, id);
  assert.equal((await box.request('cancel', id)).type, 'cancelled');
  await box.stop();
});

test('控制文件被替换后拒绝启动，也不写入替代文件', { timeout: 12_000 }, async t => {
  const box = fixture(t);
  const file = join(box.control, 'host-background.log');
  fs.renameSync(file, file + '.original');
  fs.writeFileSync(file, 'unchanged', { mode: 0o600 });
  await assert.rejects(box.attach());
  assert.equal(fs.readFileSync(file, 'utf8'), 'unchanged');
  assert.equal(readHostEndpoint(box.control), null);
});

test('多个启动器依次核验同一实例，服务被杀后清除本代记录并重启', { timeout: 25_000 }, async t => {
  const box = fixture(t);
  const [first, second, third] = await Promise.all([box.attach(), box.attach(), box.attach()]);
  assert.deepEqual([first.started, second.started, third.started], [true, false, false]);
  assert.equal(first.instanceId, second.instanceId);
  assert.equal(first.instanceId, third.instanceId);
  const id = randomUUID();
  assert.equal((await box.request('start', id)).type, 'running');
  process.kill(first.pid, 'SIGKILL');
  await box.waitForExit();
  const next = await box.attach();
  assert.notEqual(next.instanceId, first.instanceId);
  assert.equal((await box.request('list')).tasks?.[0]?.taskId, id);
  assert.equal((await box.request('collect', id)).type, 'completed');
  process.kill(next.pid, 'SIGTERM');
  await box.waitForExit();
  assert.equal(readHostEndpoint(box.control), null);
  assert.equal((await box.attach()).started, true);
  await box.stop();
});

test('登记被替换后不向替代实例发请求，原进程退出也保留新登记', { timeout: 15_000 }, async t => {
  const box = fixture(t);
  const first = await box.attach();
  const replacement = randomUUID();
  const cleanup = publishHostEndpoint(box.control, first.baseUrl, replacement, process.pid);
  await assert.rejects(box.attach(), /身份已更换/);
  await assert.rejects(box.stop(), /身份已更换/);
  await assert.rejects(box.restart(randomUUID()), /身份已更换/);
  await box.disconnect();
  assert.equal(readHostEndpoint(box.control).instanceId, replacement);
  cleanup();
});

test('控制端接手后被杀的 Host 重新启动仍禁写，交回时重读其他写入端保存的值', { timeout: 25_000 }, async t => {
  const box = fixture(t);
  const directory = settingsDirectory(dirname(box.control));
  const file = join(directory, 'appearance-settings.json');
  const first = await box.attach();
  const patch = { action: 'set', section: 'appearance', value: { motion: 0 } };
  await box.local('settings', patch);
  assert.deepEqual(await box.local('settings', { action: 'pause' }), { writable: false });
  process.kill(first.pid, 'SIGKILL');
  await box.waitForExit();
  fs.writeFileSync(file, '{"uiSize":18}');
  await box.attach();
  await assert.rejects(box.local('settings', patch), /400/);
  assert.deepEqual(await box.local('settings', { action: 'resume' }), { writable: true });
  await box.local('settings', patch);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { uiSize: 18, motion: 0 });
  await box.stop();
  fs.renameSync(directory, directory + '.old');
  fs.mkdirSync(directory);
  await assert.rejects(box.attach());
  assert.deepEqual(fs.readdirSync(directory), []);
});
