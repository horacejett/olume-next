import assert from 'node:assert/strict';
import { once } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import { createLifecycleSandbox } from './test-support/launch.js';
import { createResidentTasks } from './agent/resident-tasks.js';
import { identity } from './agent/wave4/databaseScanGrants.js';
import { seedStorageFixture } from './test-support/storage-profile.js';
import { existingHost } from './test-support/background.js';
import { lifecycleFiles, observerPath } from './test-support/lifecycle-files.js';
import { enterLegacyRecoveryWriter, enterLegacyWriter } from './handover-gate.js';

function fixture(t: TestContext) {
  const box = createLifecycleSandbox();
  t.after(() => box.dispose());
  const file = lifecycleFiles(box.profile)[0]!;
  function rows() {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return db.prepare("SELECT last_turn_ended_at IS NOT NULL AS ended FROM sessions WHERE id GLOB 'probe-resident-*' ORDER BY created_at").pluck().all();
    } finally { db.close(); }
  }
  return { box, file, rows };
}

test('驻留入口共用一个 Host，精确停止与结果领取均不可重复执行', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, rows } = fixture(t);
  const [first, second] = await Promise.all([box.ensureResident(), box.ensureResident()]);
  assert.equal(first.pid, second.pid);
  assert.deepEqual([first.started, second.started], [true, false]);
  const id = randomUUID();
  const queued = await first.request('start', id);
  assert.equal(queued.type, 'running');
  assert.deepEqual(await second.request('start', id), queued);
  assert.equal((await first.request('list')).tasks?.length, 1);
  assert.deepEqual(rows(), [0]);
  const cancelled = randomUUID();
  assert.equal((await first.request('start', cancelled)).type, 'running');
  assert.equal((await second.request('cancel', cancelled)).type, 'cancelled');
  assert.equal((await first.request('cancel', cancelled)).type, 'cancelled');
  assert.deepEqual((await first.request('list')).tasks?.map(task => task.taskId), [id]);
  const result = await second.request('collect', id);
  assert.equal(result.type, 'completed');
  assert.equal(result.result?.messageCount, 2);
  assert.equal((await first.request('start', id)).type, 'finished');
  assert.deepEqual(rows(), [1, 1]);
  await first.stop();
  const restart = await box.ensureResident();
  assert.notEqual(restart.instance, first.instance);
  assert.deepEqual((await restart.request('list')).tasks, []);
  await restart.stop();
});

test('Host 被杀后只恢复未完成任务，其他身份不可见，旧入口和旧恢复写者都不能进入', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, rows } = fixture(t);
  const host = await box.ensureResident();
  const id = randomUUID();
  const running = await host.request('start', id);
  assert.ok(running.workerPid);
  const pid = running.workerPid;
  const [switchReply, queued] = await Promise.all([host.request('switch'), host.request('start', randomUUID())]);
  assert.equal(switchReply.type, 'switched');
  assert.deepEqual(queued, { type: 'error', code: 'OWNER_CHANGED' });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.deepEqual((await host.request('list')).tasks, []);
  assert.equal((await host.request('switch')).type, 'switched');
  assert.equal((await host.request('list')).tasks?.[0]?.taskId, id);
  assert.deepEqual(rows(), [0]);
  host.child.kill('SIGKILL');
  assert.equal((await host.exited).signal, 'SIGKILL');

  for (const enter of [enterLegacyWriter, enterLegacyRecoveryWriter]) {
    assert.throws(() => enter(box.profile), { code: 'WRITER_UPGRADE_REQUIRED' });
  }
  const old = box.start();
  assert.deepEqual((await once(old.child, 'message'))[0], { type: 'blocked', code: 'WRITER_UPGRADE_REQUIRED' });
  assert.equal((await old.exited).code, 1);

  const next = await box.ensureResident();
  assert.notEqual(next.instance, host.instance);
  assert.equal((await next.request('list')).tasks?.[0]?.taskId, id);
  assert.equal((await next.request('collect', id)).type, 'completed');
  assert.deepEqual(rows(), [1]);
  await next.stop();
});

test('子进程意外退出后保留中断标记，显式重试只复用原任务', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, rows } = fixture(t);
  const host = await box.ensureResident();
  const id = randomUUID();
  const first = await host.request('start', id);
  assert.ok(first.workerPid);
  process.kill(first.workerPid, 'SIGKILL');
  const failed = await host.request('collect', id);
  assert.equal(failed.type, 'error');
  assert.equal((await host.request('list')).pendingContinuations, 1);
  assert.deepEqual(rows(), [0]);
  const again = await host.request('start', id);
  assert.notEqual(again.workerPid, first.workerPid);
  assert.equal(again.type, 'running');
  assert.equal((await host.request('collect', id)).type, 'completed');
  assert.deepEqual(rows(), [1]);
  await host.stop();
});

function resumeObserver(pid: number) {
  try { process.kill(pid, 'SIGCONT'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

test('旧进程仍持有观察锁时不允许交接，退出后才恢复', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, rows } = fixture(t);
  const host = await box.ensureResident();
  const id = randomUUID();
  const first = await host.request('start', id);
  assert.ok(first.workerPid);
  const pid = first.workerPid;
  process.kill(pid, 'SIGSTOP');
  try {
    host.child.kill('SIGKILL');
    await host.exited;
    await assert.rejects(box.ensureResident(), /WRITER_STILL_RUNNING/);
    assert.deepEqual(rows(), [0]);
  } finally {
    resumeObserver(pid);
  }
  const next = await box.ensureResident();
  assert.equal((await next.request('list')).tasks?.[0]?.taskId, id);
  assert.equal((await next.request('collect', id)).type, 'completed');
  assert.deepEqual(rows(), [1]);
  await next.stop();
});

test('更高版本协议或身份不明时保留原账本，不启动或替换写者', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box } = fixture(t);
  const previous = box.start();
  const [ready] = await once(previous.child, 'message');
  assert.equal(ready.type, 'ready');
  previous.child.send({ type: 'start', id: randomUUID(), stamp: ready.stamp });
  assert.deepEqual((await once(previous.child, 'message'))[0], { type: 'error', code: 'INVALID_PARAMS' });
  await assert.rejects(box.ensureResident(), /WRITER_STILL_RUNNING/);
  previous.child.send({ type: 'stop' });
  assert.equal((await previous.exited).code, 0);
  const host = await box.ensureResident();
  await host.stop();
  const ledger = path.join(box.profile, 'writer-admission.sqlite');
  const db = new Database(ledger, { fileMustExist: true });
  try {
    assert.equal(db.prepare('SELECT minimum FROM handover').pluck().get(), 2);
    db.exec('UPDATE handover SET minimum = 3');
  } finally { db.close(); }
  const witness = path.join(box.profile, 'handover-reboot.sqlite');
  fs.unlinkSync(witness);
  const bytes = fs.readFileSync(ledger);
  await assert.rejects(box.ensureResident(), /WRITER_UPGRADE_REQUIRED/);
  assert.deepEqual(fs.readFileSync(ledger), bytes);
  assert.equal(fs.existsSync(witness), false);
});

// 移植自 Cindy v0.1.192 api-token.test.mjs 的实例复用断言，传输层改为父子进程 IPC。
test('实例复用必须同时匹配存活状态、进程、实例与协议版本', () => {
  const endpoint = { pid: 42, instanceId: 'fixture' };
  const health = { ...endpoint, type: 'health', running: true, clientProtocol: 1 };
  assert.doesNotThrow(() => existingHost(endpoint, health));
  for (const patch of [{ running: false }, { instanceId: 'replacement' }, { pid: 43 }, { clientProtocol: 0 }]) {
    assert.throws(() => existingHost(endpoint, { ...health, ...patch }));
  }
  assert.throws(() => existingHost({ ...endpoint, instanceId: '' }, health));
});

test('结束标记短暂无法提交时保留结果，解除写锁可重试领取', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, file, rows } = fixture(t);
  const host = await box.ensureResident();
  const id = randomUUID();
  assert.equal((await host.request('start', id)).type, 'running');
  const lock = new Database(file, { fileMustExist: true });
  try {
    lock.exec('BEGIN IMMEDIATE');
    assert.equal((await host.request('collect', id)).type, 'error');
    assert.deepEqual(rows(), [0]);
  } finally { lock.close(); }
  assert.equal((await host.request('collect', id)).result?.messageCount, 2);
  assert.deepEqual(rows(), [1]);
  assert.deepEqual((await host.request('list')).tasks, []);
  await host.stop();
});

test('父端断连先停止子进程，重进后可以取消，替换同名观察锁则拒绝重启', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, rows } = fixture(t);
  const host = await box.ensureResident();
  assert.deepEqual(await host.request('start', '../settings.json'), { type: 'error', code: 'INVALID_PARAMS' });
  const id = randomUUID();
  const { workerPid } = await host.request('start', id);
  assert.ok(workerPid);
  host.child.disconnect();
  assert.equal((await host.exited).code, 0);
  assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' });
  assert.deepEqual(rows(), [0]);
  const next = await box.ensureResident();
  assert.equal((await next.request('list')).tasks?.[0]?.taskId, id);
  assert.equal((await next.request('cancel', id)).type, 'cancelled');
  assert.deepEqual(rows(), [1]);
  await next.stop();
  const observer = observerPath(box.profile);
  const copy = observer + '.copy';
  fs.copyFileSync(observer, copy, fs.constants.COPYFILE_EXCL);
  fs.renameSync(copy, observer);
  await assert.rejects(box.ensureResident(), /更换/);
  assert.deepEqual(rows(), [1]);
});

test('首次驻留拒绝预先写入的资料，不创建重启证据或更改原内容', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const { box, file } = fixture(t);
  const data = Buffer.from('synthetic pre-existing data');
  fs.writeFileSync(file, data);
  await assert.rejects(box.ensureResident(), /HANDOVER_UNVERIFIED/);
  assert.deepEqual(fs.readFileSync(file), data);
  assert.equal(fs.existsSync(path.join(box.profile, 'handover-reboot.sqlite')), false);
  assert.equal(fs.statSync(path.join(box.profile, 'writer-admission.sqlite')).size, 0);
});

// 适配 v198 startupResumeCore.test.ts:782、startupResumeDispatcher.test.ts:296。
// 原进程用例没有覆盖声明前更换轮次、受其他恢复器管理的任务或领取期间同名轮次变化。
// Host 独立进程 tier，在同一临时资料中重建服务，经正式操作查询并实际启动预览进程。
test('只有声明后的原中断轮次可自动接续，手动候选和排队内容保持隔离', { skip: process.platform === 'win32' }, async t => {
  const box = createLifecycleSandbox();
  const db = new Database(lifecycleFiles(box.profile)[0]!, { fileMustExist: true });
  // 生产 Host 由创建者管道保活。直连驻留入口时也需持有管道，避免 unref 的调度器先于用例退出。
  const { port1, port2 } = new MessageChannel();
  port1.ref();
  const cleanup: { runtime?: ReturnType<typeof createResidentTasks> } = {};
  t.after(async () => {
    port1.close();
    port2.close();
    try { await cleanup.runtime?.drain(); } finally {
      db.close();
      await box.dispose();
    }
  });
  seedStorageFixture(db);
  const observer = observerPath(box.profile);
  const owner = {
    db, observer: { file: observer, identity: identity(observer) }, scope: 'local-test',
    generation: 1, autoResume: () => true, check() {},
  };
  const seed = db.prepare(`INSERT INTO sessions
    (id, title, status, active_turn_started_at, created_at, updated_at)
    VALUES (?, '隔离后台预览', 'active', 1000, 1, 1)`);
  function interrupted() {
    const id = 'probe-resident-' + randomUUID();
    seed.run(id);
    return id;
  }
  const paused = interrupted();
  const taskId = paused.slice('probe-resident-'.length);
  const active = interrupted();
  const limited = interrupted();
  const queued = interrupted();
  const replaced = interrupted();
  const hidden = interrupted();
  const future = interrupted();
  const goal = db.prepare(`INSERT INTO session_goals
    (session_id, objective, status, agent_kind, started_at, updated_at)
    VALUES (?, '隔离预览', ?, 'claude-code', 1, 1)`);
  goal.run(paused, 'paused');
  goal.run(active, 'active');
  goal.run(limited, 'usageLimited');
  db.prepare("UPDATE sessions SET hidden_at = 1 WHERE id = ?").run(hidden);
  db.prepare('UPDATE sessions SET active_turn_started_at = ? WHERE id = ?').run(Date.now() + 60_000, future);
  db.prepare("INSERT INTO agent_input_queue_snapshots VALUES (?, '[]', 1)").run(queued);
  const runtime = createResidentTasks(owner, false);
  cleanup.runtime = runtime;
  assert.deepEqual(await runtime.handle('list'), { type: 'tasks', tasks: [], pendingContinuations: 6 });
  const changed = db.prepare('UPDATE sessions SET active_turn_started_at = 2000 WHERE id = ?');
  changed.run(replaced);
  interrupted(); // 声明前创建的新任务不属于本次启动。
  runtime.declareStartupResume();
  runtime.declareStartupResume();
  assert.deepEqual(await runtime.handle('startup-summary'), { mode: 'resumed', count: 1 });
  const jobs = await runtime.handle('list');
  assert.ok('tasks' in jobs);
  assert.deepEqual(jobs.tasks.map(task => task.taskId), [taskId]);
  const pending = await runtime.handle('interrupted-pending');
  assert.ok(Array.isArray(pending));
  assert.deepEqual([...pending].sort(), [active, limited, paused, queued].sort());
  const manual = await runtime.handle('interrupted-candidates');
  assert.ok(Array.isArray(manual));
  const candidates = [active, limited, queued].map(sessionId => ({ sessionId, interruptedAt: 1000, activity: null }));
  assert.deepEqual(new Set<unknown>(manual), new Set(candidates));
  assert.equal(db.prepare('SELECT payload FROM agent_input_queue_snapshots WHERE session_id = ?').pluck().get(queued), '[]');
  // 子进程已接收后异常退出，手动候选不能被过期的自动回执一直遮住。
  const running = await runtime.handle('start', taskId);
  assert.ok('workerPid' in running);
  process.kill(running.workerPid, 'SIGKILL');
  await assert.rejects(runtime.handle('collect', taskId));
  const abandoned = await runtime.handle('interrupted-candidates');
  assert.ok(Array.isArray(abandoned));
  assert.deepEqual(new Set<unknown>(abandoned), new Set([
    ...candidates, { sessionId: paused, interruptedAt: 1000, activity: null },
  ]));
  const retry = await runtime.handle('start', taskId);
  assert.ok('workerPid' in retry);
  assert.notEqual(retry.workerPid, running.workerPid);
  changed.run(paused);
  await assert.rejects(runtime.handle('collect', taskId), { code: 'OWNER_CHANGED' });
  assert.equal(db.prepare('SELECT last_turn_ended_at FROM sessions WHERE id = ?').pluck().get(paused), null);
});
