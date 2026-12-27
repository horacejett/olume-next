// OLUME CLI 端到端测试。用合成资料跑真实启动器、daemon、独立 Host 与只读预览进程。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { controlDirectory } from './test-support/control-scope.js';
import { readHostEndpoint } from './control.mjs';
import { openHostIpcSession } from './host-ipc-client.js';
import { attachDesktopHost, startHostQueueBridge } from '../../desktop/src/main/host-delegation.js';
import { isolatedEnvironment } from './test-support/launch.js';

function launch(t: TestContext, args: string[] = ['tasks']) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-cli-')));
  const child = spawn(process.execPath, [
    '--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./cli.ts', import.meta.url)), ...args,
  ], {
    cwd: home, env: isolatedEnvironment(home), stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.on('data', data => { stderr += String(data); });
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    fs.rmSync(home, { recursive: true, force: true });
  });
  async function send(command: object | string, ok = true) {
    child.stdin.write((typeof command === 'string' ? command : JSON.stringify(command)) + '\n');
    const line = await lines.next();
    assert.ok(!line.done, stderr);
    const reply: { ok: boolean; hostPid: number; result: unknown; error?: string } = JSON.parse(line.value);
    assert.equal(reply.ok, ok, line.value);
    assert.ok(reply.hostPid > 0 && reply.hostPid !== child.pid && reply.hostPid !== process.pid);
    return reply;
  }
  async function finish(code: number) {
    child.stdin.end();
    assert.deepEqual(await exited, [code, null], stderr);
    assert.deepEqual(fs.readdirSync(home).filter(name => name.startsWith('olume-test-home-')), []);
    return stderr;
  }
  return { send, finish, child, home };
}

const isolated = { timeout: 40_000, skip: process.platform === 'win32' };
test('本机 CLI 经独立 Host 修改侧边栏与快捷键，交接期间只读，重启后按原账号继续编辑', isolated, async t => {
  const { send, finish } = launch(t, ['local']);
  const write = { op: 'settings-set', section: 'sidebar' };
  const project = { op: 'projectHidden', projectKey: 'device:office:/reports', hidden: true };
  const saved = { pinnedOrder: ['report'], hiddenProjectKeys: [project.projectKey], hiddenMainViewGhostIds: [] };
  await send({ ...write, value: { op: 'pinnedOrder', mutation: { kind: 'promote', entryId: 'report' } } });
  assert.deepEqual((await send({ ...write, value: project })).result, saved);
  const shortcut = { op: 'settings-set', section: 'shortcuts', value: { op: 'set', id: 'toggle-sidebar', combo: null } };
  const appShortcuts = { overrides: { 'toggle-sidebar': null }, platform: process.platform };
  assert.deepEqual((await send(shortcut)).result, appShortcuts);
  await send({ ...write, value: { ...project, dataOwnerId: 'other-owner', hidden: false } }, false);
  await send({ op: 'settings-pause' });
  await send({ op: 'restart' });
  const show = { ...write, value: { ...project, hidden: false } };
  await send(show, false);
  await send(shortcut, false);
  assert.deepEqual((await send({ op: 'settings', section: 'sidebar' })).result, saved);
  const profile = (await send({ op: 'profile' })).result as { sidebar: unknown; appShortcuts: unknown };
  assert.deepEqual(profile.sidebar, saved);
  assert.deepEqual(profile.appShortcuts, appShortcuts);
  await send({ op: 'settings-resume' });
  assert.deepEqual((await send(show)).result, { ...saved, hiddenProjectKeys: [] });
  assert.deepEqual((await send({ ...shortcut, value: { op: 'reset' } })).result, { overrides: {}, platform: process.platform });
  await finish(1);
});
test('CLI 在独立进程创建、改名、检索和归档对话，换进程后保留标签并接手未完成预览', isolated, async t => {
  const { send, finish } = launch(t);
  const id = randomUUID();
  const created = await send({ op: 'create', id, title: '整理验收材料' });
  assert.deepEqual(created.result, { sessionId: id });
  const renamed = await send({ op: 'rename', title: '汇总审批记录' });
  const search = await send({ op: 'search', query: '汇记' });
  assert.ok(Array.isArray(search.result));
  assert.deepEqual(search.result.map(row => row.match.indices), [[0, 4]]);
  const sessionIds = [id];
  const tagIds = ['default:red'];
  await send({ op: 'tags', request: { action: 'attach', sessionIds, tagIds } });
  const archived = await send({ op: 'archive' });
  assert.deepEqual((await send({ op: 'list' })).result, []);
  assert.deepEqual((await send({ op: 'list', status: 'archived' })).result, [archived.result]);
  const job = randomUUID();
  const preview = await send({ op: 'preview', id: job });
  assert.equal(preview.hostPid, created.hostPid);
  assert.ok(preview.result && typeof preview.result === 'object' && 'workerPid' in preview.result);
  assert.notEqual(preview.result.workerPid, created.hostPid);
  const next = await send({ op: 'restart' });
  assert.notEqual(next.hostPid, created.hostPid);
  const tags = await send({ op: 'tags', request: { action: 'get', sessionIds } });
  assert.deepEqual((tags.result as { sessions: { tags: { id: string }[] }[] }).sessions[0]?.tags.map(tag => tag.id), tagIds);
  assert.deepEqual((await send({ op: 'get' })).result, archived.result);
  await send({ op: 'restore' });
  const restored = (await send({ op: 'get' })).result;
  assert.deepEqual({ ...Object(renamed.result), updatedAt: undefined }, { ...Object(restored), updatedAt: undefined });
  const jobs = (await send({ op: 'jobs' })).result as { tasks: { taskId: string }[] };
  assert.deepEqual(jobs.tasks.map(row => row.taskId), [job]);
  const done = (await send({ op: 'collect' })).result as { result: { messageCount: number } };
  assert.equal(done.result.messageCount, 2);
  await send({ op: 'preview' });
  assert.deepEqual((await send({ op: 'cancel' })).result, { type: 'cancelled' });
  assert.deepEqual(((await send({ op: 'jobs' })).result as { tasks: unknown[] }).tasks, []);
  await finish(0);
});

test('CLI 拒绝越界输入，标签批处理失败不产生部分写入，后续命令仍能执行', isolated, async t => {
  const { send, finish } = launch(t);
  await send({ op: 'mcp-list' }, false);
  await send({ op: 'mcp-list', context: { agentKind: 'codex' } }, false);
  const id = randomUUID();
  await send('not-json', false);
  await send({ op: 'desktop-open' }, false);
  await send({ op: 'desktop-close' }, false);
  await send({ op: 'create', title: '目录', workingDir: '..' }, false);
  await send({ op: 'create', id: '../outside', title: '目录' }, false);
  await send({ op: 'create', id, title: '长'.repeat(201) }, false);
  await send({ op: 'get', id: 'a' }, false);
  await send({ op: 'create', id, title: '保留' });
  await send({ op: 'create', id, title: '不覆盖' }, false);
  await send({ op: 'tags', request: { action: 'attach', tagIds: ['default:red'], sessionIds: [id, randomUUID()] } }, false);
  await send({ op: 'tags', request: { action: 'get', sessionIds: [id], callerSessionId: id } }, false);
  await send({ op: 'tags', request: { action: 'create', name: '错误预设', color: 'red', presetId: 'invalid' } }, false);
  const tags = (await send({ op: 'tags', request: { action: 'get', sessionIds: [id] } })).result as { sessions: unknown[] };
  assert.deepEqual(tags.sessions, [{ sessionId: id, tags: [] }]);
  const current = await send({ op: 'get' });
  assert.deepEqual((await send({ op: 'list' })).result, [current.result]);
  await finish(1);
});

test('CLI 拒绝自定义根目录，进程收到 SIGTERM 后回收临时资料', isolated, async t => {
  const forbidden = launch(t, ['tasks', '--profile', 'custom']);
  assert.match(await forbidden.finish(1), /不能指定资料路径/);
  const { send, finish, child } = launch(t);
  await send({ op: 'preview' });
  child.kill('SIGTERM');
  await finish(0);
});

// 改自 Cindy v0.1.192 agent/input-queue.test.mjs 的暂停编辑与重启去重用例。
test('CLI 的纯文本排队在重启后仍暂停，重复提交、编辑和移除只影响目标对话', isolated, async t => {
  const { send, finish } = launch(t);
  const id = randomUUID();
  const clientId = randomUUID();
  const second = 'queued-1';
  const text = '校对验收记录';
  const next = { clientId: second, text: '汇总进度' };
  const edited = { clientId, text: '核对修订后的记录' };
  const snapshot = (...pendingQueue: { clientId: string; text: string }[]) =>
    ({ sessionId: id, queuePaused: true, turnInProgress: false, pendingQueue });
  await send({ op: 'create', id, title: '测试任务' });
  const first = await send({ op: 'enqueue', text, clientId });
  assert.deepEqual(first.result, snapshot({ text, clientId }));
  await send({ op: 'enqueue', ...next });
  const restart = await send({ op: 'restart' });
  assert.notEqual(restart.hostPid, first.hostPid);
  const duplicate = await send({ op: 'enqueue', clientId, text: '不替换原消息' });
  assert.deepEqual(duplicate.result, snapshot({ text, clientId }, next));
  assert.deepEqual((await send({ op: 'edit', ...edited })).result, snapshot(edited, next));
  await send({ op: 'archive' });
  await send({ op: 'enqueue', text }, false);
  await send({ op: 'remove', clientId }, false);
  await send({ op: 'restore' });
  await send({ op: 'enqueue', text, files: ['file'] }, false);
  await send({ op: 'enqueue', text: '  ' }, false);
  await send({ op: 'edit', clientId: randomUUID(), text }, false);
  await send({ op: 'create', title: '另一个对话' });
  const other = await send({ op: 'enqueue', clientId, text: '独立队列' });
  // 第二次只终止本次 CLI 已核对 PID 的独立 Host，等待断开回执后再要求接手。
  process.kill(other.hostPid, 'SIGKILL');
  await send({ op: 'queue' }, false);
  const recovered = await send({ op: 'restart' });
  assert.notEqual(recovered.hostPid, other.hostPid);
  assert.deepEqual((await send({ op: 'queue', id })).result, snapshot(edited, next));
  assert.deepEqual((await send({ op: 'remove', id, clientId })).result, snapshot(next));
  assert.deepEqual((await send({ op: 'remove', id, clientId: second })).result, snapshot());
  assert.deepEqual((await send({ op: 'queue' })).result, other.result);
  await finish(1);
});

// 改自 v0.1.198 profile-settings.test.mjs、wave4-media-appearance.test.ts 和启动恢复测试。
test('CLI 重启后保留局部外观与布局，重置一组不影响其他设置，也不接受统计、媒体路径或无效布局', isolated, async t => {
  const { send, finish } = launch(t);
  const appearance = { op: 'settings', section: 'appearance' };
  const defaults = (await send(appearance)).result;
  const patch = { uiFamily: 'Inter', uiSize: 18, motion: 0, wallpaperId: 'olume-business' };
  const saved = (await send({ op: 'settings-set', section: 'appearance', value: patch })).result;
  assert.deepEqual(saved, { ...Object(defaults), ...patch });
  const layout = { op: 'settings', section: 'layout' };
  const base = (await send(layout)).result;
  const updated = structuredClone(base) as { sidebar: { collapsed: boolean } };
  updated.sidebar.collapsed = true;
  assert.notDeepEqual(updated, base);
  assert.deepEqual((await send({ ...layout, op: 'settings-set', value: updated })).result, updated);
  await send({ ...layout, op: 'settings-set', value: {} }, false);
  await send({ op: 'settings-set', section: 'analytics', value: true }, false);
  await send({ ...appearance, op: 'settings-set', value: { wallpaperId: 'custom', path: 'x' } }, false);
  await send({ ...appearance, op: 'settings-reset', fields: [] }, false);
  await send({ ...appearance, op: 'settings-reset', fields: ['customWallpaperUrl'] }, false);
  await send({ ...appearance, op: 'settings-reset', file: 'other' }, false);
  assert.deepEqual((await send({ op: 'settings-pause' })).result, { writable: false });
  await send({ ...appearance, op: 'settings-reset' }, false);
  await send({ op: 'restart' });
  await send({ ...appearance, op: 'settings-reset' }, false);
  assert.deepEqual((await send(appearance)).result, saved);
  assert.deepEqual((await send({ op: 'settings-resume' })).result, { writable: true });
  const prior = await send(appearance);
  const next = await send({ op: 'restart' });
  assert.notEqual(next.hostPid, prior.hostPid);
  assert.deepEqual((await send(appearance)).result, saved);
  assert.deepEqual((await send(layout)).result, updated);
  const reset = (await send({ ...appearance, op: 'settings-reset', fields: ['uiFont'] })).result;
  assert.deepEqual(reset, { ...Object(defaults), motion: 0, wallpaperId: 'olume-business' });
  assert.deepEqual((await send({ ...layout, op: 'settings-reset' })).result, base);
  assert.deepEqual((await send({ ...appearance, op: 'settings-reset' })).result, defaults);
  await finish(1);
});

test('CLI 关闭自动恢复后不启动预览进程，可手动接手、取消，重开后只恢复未完成项', isolated, async t => {
  const { send, finish } = launch(t);
  const section = 'autoResume';
  const read = { op: 'settings', section };
  const set = { op: 'settings-set', section };
  assert.deepEqual((await send(read)).result, { enabled: true });
  const id = randomUUID();
  const other = randomUUID();
  await send({ op: 'preview', id });
  await send({ op: 'preview', id: other });
  const off = await send({ ...set, value: false });
  assert.deepEqual(off.result, { enabled: false });
  await send({ ...set, value: 'true' }, false);
  assert.equal(((await send({ op: 'jobs' })).result as { tasks: unknown[] }).tasks.length, 2);
  process.kill(off.hostPid, 'SIGKILL');
  await send({ op: 'list' }, false);
  const reboot = await send({ op: 'restart' });
  assert.notEqual(reboot.hostPid, off.hostPid);
  assert.deepEqual((await send(read)).result, off.result);
  assert.deepEqual((await send({ op: 'jobs' })).result, { type: 'tasks', tasks: [], pendingContinuations: 2 });
  await send({ op: 'collect', id }, false);
  await send({ op: 'preview', id });
  assert.equal(((await send({ op: 'collect', id })).result as { type: string }).type, 'completed');
  const cancelled = randomUUID();
  await send({ op: 'preview', id: cancelled });
  await send({ op: 'restart' });
  await send({ op: 'cancel', id: cancelled });
  assert.deepEqual((await send({ op: 'settings-reset', section })).result, { enabled: true });
  assert.deepEqual((await send({ op: 'jobs' })).result, { type: 'tasks', tasks: [], pendingContinuations: 1 });
  await send({ op: 'restart' });
  const jobs = (await send({ op: 'jobs' })).result as { tasks: { taskId: string }[] };
  assert.deepEqual(jobs.tasks.map(task => task.taskId), [other]);
  await send({ op: 'collect', id: other });
  await finish(1);
});

test('CLI 单条暂缓跨重启保留，定向解除不影响其他输入，整队仍为暂停', isolated, async t => {
  const { send, finish } = launch(t);
  await send({ op: 'create', title: '检查队列' });
  for (const clientId of ['a', 'b', 'c']) await send({ op: 'enqueue', clientId, text: clientId });
  await send({ op: 'hold', clientId: 'a' });
  const before = await send({ op: 'hold', clientId: 'b' });
  assert.ok(before.result && typeof before.result === 'object' && 'queueHoldPerMessage' in before.result);
  await send({ op: 'restart' });
  async function held() {
    const { result } = await send({ op: 'queue' });
    const queue = result as { queuePaused: boolean; pendingQueue: { clientId: string; held?: boolean }[] };
    assert.equal(queue.queuePaused, true);
    assert.equal(queue.pendingQueue.length, 3);
    return queue.pendingQueue.filter(row => row.held).map(row => row.clientId);
  }
  for (const clientId of [null, '', ' ', undefined]) await send({ op: 'release', clientId }, false);
  await send({ op: 'release-all', clientId: 'a' }, false);
  assert.deepEqual(await held(), ['a', 'b']);
  await send({ op: 'release', clientId: 'b' });
  assert.deepEqual(await held(), ['a']);
  await send({ op: 'release-all' });
  assert.deepEqual(await held(), []);
  await finish(1);
});

// 对应 Host maker-input-edit 与启动声明。纯本机路径不启动 daemon。
test('本机入口持久化移动合并，重启后可见设置和恢复摘要，过期或非连续编辑不改队列', isolated, async t => {
  const { send, finish } = launch(t, ['local']);
  assert.deepEqual((await send({ op: 'mcp-list' })).result, []);
  assert.deepEqual((await send({ op: 'mcp-list', context: { agentKind: 'codex' } })).result,
    { agentKind: 'codex', servers: [] });
  assert.deepEqual((await send({ op: 'mcp-list', context: { agentKind: 'acp' } })).result,
    { agentKind: 'pi', engineKind: 'acp', servers: [] });
  await send({ op: 'mcp-list', context: { agentKind: 'pi', botSessionId: 'absent' } }, false);
  await send({ op: 'mcp-list', context: { agentKind: 'pi', owner: 'other' } }, false);
  await send({ op: 'mcp-list', context: { agentKind: 'pi' }, headers: {} }, false);
  assert.deepEqual((await send({ op: 'window-theme', systemIsDark: false })).result, { mode: 'system' });
  const base = (await send({ op: 'settings', section: 'layout' })).result;
  const updated = structuredClone(base) as { sidebar: { collapsed: boolean } };
  updated.sidebar.collapsed = true;
  const appearance = { op: 'settings', section: 'appearance' };
  const defaults = (await send(appearance)).result;
  assert.deepEqual((await send({ op: 'settings-set', section: 'layout', value: updated })).result, updated);
  await send({ op: 'settings-pause' });
  await send({ op: 'settings-reset', section: 'layout' }, false);
  await send({ op: 'settings-set', section: 'appearance', value: { uiSize: 17 } }, false);
  assert.deepEqual((await send({ op: 'settings', section: 'layout' })).result, updated);
  assert.deepEqual((await send(appearance)).result, defaults);
  await send({ op: 'settings-resume' });
  assert.deepEqual((await send({ op: 'settings-reset', section: 'layout' })).result, base);
  await send({ op: 'desktop-open', path: 'other' }, false);
  await send({ op: 'desktop-open', startupResumeConfirmation: true }, false);
  await send({ op: 'desktop-open', allowQueueEdits: 'true' }, false);
  await send({ op: 'desktop-close', pid: 1 }, false);
  assert.deepEqual((await send({ op: 'desktop-close' })).result, { status: 'closed' });
  await send({ op: 'window-theme', systemIsDark: 1 }, false);
  await send({ op: 'window-theme', systemIsDark: true, path: 'other' }, false);
  await send({ op: 'settings-set', section: 'appearance', value: { uiSize: 18 } });
  const sessionId = randomUUID();
  await send({ op: 'create', id: sessionId, title: '排队联验' });
  const row = (await send({ op: 'get' })).result;
  assert.deepEqual((await send({ op: 'get-many', ids: [sessionId, sessionId] })).result, [row]);
  assert.deepEqual((await send({ op: 'list' })).result, [row]);
  for (const clientId of ['a', 'b', 'c']) await send({ op: 'enqueue', clientId, text: clientId });
  await send({ op: 'hold', clientId: 'a' });
  assert.deepEqual(((await send({ op: 'queue' })).result as { pendingQueue: unknown[] }).pendingQueue[0],
    { clientId: 'a', text: 'a', held: true });
  await send({ op: 'release', clientId: 'a' });
  await send({ op: 'edit', clientId: 'a', text: '改写' });
  await send({ op: 'edit', clientId: 'a', text: 'a' });
  await send({ op: 'merge', clientIds: ['a', 'c'] }, false);
  await send({ op: 'move', clientId: 'c', targetIndex: 0, opts: { expectedClearBoundaryMs: 20 } }, false);
  const queue = async () => ((await send({ op: 'queue' })).result as { pendingQueue: unknown[] }).pendingQueue;
  assert.deepEqual(await queue(), ['a', 'b', 'c'].map(clientId => ({ clientId, text: clientId })));
  await send({ op: 'move', clientId: 'c', targetIndex: 0, opts: { expectedClearBoundaryMs: null } });
  await send({ op: 'merge', clientIds: ['c', 'a'] });
  const id = randomUUID();
  await send({ op: 'preview', id });
  await send({ op: 'settings-set', section: 'autoResume', value: false });
  await send({ op: 'restart' });
  const profile = (await send({ op: 'profile' })).result as { appearance: { uiSize: number } };
  assert.equal(profile.appearance.uiSize, 18);
  assert.deepEqual((await send(appearance)).result, profile.appearance);
  assert.deepEqual((await send({ ...appearance, op: 'settings-reset' })).result, defaults);
  assert.deepEqual(await queue(), [{ clientId: 'c', text: 'c\n\na' }, { clientId: 'b', text: 'b' }]);
  assert.deepEqual((await send({ op: 'startup-summary' })).result, { mode: 'disabled', count: 0 });
  const ids = (await send({ op: 'interrupted-pending' })).result;
  assert.deepEqual(ids, ['probe-resident-' + id]);
  const [preview] = (await send({ op: 'get-many', ids })).result as { id: string }[];
  assert.equal(preview.id, 'probe-resident-' + id);
  await send({ op: 'settings-reset', section: 'autoResume' });
  await send({ op: 'restart' });
  assert.deepEqual((await send({ op: 'startup-summary' })).result, { mode: 'resumed', count: 1 });
  await send({ op: 'collect', id });
  assert.deepEqual((await send({ op: 'interrupted-candidates' })).result, []);
  await finish(1);
});

// 实际 CLI、独立 Host、跨进程 SSE 与桌面代理，专用进程 tier。旧测试只由 CLI 自己读取。
// 先注册只读观察，再通过真实 CLI 入队、暂缓、移除。只等事件，不能靠轮询读取。
test('CLI 修改暂停队列后专窗通过同一个 Host 的事件重读，切换实例即失效', isolated, async t => {
  const { home, send, finish } = launch(t, ['local']);
  const id = randomUUID();
  const { hostPid } = await send({ op: 'create', id, title: '队列联验' });
  const homes = fs.readdirSync(home).filter(name => name.startsWith('olume-test-home-'));
  assert.equal(homes.length, 1);
  const profile = controlDirectory(path.join(home, homes[0]!));
  const pinned = readHostEndpoint(profile);
  assert.equal(pinned.pid, hostPid);
  const session = await openHostIpcSession(profile, () => {
    const current = readHostEndpoint(profile);
    assert.deepEqual(current, pinned);
    return pinned;
  });
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const view = await attachDesktopHost(session, { desktop: true }, session.assertCurrent, lifetime.signal);
  const read = async () => (await view.invoke('maker:input:get-projection', id) as { pendingQueue: unknown[] }).pendingQueue;
  let notification = Promise.withResolvers<void>();
  const offline = Promise.withResolvers<void>();
  startHostQueueBridge(session, lifetime.signal, session.assertCurrent, () => notification.resolve(), () => {
    lifetime.abort();
    offline.resolve();
  });
  await notification.promise;
  assert.deepEqual(await read(), []);
  const item = { clientId: 'text-1', text: '本地通知' };
  for (const [command, expected] of [
    [{ op: 'enqueue', ...item }, [item]],
    [{ op: 'hold', clientId: item.clientId }, [{ ...item, held: true }]],
    [{ op: 'remove', clientId: item.clientId }, []],
  ] as const) {
    notification = Promise.withResolvers<void>();
    await send(command);
    await notification.promise;
    assert.deepEqual(await read(), expected);
  }
  await send({ op: 'restart' });
  await offline.promise;
  await assert.rejects(read());
  await finish(0);
});
