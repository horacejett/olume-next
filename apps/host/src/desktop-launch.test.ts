// 用 Node 模拟隔离桌面的 fd 3，真实 Host、进程生命周期和临时资料不替换。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createDesktopLauncher } from './desktop-launch.js';
import { identity } from './host-file-identity.js';
import { attachDesktopHost } from '../../desktop/src/main/host-delegation.js';
import { openAttachedSession } from '../../desktop/src/main/hostClientHandoff.js';
import { selectHostClientStartup } from '../../desktop/src/main/hostClientStartup.js';
import { createDetachedSandbox } from './test-support/detached.js';
import { isolatedEnvironment } from './test-support/launch.js';

const isolated = { timeout: 30_000, skip: process.platform !== 'darwin' };
const simulatedDesktop = `
  const socket = new (require('node:net').Socket)({fd:3, readable:true, writable:true});
  const mode = process.argv[1];
  const lines = require('node:readline').createInterface({input:socket});
  lines.once('line', line => {
    require('node:fs').writeFileSync('received.json',line);
    if (mode === 'quiet') return;
    if (mode === 'exit') process.exit(1);
    if (mode === 'invalid') return socket.write('other\\n');
    socket.write('rea');
    setImmediate(()=>socket.write('dy\\n'));
  });
  lines.on('line', line => {
    if (line === 'offline') {
      require('node:fs').writeFileSync('offline', 'yes');
      socket.write('disconnected\\n');
    }
    if (line === 'close') socket.end();
  });
`;

async function fixture(t: TestContext, timeout?: number) {
  const box = createDetachedSandbox();
  const lifetime = new AbortController();
  let mode = 'normal';
  const children: ReturnType<typeof spawn>[] = [];
  const launcher = createDesktopLauncher(box, lifetime.signal, (home, root) => {
    assert.equal(home, join(box.control, '..'));
    assert.equal(root.startsWith(join(home, 'OLUMEClient', 'dev-')), true);
    const child = spawn(process.execPath, ['-e', simulatedDesktop, mode], {
      cwd: home, env: isolatedEnvironment(home), stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
    });
    children.push(child);
    return child;
  }, timeout);
  t.after(async () => {
    await launcher.close();
    await box.dispose();
  });
  await box.attach(undefined, false);
  return {
    box, launcher, lifetime, children, mode(value: string) { mode = value; },
    read: (file: string) => readFileSync(join(box.control, '..', file), 'utf8'),
  };
}

test('本机桌面只交接身份，重复打开不能提权，断线后新窗口使用新代次，CLI 取消会回收窗口', isolated, async t => {
  const { box, launcher, children, read, lifetime } = await fixture(t);
  const api = await box.openSession();
  const opening = launcher.open();
  await assert.rejects(launcher.open(true), /已启动/);
  const first = await opening;
  assert.deepEqual(first, { status: 'connected', pid: children[0]!.pid, allowQueueEdits: false });
  assert.deepEqual(JSON.parse(read('received.json')), {
    protocol: 1, controllerPid: process.pid, endpoint: api.endpoint, owner: api.owner,
    scope: api.prepareClientData!(lifetime.signal, api.assertCurrent)!.scope, allowQueueEdits: false,
    controlIdentity: identity(box.control, true),
    tokenIdentity: identity(join(box.control, 'host-api-token')),
    endpointIdentity: identity(join(box.control, 'host-endpoint.json')),
  });
  await assert.rejects(launcher.open(true), /已启动/);
  assert.equal(children.length, 1);
  launcher.assertCliQueueWritable();
  await box.restart(undefined, false);
  const next = await launcher.open(true);
  assert.equal(children[0]!.exitCode, 0);
  assert.equal(read('offline'), 'yes');
  assert.equal(next.allowQueueEdits, true);
  assert.throws(() => launcher.assertCliQueueWritable(), /请先关闭可编辑桌面/);
  assert.equal(children.length, 2);
  assert.notEqual(JSON.parse(read('received.json')).endpoint.instanceId, api.endpoint.instanceId);
  await launcher.close();
  assert.equal(children[1]!.exitCode, 0);
  launcher.assertCliQueueWritable();
  await launcher.open();
  const ended = once(children[2]!, 'close');
  children[2]!.kill('SIGTERM');
  await ended;
  assert.equal((await launcher.open()).allowQueueEdits, false);
  lifetime.abort();
  assert.deepEqual(await launcher.close(), { status: 'closed' });
  assert.equal(children[3]!.exitCode, 0);
  await assert.rejects(launcher.open(), { name: 'AbortError' });
});

test('异常退出、回复无效及启动超时均先回收子进程，Host 仍可查询', isolated, async t => {
  const { box, launcher, children, mode } = await fixture(t, 1_000);
  for (const [scenario, reason] of [['exit', /退出|关闭/], ['invalid', /回复无效/], ['quiet', /启动超时/]] as const) {
    mode(scenario);
    await assert.rejects(launcher.open(), reason);
    assert.notEqual(children.at(-1)?.exitCode, null);
  }
  assert.equal((await box.openSession()).owner.dataOwnerId, 'isolated-probe');
});

async function desktopFixture(t: TestContext) {
  const { box, launcher, read, lifetime } = await fixture(t);
  const api = await box.openSession();
  const home = join(box.control, '..');
  const root = api.prepareClientData!(lifetime.signal, api.assertCurrent)!.root;
  // 本测试进程扮演桌面。沿用模拟子进程收到的完整交接消息，只调整父进程编号。
  const startup = selectHostClientStartup(['--olume-host-client', '--user-data-dir=' + root], {
    ...isolatedEnvironment(home), XDT_ISOLATED: '1', XDT_SCHEDULER_PASSIVE: '1', XDT_USER_DATA_DIR: root,
    OLUME_HOST_CLIENT: '1', OLUME_CONTROLLER_PID: String(process.ppid),
  }, false, process.platform, home, home);
  assert.ok(startup);
  t.after(() => startup.lifetime.abort());
  const message = () => ({ ...JSON.parse(read('received.json')) as Record<string, unknown>, controllerPid: process.ppid });
  return { box, launcher, api, startup, message };
}

// 复用 v0.1.206 host-ipc-proxy.ts 按实例确认的约定，跨父子进程验证声明与只读摘要。
test('专窗只读父端已确认的恢复结果，提前查询不锁死恢复，也不重复声明', isolated, async t => {
  const { box, launcher, startup, message } = await desktopFixture(t);
  const id = randomUUID();
  const summary = 'local-db:sessions:startup-auto-resume-summary';
  assert.equal((await box.request('start', id)).type, 'running');
  await box.restart(undefined, false);
  const api = await box.openSession();
  const attach = (input: unknown) => openAttachedSession(startup, input, () => true);
  async function openWindow() {
    const { session, allowQueueEdits, startupResumeConfirmation } = await attach(message());
    const calls: unknown[] = [];
    const viewer = await attachDesktopHost({
      ...session,
      request(path, body, options) {
        if (path === '/control/attachment') calls.push(body);
        return session.request(path, body, options);
      },
    }, { desktop: true, allowQueueEdits, startupResumeConfirmation }, () => {}, startup.lifetime.signal);
    assert.deepEqual(calls, [null]);
    assert.equal(viewer.startupResumeConfirmation, undefined);
    return viewer;
  }
  await launcher.open();
  const early = await openWindow();
  assert.deepEqual(await early.invoke(summary), { mode: 'disabled', count: 0 });
  assert.deepEqual((await box.request('list')).tasks, []);
  await launcher.close();

  const cli = await attachDesktopHost(api, { allowStartupResume: true }, () => {}, startup.lifetime.signal);
  const confirmation = cli.startupResumeConfirmation;
  assert.deepEqual(confirmation, { ...api.owner, instance: api.endpoint.instanceId });
  await launcher.open(false, confirmation);
  const viewer = await openWindow();
  assert.deepEqual(await viewer.invoke(summary), { mode: 'resumed', count: 1 });
  assert.deepEqual(await viewer.invoke(summary), await cli.invoke(summary));
  await assert.rejects(viewer.invoke('maker:input:enqueue', id, { text: '写入' }), { code: 'PERMISSION_DENIED' });
  assert.equal((await box.request('collect', id)).result?.messageCount, 2);

  const denied = /无法核验隔离 Host 的启动身份/;
  for (const invalid of [
    true, null, { ...confirmation, instance: randomUUID() }, { ...confirmation, dataOwnerId: 'other' },
    { ...confirmation, ownerGeneration: api.owner.ownerGeneration + 1 },
  ]) await assert.rejects(attach({ ...message(), startupResumeConfirmation: invalid }), denied);

  await box.restart(undefined, false);
  await assert.rejects(viewer.invoke(summary));
  assert.throws(() => cli.startupResumeConfirmation);
  await launcher.open();
  await assert.rejects(attach({ ...message(), startupResumeConfirmation: confirmation }), denied);
});

test('桌面复核真实交接，拒绝目录、实例和账号代次不符，断线与重启后旧接入不可复用', isolated, async t => {
  const { box, launcher, api, startup, message } = await desktopFixture(t);
  await launcher.open();
  const original = message();
  const { owner, endpoint } = api;
  const denied = /无法核验隔离 Host 的启动身份/;
  let connected = true;
  const attach = (input: unknown) => openAttachedSession(startup, input, () => connected);
  for (const patch of [
    { controllerPid: process.pid }, { scope: 'other' }, { controlIdentity: 'other' },
    { tokenIdentity: 'other' }, { endpointIdentity: 'other' }, { allowQueueEdits: 1 },
    { endpoint: { ...endpoint, pid: process.pid } }, { endpoint: { ...endpoint, baseUrl: 'https://example.invalid' } },
    { owner: { ...owner, dataOwnerId: 'other' } }, { owner: { ...owner, ownerGeneration: owner.ownerGeneration + 1 } },
  ]) {
    await assert.rejects(attach({ ...original, ...patch }), denied);
  }
  const { session, allowQueueEdits } = await attach(original);
  assert.equal(allowQueueEdits, false);
  assert.deepEqual(session.owner, owner);
  assert.deepEqual(session.endpoint, endpoint);
  assert.deepEqual(await session.request('/api/profile', {}), await api.request('/api/profile', {}));
  const record = join(box.control, 'host-endpoint.json');
  const backup = record + '.saved';
  renameSync(record, backup);
  try {
    symlinkSync(backup, record);
    assert.throws(session.assertCurrent, denied);
  } finally {
    rmSync(record, { force: true });
    renameSync(backup, record);
  }
  connected = false;
  await assert.rejects(session.request('/api/profile', {}), denied);
  await assert.rejects(attach(original), denied);

  await box.restart(undefined, false);
  connected = true;
  await assert.rejects(session.request('/api/profile', {}), denied);
  await assert.rejects(attach(original), denied);
  await launcher.open(true);
  const next = await attach(message());
  assert.equal(next.allowQueueEdits, true);
  assert.throws(() => launcher.assertCliQueueWritable(), /请先关闭可编辑桌面/);
  assert.notEqual(next.session.endpoint.instanceId, endpoint.instanceId);
  startup.lifetime.abort();
  await assert.rejects(next.session.request('/api/profile', {}), { name: 'AbortError' });
});
