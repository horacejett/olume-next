import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import nodeTest, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { enterLegacyWriter } from './handover-gate.js';
import { acquireLifecycleService } from './lifecycle.js';
import { acquireHostRuntimeLease, acquireHostServiceLease } from './runtime-lock.js';
import { createLifecycleSandbox } from './test-support/launch.js';
import { fixtureOwners, lifecycleFiles } from './test-support/lifecycle-files.js';

// 原实现依赖 koffi 固定 Windows 目录。缺少该依赖时，仅验证写入入口明确拒绝启动。
const test = process.platform === 'win32' ? nodeTest.skip : nodeTest;

// db 专项。上批每次启动都生成不同的库，无法观察两个 Host 同目录竞争与异常重开。
function sandbox(t: TestContext) {
  const box = createLifecycleSandbox();
  t.after(() => box.dispose());
  const files = lifecycleFiles(box.profile);
  const start = () => {
    const { child, exited } = box.start();
    async function receive(request?: object) {
      const response = once(child, 'message', { signal: t.signal });
      if (request) child.send(request);
      const [message] = await response;
      return message as { type: string; stamp: { instance: string; dataOwnerId: string; ownerGeneration: number }; code?: string };
    }
    const ready = receive();
    return { child, exited, ready, receive };
  };
  function counts() {
    return files.map(file => {
      const db = new Database(file, { readonly: true, fileMustExist: true });
      try { return db.prepare("SELECT count(*) FROM sessions WHERE id LIKE 'probe-write-%'").pluck().get(); }
      finally { db.close(); }
    });
  }
  return { start, profile: box.profile, counts, files };
}

test('启动时仅重试临时锁冲突，每次重试都核对资料，失效立即停止', async t => {
  const { profile } = sandbox(t);
  const occupied = acquireHostServiceLease(profile);
  assert.ok(occupied.held);
  let attempts = 0;
  try {
    const next = await acquireLifecycleService(profile, () => {
      if (++attempts === 2) occupied.release();
    });
    try {
      assert.equal(attempts, 2);
      attempts = 0;
      await assert.rejects(acquireLifecycleService(profile, () => {
        if (++attempts === 2) throw Error('资料已更换');
      }), /资料已更换/);
      assert.equal(attempts, 2);
    } finally { next.release(); }
  } finally { occupied.release(); }
});

test('同一资料双启动只允许一方写入，A → B → A 期间拒绝跨代请求', { timeout: 15_000 }, async t => {
  const box = sandbox(t);
  const pair = [box.start(), box.start()];
  const results = await Promise.all(pair.map(probe => probe.ready));
  assert.deepEqual(results.map(item => item.type).sort(), ['blocked', 'ready']);
  const index = results.findIndex(item => item.type === 'ready');
  const host = pair[index]!;
  const other = 1 - index;
  assert.equal(results[other]!.code, 'WRITER_STILL_RUNNING');
  assert.equal((await pair[other]!.exited).code, 1);
  const first = results[index]!.stamp;
  assert.throws(() => enterLegacyWriter(box.profile), { code: 'WRITER_STILL_RUNNING' });
  const record = { type: 'record', stamp: first, id: randomUUID() };
  assert.equal((await host.receive(record)).type, 'recorded');
  assert.equal((await host.receive(record)).type, 'recorded');
  const second = await host.receive({ type: 'switch', stamp: first });
  assert.equal(second.type, 'switched');
  assert.deepEqual(await host.receive({ ...record, id: randomUUID() }), { type: 'error', code: 'OWNER_CHANGED' });
  assert.equal((await host.receive({ ...record, id: randomUUID(), stamp: second.stamp })).type, 'recorded');
  const returned = await host.receive({ type: 'switch', stamp: second.stamp });
  assert.equal(returned.type, 'switched');
  assert.deepEqual(await host.receive({ ...record, id: randomUUID() }), { type: 'error', code: 'OWNER_CHANGED' });
  assert.deepEqual(box.counts(), [1, 1]);
  assert.equal((await host.receive({ type: 'stop' })).type, 'stopped');
  assert.equal((await host.exited).code, 0);
  assert.throws(() => enterLegacyWriter(box.profile), { code: 'HOST_PROFILE_ADOPTED' });
});

test('进程被杀后恢复上次提交的身份和数据，拒绝旧进程的写入回放', { timeout: 15_000 }, async t => {
  const box = sandbox(t);
  const first = box.start();
  const initial = await first.ready;
  const one = { type: 'record', stamp: initial.stamp, id: randomUUID() };
  assert.equal((await first.receive(one)).type, 'recorded');
  const local = await first.receive({ type: 'switch', stamp: initial.stamp });
  const two = { ...one, stamp: local.stamp, id: randomUUID() };
  assert.equal((await first.receive(two)).type, 'recorded');
  first.child.kill('SIGKILL');
  assert.equal((await first.exited).signal, 'SIGKILL');

  const next = box.start();
  const ready = await next.ready;
  assert.equal(ready.type, 'ready');
  assert.equal(ready.stamp.dataOwnerId, fixtureOwners[1]);
  assert.notEqual(ready.stamp.instance, local.stamp.instance);
  assert.deepEqual(await next.receive({ ...two, id: randomUUID() }), { type: 'error', code: 'OWNER_CHANGED' });
  assert.equal((await next.receive({ ...two, stamp: ready.stamp })).type, 'recorded');
  assert.deepEqual(box.counts(), [1, 1]);
  const scan = await next.receive({ type: 'scan', input: { archiveAgeMonths: '7-days' } });
  assert.equal(scan.type, 'preview');
  const back = await next.receive({ type: 'switch', stamp: ready.stamp });
  assert.equal(back.stamp.dataOwnerId, fixtureOwners[0]);
  assert.equal((await next.receive({ ...one, stamp: back.stamp, id: randomUUID() })).type, 'recorded');
  assert.deepEqual(box.counts(), [2, 1]);
});

test('目标租约被占时冻结写入并保留交接意图，强制退出后按原身份恢复', { timeout: 15_000 }, async t => {
  const box = sandbox(t);
  const host = box.start();
  const start = await host.ready;
  const occupied = acquireHostRuntimeLease(box.profile, fixtureOwners[1]);
  assert.ok(occupied.held);
  const intent = path.join(box.profile, '.host-local-mode-transition.json');
  const record = { type: 'record', id: randomUUID(), stamp: start.stamp };
  try {
    assert.deepEqual(await host.receive({ type: 'switch', stamp: start.stamp }), { type: 'error', code: 'WRITER_STILL_RUNNING' });
    assert.equal(fs.existsSync(intent), true);
    assert.equal((await host.receive(record)).type, 'error');
    assert.deepEqual(box.counts(), [0, 0]);
    host.child.kill('SIGKILL');
    await host.exited;
  } finally { occupied.release(); }
  const restarted = box.start();
  const current = await restarted.ready;
  assert.equal(current.type, 'ready');
  assert.equal(current.stamp.dataOwnerId, fixtureOwners[0]);
  assert.equal(fs.existsSync(intent), false);
  assert.equal((await restarted.receive(record)).code, 'OWNER_CHANGED');
  assert.equal((await restarted.receive({ ...record, stamp: current.stamp })).type, 'recorded');
  assert.deepEqual(box.counts(), [1, 0]);
});

test('拒绝外部路径、替换后的数据库和已失效的写入范围', { timeout: 15_000 }, async t => {
  const box = sandbox(t);
  const host = box.start();
  const { stamp } = await host.ready;
  const record = { type: 'record', id: randomUUID(), stamp };
  const file = box.files[1]!;
  const moved = file + '.previous';
  for (const message of [{ ...record, file }, { type: 'switch', stamp, owner: 'external' }, { type: 'record', stamp, id: '../file' }]) {
    assert.equal((await host.receive(message)).code, 'INVALID_PARAMS');
  }
  fs.renameSync(file, moved);
  fs.copyFileSync(moved, file);
  assert.equal((await host.receive(record)).type, 'error');
  fs.unlinkSync(file);
  fs.renameSync(moved, file);
  assert.equal((await host.receive(record)).type, 'error');
  assert.deepEqual(box.counts(), [0, 0]);
});

test('账本截断或两份交接记录同时丢失时，禁止把已有数据当成新资料', { timeout: 15_000 }, async t => {
  const box = sandbox(t);
  const host = box.start();
  const { stamp } = await host.ready;
  assert.equal((await host.receive({ type: 'record', id: randomUUID(), stamp })).type, 'recorded');
  await host.receive({ type: 'stop' });
  await host.exited;
  const ledger = path.join(box.profile, 'writer-admission.sqlite');
  const marker = path.join(box.profile, 'writer-admission.adopted.json');
  const before = fs.readFileSync(marker);
  fs.truncateSync(ledger, 0);
  const retry = box.start();
  assert.deepEqual(await retry.ready, { type: 'blocked', code: 'HANDOVER_UNVERIFIED' });
  assert.equal((await retry.exited).code, 1);
  assert.deepEqual(box.counts(), [1, 0]);
  assert.deepEqual(fs.readFileSync(marker), before);
  fs.unlinkSync(ledger);
  fs.unlinkSync(marker);
  const missing = box.start();
  assert.deepEqual(await missing.ready, { type: 'blocked', code: 'HANDOVER_UNVERIFIED' });
  assert.equal((await missing.exited).code, 1);
  assert.deepEqual(box.counts(), [1, 0]);
});

test('运行中会话文件改变后，旧身份不能再写入或覆盖新会话', { timeout: 10_000 }, async t => {
  const box = sandbox(t);
  const host = box.start();
  const { stamp } = await host.ready;
  const session = path.join(box.profile, 'app-session.json');
  const bytes = fs.readFileSync(session);
  fs.writeFileSync(session, JSON.stringify({ activeMode: 'local' }));
  const record = { type: 'record', id: randomUUID(), stamp };
  assert.equal((await host.receive(record)).type, 'error');
  assert.equal((await host.receive({ type: 'switch', stamp })).type, 'error');
  fs.writeFileSync(session, bytes);
  assert.equal((await host.receive(record)).type, 'error');
  assert.deepEqual(box.counts(), [0, 0]);
});

test('首次交接被占用的空库打断，退出占用方后从 pending 补齐并只建库一次', { timeout: 15_000 }, async t => {
  const box = sandbox(t);
  const occupied = new Database(box.files[1]!, { fileMustExist: true });
  try {
    occupied.exec('BEGIN IMMEDIATE');
    const blocked = box.start();
    assert.deepEqual(await blocked.ready, { type: 'blocked', code: 'WRITER_STILL_RUNNING' });
    assert.equal((await blocked.exited).code, 1);
    assert.ok(box.files.every(file => fs.statSync(file).size === 0));
    assert.equal(fs.existsSync(path.join(box.profile, 'app-session.json')), false);
    assert.throws(() => enterLegacyWriter(box.profile), { code: 'HOST_PROFILE_ADOPTED' });
  } finally { occupied.close(); }
  const recovery = box.start();
  const { type, stamp } = await recovery.ready;
  assert.equal(type, 'ready');
  assert.equal(stamp.dataOwnerId, fixtureOwners[0]);
  assert.equal((await recovery.receive({ type: 'record', id: randomUUID(), stamp })).type, 'recorded');
  assert.deepEqual(box.counts(), [1, 0]);
});

test('存在无关资料时拒绝初始化，保留原文件和两份空库', { timeout: 10_000 }, async t => {
  const box = sandbox(t);
  const unrelated = path.join(box.profile, 'settings.json');
  fs.writeFileSync(unrelated, '{}');
  const host = box.start();
  assert.deepEqual(await host.ready, { type: 'blocked', code: 'HANDOVER_UNVERIFIED' });
  assert.equal((await host.exited).code, 1);
  assert.deepEqual(fs.readdirSync(box.profile).sort(), [...box.files, unrelated].map(file => path.basename(file)).sort());
  assert.ok(box.files.every(file => fs.statSync(file).size === 0));
  assert.equal(fs.readFileSync(unrelated, 'utf8'), '{}');
});

if (process.platform === 'win32') {
  nodeTest('Windows 未提供目录固定依赖时拒绝写入入口', { timeout: 10_000 }, async t => {
    const box = sandbox(t);
    const host = box.start();
    assert.deepEqual(await host.ready, { type: 'blocked', code: 'HANDOVER_UNVERIFIED' });
    assert.equal((await host.exited).code, 1);
    assert.ok(box.files.every(file => fs.statSync(file).size === 0));
  });
}
