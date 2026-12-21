// OLUME 修改自 Cindy v0.1.192 scripts/lifecycle.e2e.mjs。只允许实验目录和当前进程拥有的回收通道。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { RemoteDaemonServer } from '../../remote-daemon/src/edge/daemonServer.js';
import { settingsDirectory, taskDirectory } from './test-support/control-scope.js';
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
  await assert.rejects(controlRequest(box.control, endpoint, '/control/isolated-task', settings, 5000,
    { origin: endpoint.baseUrl }), /403/);
  await assert.rejects(controlRequest(box.control, endpoint, '/control/stop', { instanceId: first.instanceId }, 5000,
    { cookie: 'synthetic' }), /403/);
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
  const api = await box.openSession();
  const replacement = randomUUID();
  const cleanup = publishHostEndpoint(box.control, first.baseUrl, replacement, process.pid);
  await assert.rejects(api.request('/api/profile', {}), /身份已更换/);
  await assert.rejects(api.invoke('local-db:sessions:startup-auto-resume-summary', []), /身份已更换/);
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

// Cindy v0.1.198 server.test.mjs、ipc-route.test.mjs。经真实套接字验证身份与恢复声明。
test('独立 Host 只在本代客户端声明接续后恢复，旧实例与未授权请求不能修改资料', { timeout: 30_000 }, async t => {
  const box = fixture(t);
  const first = await box.attach();
  const id = randomUUID();
  await box.request('start', id);
  await box.stop();
  const host = await box.attach(undefined, false);
  const path = '/control/attachment';
  const attach = (capabilities: unknown) => controlRequest(box.control, host, path, { capabilities });
  const inspect = () => box.request('list');
  const capabilities = ['startup-resume-v1'];
  for (const invalid of [undefined, 'startup-resume-v1', ['other']]) {
    const reply = await attach(invalid);
    assert.deepEqual(reply.capabilities, capabilities);
    assert.equal(reply.instanceId, host.instanceId);
    assert.equal(reply.ready, true);
    assert.equal(reply.remoteReady, false);
  }
  const unpinned = { ...host, instanceId: undefined };
  const denied = await fetch(host.baseUrl + path, { method: 'POST' });
  assert.equal(denied.status, 401);
  await denied.body?.cancel();
  await assert.rejects(controlRequest(box.control, unpinned, path, { capabilities }), /428/);
  await assert.rejects(controlRequest(box.control, { ...host, instanceId: first.instanceId }, path, { capabilities }), /409/);
  await assert.rejects(controlRequest(box.control, host, path, { capabilities }, 5000, { origin: host.baseUrl }), /403/);
  assert.deepEqual(await inspect(), { type: 'tasks', tasks: [], pendingContinuations: 1 });
  await attach(capabilities);
  await attach(capabilities);
  assert.deepEqual((await inspect()).tasks?.map(row => row.taskId), [id]);
  assert.equal((await box.request('collect', id)).type, 'completed');
});

// 由 v0.1.198 hostIpcRegistry.ts 原函数与 makerInputEdit.ts、sessionReads.ts 原描述计算。
const UPSTREAM_ENTRIES = [
  { channel: 'local-db:sessions:startup-auto-resume-summary', fingerprint: '9e59c7636b620903' },
  { channel: 'maker:input:merge', fingerprint: '0b89779e2064ab20' },
  { channel: 'maker:input:move', fingerprint: '374a146428591219' },
];

// 适配 ipc-route.test.mjs:199、289 和 sessions.test.mjs:174；不以双方共用的本地指纹替代上游合同。
test('本机协议先验实例、合同、身份和参数，队列未获准时不变更，重启后旧客户端失效', { timeout: 30_000 }, async t => {
  const box = fixture(t);
  const host = await box.attach();
  const client = await box.openSession();
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    controlRequest(box.control, host, path, body, 5000, headers);
  const manifest = '/control/ipc-manifest';
  const { dataOwnerId, ownerGeneration } = await post('/api/auth/state', {});
  const owner = { dataOwnerId, ownerGeneration };
  const other = { ...owner, ownerGeneration: ownerGeneration + 1 };
  await assert.rejects(post(manifest, {}, { cookie: 'synthetic' }), /403/);
  await assert.rejects(controlRequest(box.control, { ...host, instanceId: undefined }, manifest, {}), /428/);
  const offered = await post(manifest, {});
  assert.equal(offered.instanceId, host.instanceId);
  assert.equal(offered.protocol, 1);
  assert.deepEqual(offered.entries, UPSTREAM_ENTRIES);
  const sessionId = randomUUID();
  const create = { id: sessionId, title: '本机校验', workspaceKind: 'dialogue', agentKind: 'claude-code', model: 'fixture' };
  await assert.rejects(client.request('/api/sessions/create', { ...create, remoteHostId: 'remote' }), /400/);
  await client.request('/api/sessions/create', create);
  // v0.1.198 hostChannelContract 的无参读操作经 desktop host-delegation 发送 JSON null。
  for (const name of ['list', 'interrupted-pending', 'interrupted-candidates']) {
    await t.test('无参会话查询支持 null 并核对身份 ' + name, async () => {
      const route = '/api/sessions/' + name;
      assert.deepEqual(await client.request(route, null), await client.request(route, {}));
      await assert.rejects(post(route, null), /409.*owner_scope_changed/);
      await assert.rejects(post(route, null, {
        'x-cindy-host-owner': owner.dataOwnerId,
        'x-cindy-host-owner-generation': String(other.ownerGeneration),
      }), /409.*owner_scope_changed/);
      await assert.rejects(client.request(route, []), /400.*invalid_request/);
    });
  }
  await t.test('写入和其他查询仍拒绝 null', async () => {
    await assert.rejects(client.request('/api/settings/appearance/reset', null), /400.*invalid_request/);
    await assert.rejects(client.request('/api/profile', null), /400.*invalid_request/);
  });
  const read = (stamp: typeof owner) => client.request('/api/sessions/get', { sessionId, owner: stamp });
  await assert.rejects(read(other), /409/);
  assert.deepEqual(await read(owner), { owner, session: await client.request('/api/sessions/get', { sessionId }) });
  const input = (name: string, params = {}) => client.request('/api/input/' + name, { sessionId, ...params });
  for (const clientId of ['a', 'b', 'c']) await input('enqueue', { item: { clientId, text: clientId } });
  const original = await input('projection');
  const path = '/api/ipc/maker%3Ainput%3Amove';
  const args = [sessionId, 'c', 0];
  const contract = { 'x-cindy-ipc-contract': UPSTREAM_ENTRIES[2]!.fingerprint };
  await assert.rejects(post('/api/ipc/%', { args, owner }), /404.*channel_unknown/);
  await assert.rejects(post('/api/ipc/maker%3Anope', { args, owner }), /404.*channel_unknown/);
  await assert.rejects(post(path, { args, owner }), /409.*contract_mismatch/);
  await assert.rejects(post(path, { args }, contract), /400/);
  await assert.rejects(post(path, { args, owner: other }, contract), /409.*owner_scope_changed/);
  await assert.rejects(post(path, { args: [...args, { beforeClientId: 'b' }], owner }, contract), /400/);
  await assert.rejects(post('/api/input/remove', { sessionId, clientId: 'a' }), /409/);
  await assert.rejects(client.request('/api/settings/appearance/reset', []), /400/);
  await assert.rejects(client.request('/api/settings/appearance/set', { patch: { uiSize: 16 }, owner: other }), /400/);
  await assert.rejects(input('set-hold', { options: { releaseClientId: 'b' } }), /400/);
  await assert.rejects(input('move', { targetIndex: 1, clientId: 'c', options: { expectedClearBoundaryMs: 10 } }), /400/);
  await assert.rejects(input('resume'), /404/);
  assert.deepEqual(await input('projection'), original);
  await input('move', { targetIndex: 0, clientId: 'c', opts: { beforeClientId: 'b', expectedClearBoundaryMs: null } });
  await input('update-text', { clientId: 'b', newText: '改写' });
  await input('remove', { clientId: 'a' });
  await input('set-hold', { clientId: 'b' });
  await assert.rejects(input('set-hold', { clientId: null, releaseClientId: 'c' }), /400/);
  await box.restart();
  await assert.rejects(client.request('/api/profile', {}), /身份已更换/);
  const next = await box.openSession();
  assert.deepEqual(await next.request('/api/input/projection', { sessionId }), {
    sessionId, queuePaused: true, turnInProgress: false,
    pendingQueue: [{ clientId: 'c', text: 'c' }, { clientId: 'b', text: '改写', held: true }],
  });
});

// 同一份队列通过两个真实入口读取。daemon 继续沿用既有权限，不继承本机新增的编辑能力。
test('守护进程桥不接受本机专用操作，已授权本机编辑结果可由桥接客户端重读', { timeout: 20_000 }, async t => {
  const box = createDetachedSandbox();
  const daemon = new RemoteDaemonServer({ rootDir: taskDirectory(dirname(box.control)) });
  t.after(async () => {
    try { await box.disconnect(); } finally {
      try { await daemon.close(); } finally { await box.dispose(); }
    }
  });
  const { instanceId } = await daemon.start();
  const host = await box.attach(instanceId);
  assert.equal(host.pid, daemon.upstreamPid);
  const client = await box.openSession();
  const id = randomUUID();
  await client.request('/api/sessions/create', {
    id, title: '本机合成队列', workspaceKind: 'dialogue', agentKind: 'claude-code', model: 'fixture',
  });
  const invoke = (name: string, ...args: unknown[]) =>
    daemon.routeInboundInvoke('isolated-cli', 'maker:input:' + name, [id, ...args]);
  const first = await invoke('enqueue', { clientId: 'a', text: '甲' });
  assert.deepEqual(await client.request('/api/input/projection', { sessionId: id }), first);
  await invoke('enqueue', { clientId: 'b', text: '乙' });
  const before = await invoke('get-projection');
  await assert.rejects(invoke('move', 'b', 0), /本机控制端/);
  await assert.rejects(invoke('merge', ['a', 'b']), /FORBIDDEN/);
  await assert.rejects(invoke('remove', 'a', { expectedClearBoundaryMs: null }), /本机控制端/);
  assert.deepEqual(await invoke('get-projection'), before);
  const merged = await client.invoke('maker:input:merge', [id, ['a', 'b']]);
  assert.deepEqual(await invoke('get-projection'), merged);
});
