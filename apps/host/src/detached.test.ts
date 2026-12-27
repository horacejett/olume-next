// OLUME 修改自 Cindy v0.1.192 scripts/lifecycle.e2e.mjs。只允许实验目录和当前进程拥有的回收通道。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { lifecycleFiles, lifecycleProfile, lifecycleScope } from './test-support/lifecycle-files.js';
import { RemoteDaemonServer } from '../../remote-daemon/src/edge/daemonServer.js';
import { controlScope, settingsDirectory, taskDirectory } from './test-support/control-scope.js';
import { test as nodeTest, type TestContext } from 'node:test';
import { controlRequest, publishHostEndpoint, readHostEndpoint, readHostProcessStatus, requestHostStop } from './control.mjs';
import { attachDesktopHost } from '../../desktop/src/main/host-delegation.js';
import { readAttachedWindowThemeSnapshot } from '../../desktop/src/main/windowThemeSnapshotCore.js';
import { WINDOW_THEME_FILE } from '../../desktop/src/main/attachedClientDataCore.js';
import { createDetachedSandbox } from './test-support/detached.js';
import { isolatedEnvironment } from './test-support/launch.js';
import { confirmMaintenanceGate } from './maintenance-release.js';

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

test('入口在确认交接前收到 SIGTERM 即撤销握手，不发布端点或占用资料', { timeout: 15_000 }, async t => {
  const box = fixture(t);
  const home = dirname(box.control);
  const observerId = randomUUID();
  const child = fork(new URL('./main.ts', import.meta.url), ['serve'], {
    cwd: home, execArgv: ['--import', import.meta.resolve('tsx')],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'pipe'],
    env: {
      ...isolatedEnvironment(home, lifecycleScope(home), true),
      OLUME_CONTROL_SCOPE: controlScope(home), OLUME_CONTROLLER_PID: String(process.pid), OLUME_OBSERVER_ID: observerId,
    },
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    await exit;
  });
  await confirmMaintenanceGate(child, observerId, 5000);
  assert.equal(child.kill('SIGTERM'), true);
  assert.deepEqual(await exit, [1, null]);
  assert.equal(readHostEndpoint(box.control), null);
  assert.equal((await box.attach()).started, true);
  await box.stop();
});

for (const timeout of [false, true]) {
  test('真实 Host 排空中保留端点，' + (timeout ? '超时报告失败并可重启' : '迟到的请求体不会进入业务'), {
    timeout: 25_000,
  }, async t => {
    const box = fixture(t);
    const first = await box.attach();
    const instanceId = first.instanceId;
    const control = (input: object) => controlRequest(box.control, first, '/control/stop', { instanceId, ...input });
    await assert.rejects(control({ upgrade: true, reason: 'uninstall' }), /400.*stop_intent_conflict/);
    assert.equal((await readHostProcessStatus(box.control)).running, true);
    // 让 Node 先确认收到请求头，保持业务路由等待读完请求体。只使用本次隔离目录的合成令牌。
    const body = JSON.stringify({ type: 'list' });
    const pending = request(first.baseUrl + '/control/isolated-task', {
      method: 'POST', agent: false,
      headers: {
        'x-cindy-host-instance': instanceId,
        authorization: 'Bearer ' + fs.readFileSync(join(box.control, 'host-api-token'), 'utf8').trim(),
        expect: '100-continue', 'content-length': Buffer.byteLength(body),
      },
    });
    t.after(() => { pending.destroy(); });
    pending.on('error', () => {});
    const accepted = once(pending, 'continue');
    pending.flushHeaders();
    await accepted;
    const begin = performance.now();
    assert.deepEqual(await control({ reason: 'upgrade' }), { stopping: true });
    assert.equal(readHostEndpoint(box.control)?.instanceId, instanceId);
    if (!timeout) {
      const reply = once(pending, 'response');
      pending.end(body);
      const [response] = await reply;
      response.resume();
      assert.equal(response.statusCode, 503);
    }
    await box.waitForExit();
    const elapsed = performance.now() - begin;
    const log = fs.readFileSync(join(box.control, 'host-background.log'), 'utf8');
    assert.equal(log.includes('olume-host shutdown failed'), timeout);
    if (timeout) assert.ok(elapsed >= 4_900);
    assert.equal(readHostEndpoint(box.control), null);
    const next = await box.attach();
    assert.notEqual(next.instanceId, instanceId);
    assert.deepEqual((await box.request('list')).tasks, []);
    await box.stop();
  });
}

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
  { channel: 'local-db:sessions:get-many', fingerprint: '5d748fd7239f0922' },
  { channel: 'local-db:sessions:startup-auto-resume-summary', fingerprint: '9e59c7636b620903' },
  { channel: 'maker:input:merge', fingerprint: '0b89779e2064ab20' },
  { channel: 'maker:input:move', fingerprint: '374a146428591219' },
  { channel: 'maker:mcp:custom:list', fingerprint: '2e2a2c25160c3f1e' },
];

// 独立 Host 回归。原用例分别覆盖正常重启和进程终止，未覆盖重启前已持有 MCP 读取权的控制端。
// 同一账号、同一档案重启时，旧实例确认既不能代替新授权，也不能让预览任务重复执行。
test('进程意外退出后重新授权才恢复预览，旧实例的外部工具和启动权限均不继承', {
  timeout: 30_000,
}, async t => {
  const box = fixture(t);
  const channel = 'maker:mcp:custom:list';
  const summary = 'local-db:sessions:startup-auto-resume-summary';
  const policy = { allowMcpSettings: true, allowStartupResume: true };
  const lifetime = new AbortController();
  const first = await box.attach();
  const session = await box.openSession();
  const controller = await attachDesktopHost(session, policy, () => {}, lifetime.signal);
  const confirmation = controller.startupResumeConfirmation;
  assert.ok(confirmation);
  assert.deepEqual(await controller.invoke(channel), { servers: [] });
  const job = randomUUID();
  await box.request('start', job);
  process.kill(first.pid, 'SIGKILL');
  await box.waitForExit();

  const next = await box.attach(undefined, false);
  assert.notEqual(first.instanceId, next.instanceId);
  await assert.rejects(controller.invoke(channel), { code: 'CONNECTION_FAILED' });
  const replacement = await box.openSession();
  await assert.rejects(controlRequest(box.control, { ...next, instanceId: first.instanceId },
    '/api/ipc/' + encodeURIComponent(channel), { args: [], owner: session.owner }, 5000,
    { 'x-cindy-ipc-contract': UPSTREAM_ENTRIES.find(item => item.channel === channel)!.fingerprint }),
  /409.*host_instance_changed/);
  const viewer = await attachDesktopHost(replacement,
    { desktop: true, startupResumeConfirmation: confirmation }, () => {}, lifetime.signal);
  assert.deepEqual(await viewer.invoke(summary), { mode: 'disabled', count: 0 });
  assert.deepEqual(await box.request('list'), { type: 'tasks', tasks: [], pendingContinuations: 1 });
  await assert.rejects(viewer.invoke(channel), { code: 'PERMISSION_DENIED' });

  const active = await attachDesktopHost(replacement, policy, () => {}, lifetime.signal);
  assert.deepEqual(await active.invoke(channel), { servers: [] });
  assert.deepEqual(await active.invoke(summary), { mode: 'resumed', count: 1 });
  assert.deepEqual((await box.request('list')).tasks?.map(row => row.taskId), [job]);
  assert.equal((await box.request('collect', job)).type, 'completed');
  lifetime.abort();
  await assert.rejects(active.invoke(channel), { code: 'CONNECTION_CANCELLED' });
});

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
  const contractFor = (channel: string) => ({
    'x-cindy-ipc-contract': UPSTREAM_ENTRIES.find(item => item.channel === channel)!.fingerprint,
  });
  const batchPath = '/api/ipc/local-db%3Asessions%3Aget-many';
  const batchContract = contractFor('local-db:sessions:get-many');
  await assert.rejects(post(batchPath, { args: [[sessionId]], owner: other }, batchContract), /409.*owner_scope_changed/);
  await assert.rejects(post(batchPath, { args: [[sessionId]], owner, pending: [sessionId] }, batchContract), /400.*INVALID_PARAMS/);
  const input = (name: string, params = {}) => client.request('/api/input/' + name, { sessionId, ...params });
  for (const clientId of ['a', 'b', 'c']) await input('enqueue', { item: { clientId, text: clientId } });
  const original = await input('projection');
  const path = '/api/ipc/maker%3Ainput%3Amove';
  const args = [sessionId, 'c', 0];
  const contract = contractFor('maker:input:move');
  await assert.rejects(post('/api/ipc/%', { args, owner }), /404.*channel_unknown/);
  await assert.rejects(post('/api/ipc/maker%3Anope', { args, owner }), /404.*channel_unknown/);
  await assert.rejects(post(path, { args, owner }), /409.*contract_mismatch/);
  await assert.rejects(post(path, { args }, contract), /400/);
  await assert.rejects(post(path, { args, owner: other }, contract), /409.*owner_scope_changed/);
  await assert.rejects(post(path, { args: [...args, { beforeClientId: 'b' }], owner }, contract), /400/);
  await assert.rejects(post('/api/input/remove', { sessionId, clientId: 'a' }), /409/);
  await assert.rejects(client.request('/api/settings/appearance/reset', []), /400/);
  await assert.rejects(client.request('/api/settings/appearance/set', { patch: { uiSize: 16 }, owner: other }), /400/);
  await t.test('侧边栏单项修改同时核对请求账号、控制管道和当前实例代次', async () => {
    const route = '/api/settings/sidebar/set';
    const pin = { op: 'pinnedOrder', dataOwnerId, mutation: { kind: 'promote', entryId: sessionId } };
    await assert.rejects(post(route, pin, {
      'x-cindy-host-owner': dataOwnerId, 'x-cindy-host-owner-generation': String(other.ownerGeneration),
    }), /409.*owner_scope_changed/);
    await assert.rejects(client.request(route, { ...pin, dataOwnerId: 'other-owner' }), /409/);
    const saved = await box.local('settings', { section: 'sidebar', action: 'set', value: pin });
    assert.deepEqual(saved, { pinnedOrder: [sessionId], hiddenProjectKeys: [], hiddenMainViewGhostIds: [] });
    assert.deepEqual(await client.request(route, { ...pin, mutation: { kind: 'remove', entryId: sessionId } }),
      { pinnedOrder: [], hiddenProjectKeys: [], hiddenMainViewGhostIds: [] });
  });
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

// Copyright 2026 XD Inc. Apache-2.0。适配 v0.1.198 ipc-bindings/batch5g4b3a1-session-reads.test.ts。
test('本机批读按首次出现的顺序返回可见对话和启动时仍待处理的预览', { timeout: 30_000 }, async t => {
  const box = fixture(t);
  await box.attach();
  const client = await box.openSession();
  const channel = 'local-db:sessions:get-many';
  const first = randomUUID();
  const archived = randomUUID();
  for (const id of [first, archived]) {
    await client.request('/api/sessions/create', {
      id, title: '批量读取', workspaceKind: 'dialogue', agentKind: 'claude-code', model: 'fixture',
    });
  }
  await client.request('/api/sessions/update', { sessionId: archived, patch: { status: 'archived' } });
  const read = (id: string) => client.request('/api/sessions/get', { sessionId: id });
  const expected = [await read(archived), await read(first)];
  assert.deepEqual(await client.invoke(channel, [[archived, randomUUID(), first, archived]]), expected);
  assert.deepEqual(await client.invoke(channel, [[]]), []);
  assert.deepEqual(await client.invoke(channel, [Array(32).fill(first)]), [expected[1]]);
  for (const ids of [Array(33).fill(first), [' '], [first, 'not-a-uuid'], ['probe-resident-invalid']]) {
    await assert.rejects(client.invoke(channel, [ids]), /400.*INVALID_PARAMS/);
  }

  const job = randomUUID();
  const preview = 'probe-resident-' + job;
  await box.local('settings', { action: 'set', section: 'autoResume', value: false });
  await box.request('start', job);
  assert.deepEqual(await client.invoke(channel, [[preview]]), []);
  // 等独立 Host 彻底退出，再向同一合成库补入没有访问权限的行。
  await box.stop();
  const excluded = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const db = new Database(lifecycleFiles(lifecycleProfile(dirname(box.control)))[0]!, { fileMustExist: true });
  try {
    db.prepare(`INSERT INTO sessions(id, workspace_kind, source, status, hidden_at, created_at, updated_at) VALUES
      (?, 'dialogue', 'desktop', 'active', 1, 0, 0),
      (?, 'dialogue', 'desktop', 'deleted', NULL, 0, 0),
      (?, 'dialogue', 'shared', 'active', NULL, 0, 0),
      (?, 'project', 'desktop', 'active', NULL, 0, 0)`).run(...excluded);
  } finally {
    db.close();
  }
  const host = await box.attach();
  await assert.rejects(client.invoke(channel, [[first]]), /身份已更换/);
  const next = await box.openSession();
  assert.deepEqual(await next.request('/api/sessions/interrupted-pending', null), [preview]);
  assert.deepEqual(await next.invoke(channel, [[...excluded, first]]), [expected[1]]);
  const rows = await next.invoke(channel, [[archived, preview, first, preview, 'probe-resident-' + randomUUID()]]);
  assert.ok(Array.isArray(rows));
  assert.equal(typeof rows[1]?.createdAt, 'number');
  assert.equal(typeof rows[1]?.updatedAt, 'number');
  const firstRow = rows[2];
  assert.ok(firstRow && typeof firstRow.createdAt === 'number' && typeof firstRow.updatedAt === 'number');
  assert.deepEqual(rows, [expected[0], {
    id: preview, title: '隔离后台预览', status: 'active', createdAt: rows[1].createdAt, updatedAt: rows[1].updatedAt,
  }, expected[1]]);
  await t.test('桌面显式请求时只投影列表、单读和批读所需的会话字段，CLI 保留原摘要', async () => {
    const { dataOwnerId, ownerGeneration } = next.owner;
    const headers = {
      'x-olume-host-session-view': 'desktop',
      'x-cindy-host-owner': dataOwnerId!,
      'x-cindy-host-owner-generation': String(ownerGeneration),
    };
    const list = (body: unknown) => controlRequest(box.control, host, '/api/sessions/list', body, 5000, headers);
    const get = (sessionId: string) => controlRequest(box.control, host, '/api/sessions/get', { sessionId }, 5000, headers);
    // 旧接口仍使用数字超时，不能静默当作默认值。已撤销的调用不应发送清单或业务请求。
    await assert.rejects(next.request('/api/sessions/list', null, -1), { code: 'ERR_OUT_OF_RANGE' });
    await assert.rejects(next.invoke(channel, [[first]], -1), { code: 'ERR_OUT_OF_RANGE' });
    const signal = AbortSignal.abort();
    await assert.rejects(next.request('/api/sessions/list', null, { signal }), { name: 'AbortError' });
    await assert.rejects(next.invoke(channel, [[first]], { signal }), { name: 'AbortError' });
    const plain = await next.request('/api/sessions/get', { sessionId: first });
    assert.deepEqual(await next.request('/api/sessions/list', null), [plain]);
    await assert.rejects(next.request('/api/sessions/list', { status: 'all' }), /400.*INVALID_PARAMS/);
    await assert.rejects(next.request('/api/sessions/list', { options: { fresh: true } }), /400.*INVALID_PARAMS/);
    const active = await get(first);
    assert.deepEqual(active, {
      id: first, title: '批量读取', status: 'active', source: 'desktop', agentKind: 'cc', workspaceKind: 'dialogue',
      createdAt: new Date(firstRow.createdAt).toISOString(), updatedAt: new Date(firstRow.updatedAt).toISOString(),
      activeTurnStartedAt: null, lastTurnEndedAt: null, interruptedTurnStartedAt: null,
      clearedAt: null, pinnedAt: null, archivedAt: null, userSendAt: null, lastActivityAt: null,
    });
    const saved = await get(archived);
    assert.equal(saved.status, 'archived');
    assert.equal(new Date(saved.archivedAt).toISOString(), saved.archivedAt);
    assert.deepEqual(await list({ status: 'active' }), [active]);
    assert.deepEqual(await list({ status: 'archived' }), [saved]);
    const all = await list(null);
    assert.deepEqual(all, await list({ status: 'all', options: { fresh: true } }));
    assert.deepEqual(new Set(all.map((row: { id: string }) => row.id)), new Set([first, archived]));
    assert.deepEqual(await list({ limit: 1 }), all.slice(0, 1));
    for (const options of [{ includePinned: true }, { usageHistory: true }, { ids: [first] }, { before: {} }, { fresh: 1 }]) {
      await assert.rejects(list({ options }), /400.*INVALID_PARAMS/);
    }
    await assert.rejects(list({ status: 'deleted' }), /400.*INVALID_PARAMS/);
    const batch = await controlRequest(box.control, host, '/api/ipc/local-db%3Asessions%3Aget-many',
      { owner: next.owner, args: [[...excluded, first, archived, preview]] }, 5000,
      { 'x-olume-host-session-view': 'desktop', 'x-cindy-ipc-contract': '5d748fd7239f0922' });
    assert.deepEqual(batch.result.slice(0, 2), [active, saved]);
    const desktop = await attachDesktopHost(next, { desktop: true }, () => {}, new AbortController().signal);
    assert.deepEqual(await desktop.invoke('local-db:sessions:list', 20, 'all', { fresh: true }), all);
    assert.deepEqual(await desktop.invoke('local-db:sessions:get', first, desktop.owner), active);
    assert.deepEqual(await desktop.invoke(channel, [...excluded, first, archived, preview]), batch.result);
    await assert.rejects(desktop.invoke('maker:input:move', first, 'x', 0), { code: 'PERMISSION_DENIED' });
    const restored = batch.result[2];
    assert.equal(restored.id, preview);
    assert.equal(typeof restored.activeTurnStartedAt, 'number');
    assert.equal(restored.interruptedTurnStartedAt, restored.activeTurnStartedAt);
    assert.equal(restored.lastTurnEndedAt, null);
  });
  await box.request('cancel', job);
  assert.deepEqual(await next.invoke(channel, [[preview]]), []);
});

test('本机附着只读当前实例的主题，重启后旧接入失效，新接入保留客户端优先级', { timeout: 25_000 }, async t => {
  const box = fixture(t);
  const profile = settingsDirectory(dirname(box.control));
  const hostFile = join(profile, WINDOW_THEME_FILE);
  const lifetime = new AbortController();
  const connect = async () => attachDesktopHost(await box.openSession(), { desktop: true }, () => {}, lifetime.signal);
  await box.attach(undefined, false);
  fs.writeFileSync(hostFile, JSON.stringify({ mode: 'dark' }));
  const desktop = await connect();
  const layout = desktop.clientData;
  if (process.platform === 'linux') {
    assert.equal(layout, null);
    return;
  }
  assert.ok(layout);
  assert.equal(layout.profileDir, profile);
  const local = join(layout.root, WINDOW_THEME_FILE);
  assert.deepEqual(readAttachedWindowThemeSnapshot(layout, false), { mode: 'dark' });
  assert.equal(fs.existsSync(local), false);
  fs.writeFileSync(local, '{');
  assert.deepEqual(readAttachedWindowThemeSnapshot(layout, false), { mode: 'system' });
  fs.writeFileSync(local, JSON.stringify({ mode: 'light' }));
  await box.restart(undefined, false);
  assert.throws(() => desktop.clientData, { code: 'CONNECTION_FAILED' });
  assert.deepEqual(readAttachedWindowThemeSnapshot(layout, false), { mode: 'system' });
  const current = (await connect()).clientData;
  assert.deepEqual(readAttachedWindowThemeSnapshot(current, false), { mode: 'light' });
  lifetime.abort();
  assert.deepEqual(readAttachedWindowThemeSnapshot(current, false), { mode: 'system' });
  assert.equal(fs.readFileSync(hostFile, 'utf8'), JSON.stringify({ mode: 'dark' }));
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
  await assert.rejects(daemon.routeInboundInvoke('isolated-cli', 'local-db:sessions:get-many', [[id]]), /不支持隔离任务/);
  await assert.rejects(daemon.routeInboundInvoke('isolated-cli', 'local-db:sessions:list', [{ status: 'all' }]), /任务状态无效/);
  assert.deepEqual(await daemon.routeInboundInvoke('isolated-cli', 'local-db:sessions:get', [id]),
    await client.request('/api/sessions/get', { sessionId: id }));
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
