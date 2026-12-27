import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

import { ownerDatabasePath } from '../../desktop/src/main/localDb/modelDefaultsProfile.js';
import { createOwnerBoundaryStop } from './agent/owner-boundary.js';
import { finishHostShutdown } from './finish-host-shutdown.js';
import { startIsolatedStorage } from './isolated-storage.js';
import { acquireHostRuntimeLease, acquireHostServiceLease } from './runtime-lock.js';
import { launchStorageProbe } from './test-support/launch.js';
import { fixtureOwner, openStoragePreview } from './test-support/storage-profile.js';

const scan = { type: 'scan', input: { archiveAgeMonths: '7-days' } };

function scratch(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'outside-probe-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function boot(t: TestContext) {
  const { child, closed, home } = launchStorageProbe();
  t.after(async () => {
    if (child.connected) child.send({ type: 'stop' });
    await closed;
    assert.equal(fs.existsSync(home), false);
  });
  async function receive(request?: object) {
    const response = once(child, 'message', { signal: t.signal });
    if (request) child.send(request);
    const [message] = await response;
    return message as unknown;
  }
  // 预期来自桌面端迁移清单，实际来自独立进程打开的 SQLite 数据库。
  const journal = new URL('../../desktop/drizzle/meta/_journal.json', import.meta.url);
  const schema = JSON.parse(fs.readFileSync(journal, 'utf8')).entries.at(-1).idx;
  assert.ok(Number.isInteger(schema));
  assert.deepEqual(await receive(), { type: 'ready', schema });
  const profiles = fs.readdirSync(home).filter(name => name.startsWith('olume-host-probe-'));
  assert.equal(profiles.length, 1);
  const profile = path.join(home, profiles[0]!);
  return { child, closed, receive, profile };
}

test('普通进程和命令行都不能指定目标资料目录', t => {
  assert.throws(startIsolatedStorage, /隔离验证入口/);
  const dir = scratch(t);
  const file = fileURLToPath(new URL('../scripts/isolated-storage.mts', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), file, '--data-dir', dir], {
    cwd: dir, encoding: 'utf8', timeout: 10_000,
    env: { SystemRoot: process.env.SystemRoot, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TSX_DISABLE_CACHE: '1' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /不接受外部数据库/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('独立进程忽略父环境，独占两把租约，预览只返回聚合数并保持原始文件不变', { timeout: 20_000 }, async t => {
  const outside = scratch(t);
  const supplied = ownerDatabasePath(outside, fixtureOwner);
  fs.writeFileSync(supplied, '禁止读写');
  const overrides = {
    CINDY_HOST_DATA_DIR: outside, XDT_USER_DATA_DIR: outside, OLUME_DEV_CONFIG_DIR: outside,
    OLUME_TEST_SCOPE: outside, CINDY_HOST_OWNER: 'external-owner', NODE_OPTIONS: '--require=./absent.cjs',
  };
  const previous = Object.keys(overrides).map(key => [key, process.env[key]] as const);
  try {
    Object.assign(process.env, overrides);
    const { receive, profile, closed } = await boot(t);
    const service = acquireHostServiceLease(profile);
    const owner = acquireHostRuntimeLease(profile, fixtureOwner);
    for (const lease of [service, owner]) {
      if (lease.held) lease.release();
      assert.ok(!lease.held && lease.reason === 'held-by-other-process');
    }
    const file = ownerDatabasePath(profile, fixtureOwner);
    const before = fs.readFileSync(file);
    const names = fs.readdirSync(profile);
    for (const request of [
      { ...scan, dbFilePath: supplied }, { ...scan, input: { ...scan.input, dbFilePath: supplied } },
      { ...scan, input: { ...scan.input, ownerId: 'other' } }, { type: 'schedule' },
      { type: 'record', stamp: {}, id: 'external' }, { type: 'switch', stamp: {} },
      { type: 'restore' }, { type: 'stop', profile: outside }, { type: 'scan', input: null },
    ]) {
      assert.deepEqual(await receive(request), { type: 'error', code: 'INVALID_PARAMS' });
    }
    const counts = { activeTaskCount: 0, deletedTaskCount: 1, archivedTaskCount: 1, messageCount: 2, estimatedMessageBytes: 24 };
    assert.deepEqual(await receive(scan), { type: 'preview', result: counts });
    assert.deepEqual(await receive({ type: 'scan', input: { ...scan.input, includeActiveTasks: true } }), {
      type: 'preview', result: { ...counts, activeTaskCount: 1, messageCount: 3, estimatedMessageBytes: 36 },
    });
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(profile), names);
    assert.deepEqual(await receive({ type: 'stop' }), { type: 'stopped' });
    await closed;
    assert.equal(fs.existsSync(profile), false);
    assert.deepEqual(fs.readdirSync(outside), [path.basename(supplied)]);
    assert.equal(fs.readFileSync(supplied, 'utf8'), '禁止读写');
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('拒绝错误版本、损坏和不存在的库，不迁移或创建替代库', t => {
  const directory = scratch(t);
  const file = ownerDatabasePath(directory, fixtureOwner);
  assert.throws(() => openStoragePreview(file));
  assert.deepEqual(fs.readdirSync(directory), []);
  const db = new Database(file);
  db.exec("CREATE TABLE migration_meta(key TEXT PRIMARY KEY, value TEXT); INSERT INTO migration_meta VALUES ('schema_version','9000')");
  db.close();
  const before = fs.readFileSync(file);
  assert.throws(() => openStoragePreview(file), /不兼容或损坏/);
  assert.deepEqual(fs.readFileSync(file), before);
  fs.writeFileSync(file, '已损坏');
  assert.throws(() => openStoragePreview(file));
  assert.equal(fs.readFileSync(file, 'utf8'), '已损坏');
  assert.deepEqual(fs.readdirSync(directory), [path.basename(file)]);
});

test('服务租约被改动后，恢复原路径也不能继续扫描', { timeout: 20_000 }, async t => {
  const { profile, receive } = await boot(t);
  const file = path.join(profile, 'olume-host-service.lock.db');
  const stat = fs.statSync(file);
  fs.utimesSync(file, stat.atime, new Date(10_000));
  assert.deepEqual(await receive(scan), { type: 'error', code: 'PRECONDITION_FAILED' });
  fs.utimesSync(file, stat.atime, stat.mtime);
  assert.deepEqual(await receive(scan), { type: 'error', code: 'PRECONDITION_FAILED' });
});

test('父进程在 ready 前断开也能回收目录', { timeout: 20_000 }, async () => {
  const { child, closed, home } = launchStorageProbe();
  child.disconnect();
  await closed;
  assert.equal(fs.existsSync(home), false);
});

for (const mode of ['disconnect', 'SIGTERM'] as const) {
  test('预览提交后退出并回收临时目录 ' + mode, { timeout: 20_000, skip: mode === 'SIGTERM' && process.platform === 'win32' }, async t => {
    const { child, closed, profile } = await boot(t);
    await new Promise<void>((resolve, reject) => child.send(scan, error => error ? reject(error) : resolve()));
    if (mode === 'disconnect') child.disconnect();
    else child.kill(mode);
    await closed;
    assert.equal(fs.existsSync(profile), false);
  });
}

// 上游 managed-stop.test.ts 同样以未完成请求验证释放顺序。这里使用父子进程消息代替 HTTP。
test('关闭必须等已接纳的请求结束，资源释放失败也只撤销一次服务租约', async () => {
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const stopped = finishHostShutdown(createOwnerBoundaryStop({ beginStop() {
    events.push('begin');
    return () => { events.push('end'); };
  } }), {
    async stopAccepting(handoff) { waiting.resolve(); await handoff; return { drained: true }; },
    closeAllConnections() { events.push('close'); },
  }, {
    async handoff() { await release.promise; },
    async prepare() {},
    async dispose() { events.push('dispose'); throw new Error('测试关闭异常'); },
    async stopProxy() { events.push('proxy'); },
    closeResources() { events.push('resources'); },
    releaseService() { events.push('release'); },
  });
  await waiting.promise;
  assert.deepEqual(events, ['begin']);
  release.resolve();
  await assert.rejects(stopped, AggregateError);
  assert.deepEqual(events, ['begin', 'dispose', 'end', 'proxy', 'close', 'resources', 'release']);
});
