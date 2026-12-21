import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';

import { registerCjkSeg } from '../../desktop/src/main/localDb/registerCjkSeg.js';
import { createLifecycleSandbox } from './test-support/launch.js';
import { lifecycleFiles } from './test-support/lifecycle-files.js';
import { createDatabasePreview } from './agent/wave4/databaseScanGrants.js';
import { acquireHostRuntimeLease, acquireHostServiceLease, knownHostLeaseFileState } from './runtime-lock.js';

const defaults = { archiveAgeMonths: 1, includeActiveTasks: false };

// 复用上游 databaseScanGrants.test.ts 的 WAL、损坏页与慢查询夹具。
function fixture(t: TestContext) {
  const profile = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'scan-grant-')));
  const file = path.join(profile, 'olume-test.db');
  const db = new Database(file);
  db.exec(`CREATE TABLE sessions(id TEXT, status TEXT, updated_at INTEGER);
    CREATE TABLE messages(id TEXT, session_id TEXT, client_id TEXT, role TEXT, content TEXT, tool_use_id TEXT, agent_meta TEXT, agent_kind TEXT);
    INSERT INTO sessions VALUES ('s','archived',0),('d','deleted',0),('a','active',0),('f','active',9000000000000);
    INSERT INTO messages(id,session_id,client_id,role,content) SELECT id,id,id,'user','测试' FROM sessions;`);
  const state = { current: true };
  const preview = createDatabasePreview({
    profile, file, assertOwnerCurrent() { assert.ok(state.current); },
  });
  t.after(async () => {
    await preview.drain();
    if (db.open) db.close();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  return { db, profile, file, preview, state };
}

test('同一个资料目录只能被一个服务和一个同名 owner 占用，旧释放不能撤销新租约', t => {
  const { profile } = fixture(t);
  for (const acquire of [() => acquireHostServiceLease(profile), () => acquireHostRuntimeLease(profile, 'A')]) {
    const first = acquire();
    assert.ok(first.held);
    assert.equal(acquire().held, false);
    first.release();
    const replacement = acquire();
    assert.ok(replacement.held);
    first.release();
    assert.equal(acquire().held, false);
    const held = fs.statSync(replacement.lockPath, { bigint: true });
    assert.equal(knownHostLeaseFileState(replacement.lockPath, held), 'held');
    replacement.release();
  }
});

test('拒绝路径型 owner 和指向其它数据库的锁文件', t => {
  const { profile, file } = fixture(t);
  for (const owner of ['', '.', '..', '../escape', 'nested/owner', 'nested\\owner', 'D:alt']) {
    assert.throws(() => acquireHostRuntimeLease(profile, owner), /single safe path segment/);
  }
  const before = fs.readFileSync(file);
  fs.linkSync(file, path.join(profile, 'olume-host-service.lock.db'));
  assert.equal(acquireHostServiceLease(profile).held, false);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('校验年龄、活动任务选项和伪造的文件路径，拒绝清理授权', async t => {
  const { preview, file } = fixture(t);
  for (const archiveAgeMonths of [0, 2, 7, '1', null, false]) {
    await assert.rejects(preview.scan({ archiveAgeMonths }), { code: 'INVALID_PARAMS' });
  }
  for (const includeActiveTasks of [0, 1, 'true', null, {}]) {
    await assert.rejects(preview.scan({ ...defaults, includeActiveTasks }), { code: 'INVALID_PARAMS' });
  }
  for (const value of [null, [], {}, { ...defaults, dbFilePath: file }, { ...defaults, scanId: 'x' }]) {
    await assert.rejects(preview.scan(value), { code: 'INVALID_PARAMS' });
  }
  for (const archiveAgeMonths of ['7-days', 1, 3, 6]) {
    const result = await preview.scan({ archiveAgeMonths, includeActiveTasks: true });
    assert.equal(result.activeTaskCount, 1);
    assert.equal(result.messageCount, 3);
    assert.equal('scanId' in result, false);
  }
});

test('隔离读取只看 WAL 已提交内容，预览不触发清理、不修改消息或日志', async t => {
  const { db, file, preview, profile } = fixture(t);
  db.pragma('journal_mode = WAL');
  db.exec("INSERT INTO messages SELECT 'w','s','w','user','abc',NULL,NULL,NULL; BEGIN; DELETE FROM messages");
  const before = fs.readFileSync(file);
  const wal = fs.readFileSync(file + '-wal');
  const scan = await preview.scan({ ...defaults, includeActiveTasks: true });
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readFileSync(file + '-wal'), wal);
  db.exec('ROLLBACK');
  assert.deepEqual([scan.messageCount, scan.estimatedMessageBytes, scan.activeTaskCount], [4, 45, 1]);
  assert.equal(fs.existsSync(path.join(profile, 'db-slimming-request.json')), false);
  assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(), 5);
});

// 移植自 makecindy/cindy v0.1.198 databaseScanGrants.test.ts，Copyright 2026 XD Inc.，Apache-2.0。
test('独立预览估算缓存、工具结果和子任务记录的可回收空间，保留媒体和文件链接', async t => {
  const { db, preview, file } = fixture(t);
  const pad = 'z'.repeat(10 * 1024);
  const hashA = 'a'.repeat(64);
  db.exec(`
    ALTER TABLE sessions ADD COLUMN source TEXT;
    ALTER TABLE messages ADD COLUMN created_at INTEGER;
    UPDATE sessions SET source = 'user';
    UPDATE messages SET created_at = 100;
    CREATE TABLE chat_cache_messages (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE subagent_runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL, ended_at INTEGER, updated_at INTEGER);
    CREATE TABLE subagent_transcript_entries (sequence INTEGER PRIMARY KEY, run_id TEXT NOT NULL, entry TEXT NOT NULL);
    INSERT INTO sessions (id, status, updated_at, source) VALUES ('bot-aux', 'active', 9000000000000, 'bot');
    INSERT INTO messages (id, session_id, client_id, role, content, created_at)
    VALUES ('ctx-aux', 'bot-aux', 'ctx-aux', 'context_rebuild', '{}', 5000);
    INSERT INTO chat_cache_messages (id, payload) VALUES ('cc-1', '1234567890');
    INSERT INTO subagent_runs (id, session_id, status, ended_at, updated_at) VALUES ('run-1', 'bot-aux', 'completed', 2000, 2000);
    INSERT INTO subagent_transcript_entries (sequence, run_id, entry) VALUES (1, 'run-1', 'abcdef');
  `);
  const insertTool = db.prepare(
    "INSERT INTO messages (id, session_id, client_id, role, content, created_at) VALUES (?, 'bot-aux', ?, 'tool_result', ?, ?)",
  );
  insertTool.run('tr-plain', 'tr-plain', JSON.stringify({ output: pad }), 1000);
  insertTool.run('tr-process-media', 'tr-process-media', JSON.stringify({
    ok: true,
    cindy_process_media: [{ kind: 'image', url: `cindy-media://blobs/${hashA}.png` }],
    log: pad,
  }), 1100);
  insertTool.run('tr-file-link', 'tr-file-link', JSON.stringify({
    ok: true,
    text: `saved xdt-file:///tmp/out.pdf ${pad}`,
  }), 1200);

  const before = fs.readFileSync(file);
  const scan = await preview.scan(defaults);
  assert.equal(scan.auxReclaimableCount, 3);
  assert.ok(scan.auxReclaimableBytes && scan.auxReclaimableBytes > 9 * 1024 && scan.auxReclaimableBytes < 11 * 1024);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('扫描仅统计重建前可压缩的工具结果，不重复计算已纳入预览的活动任务', async t => {
  const { db, preview } = fixture(t);
  db.exec(`ALTER TABLE sessions ADD COLUMN source TEXT;
    ALTER TABLE messages ADD COLUMN created_at INTEGER;
    UPDATE sessions SET source = 'bot';
    INSERT INTO messages(id,session_id,client_id,role,content,created_at)
      SELECT id || '-rebuild', id, id, 'context_rebuild', '{}', 5000 FROM sessions;`);
  const insert = db.prepare('INSERT INTO messages(id,session_id,client_id,role,content,created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const large = '记录'.repeat(2000);
  const tool = (id: string, session: string, value: unknown, at = 1000) =>
    insert.run(id, session, id, 'tool_result', JSON.stringify(value), at);
  tool('archived', 's', large);
  tool('same-time', 'a', large, 5000);
  tool('small', 'a', '小记录');
  tool('wakeup', 'a', { ok: true, target_session_id: 'a', wake_kind: 'task', text: large });
  tool('unpreserved', 'a', { xdt_card_id: 'example', text: 'cindy-media://blobs/a.png ' + large });
  tool('compacted', 'a', { type: 'tool_result_compacted', version: 1, text: large });
  const empty = await preview.scan(defaults);
  assert.equal('auxReclaimableCount' in empty, false);
  assert.equal('auxReclaimableBytes' in empty, false);

  tool('card', 'a', { ok: true, result: { xdt_card_id: 'example', output: large } });
  tool('failure', 'f', { ok: false, errorCode: 'REQUEST_CANCELLED', detail: large });
  assert.equal((await preview.scan(defaults)).auxReclaimableCount, 2);
  const included = await preview.scan({ ...defaults, includeActiveTasks: true });
  assert.equal(included.activeTaskCount, 1);
  assert.equal(included.auxReclaimableCount, 1);
});

test('驻留预览重启接手后从原隔离库读取可回收空间，未改写原始结果', {
  skip: process.platform === 'win32', timeout: 20_000,
}, async t => {
  const box = createLifecycleSandbox();
  t.after(() => box.dispose());
  const first = await box.ensureResident();
  const id = randomUUID();
  assert.equal((await first.request('start', id)).type, 'running');
  await first.stop();

  // 只在两个隔离实例之间注入合成记录，使用现有资料结构，不新增表或迁移。
  const file = lifecycleFiles(box.profile)[0]!;
  const db = new Database(file, { fileMustExist: true });
  const raw = JSON.stringify({ output: '历史记录'.repeat(1000) });
  try {
    registerCjkSeg(db);
    db.exec(`INSERT INTO sessions(id, title, status, source, created_at, updated_at)
      VALUES ('bot', '离线记录', 'active', 'bot', 0, 5000)`);
    db.prepare(`INSERT INTO messages(id, session_id, client_id, role, content, created_at) VALUES
      ('tool', 'bot', 'tool', 'tool_result', ?, 1000),
      ('ctx', 'bot', 'ctx', 'context_rebuild', '{}', 5000)`).run(raw);
  } finally { db.close(); }

  const next = await box.ensureResident();
  assert.notEqual(first.instance, next.instance);
  assert.deepEqual((await next.request('list')).tasks?.map(item => item.taskId), [id]);
  const { result } = await next.request('collect', id);
  assert.ok(result && 'auxReclaimableCount' in result);
  assert.equal(result.auxReclaimableCount, 1);
  assert.equal(result.messageCount, 2);
  await next.stop();
  const saved = new Database(file, { readonly: true, fileMustExist: true });
  try {
    assert.equal(saved.prepare("SELECT content FROM messages WHERE id = 'tool'").pluck().get(), raw);
  } finally { saved.close(); }
});

for (const kind of ['replace', 'hardlink', 'symlink'] as const) {
  test('同路径换库或新增链接永久作废旧请求 ' + kind, { skip: kind === 'symlink' && process.platform === 'win32' }, async t => {
    const { db, preview, file } = fixture(t);
    db.close();
    const original = file + '.old';
    if (kind === 'hardlink') fs.linkSync(file, original);
    else {
      fs.renameSync(file, original);
      if (kind === 'symlink') fs.symlinkSync(original, file);
      else fs.copyFileSync(original, file);
    }
    await assert.rejects(preview.scan(defaults), { code: 'PRECONDITION_FAILED' });
    fs.unlinkSync(file);
    fs.renameSync(original, file);
    await assert.rejects(preview.scan(defaults), { code: 'PRECONDITION_FAILED' });
    assert.equal(preview.corrupt, false);
  });
}

test('缺表不误报损坏，真实损坏只阻断原始预览', async t => {
  const { db, preview } = fixture(t);
  db.exec('ALTER TABLE messages RENAME TO saved');
  await assert.rejects(preview.scan(defaults), { code: 'INTERNAL' });
  assert.equal(preview.corrupt, false);
  db.exec('ALTER TABLE saved RENAME TO messages');
  assert.equal((await preview.scan(defaults)).messageCount, 2);
  const page = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='messages'").pluck().get() as number;
  const size = db.pragma('page_size', { simple: true }) as number;
  assert.ok(page > 1 && size > 0);
  const fd = fs.openSync(db.name, 'r+');
  try { fs.writeSync(fd, Buffer.alloc(1), 0, 1, (page - 1) * size); }
  finally { fs.closeSync(fd); }
  await assert.rejects(preview.scan(defaults), { code: 'INTERNAL' });
  assert.equal(preview.corrupt, true);
  await assert.rejects(preview.scan(defaults), { code: 'PRECONDITION_FAILED' });
});

for (const reason of ['close', 'owner', 'swap']) {
  test('慢查询中拒绝重入，关闭、换号或换库后等子进程退出 ' + reason, { timeout: 10_000 }, async t => {
    const { db, file, preview, state } = fixture(t);
    db.exec(`ALTER TABLE messages RENAME TO saved;
      CREATE VIEW messages AS WITH RECURSIVE seq(n) AS
        (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 100000000)
        SELECT saved.* FROM saved CROSS JOIN seq;`);
    const reading = Promise.withResolvers<void>();
    const events: string[] = [];
    const phases = channel('cindy.host.database-scan');
    const observe = (message: unknown) => {
      const { phase } = message as { phase: string };
      events.push(phase);
      if (phase === 'reading') reading.resolve();
    };
    phases.subscribe(observe);
    t.after(() => { phases.unsubscribe(observe); });
    const scan = preview.scan(defaults);
    await Promise.race([reading.promise, scan.then(() => assert.fail('scan ended before reading'))]);
    await assert.rejects(preview.scan(defaults), { code: 'PRECONDITION_FAILED' });
    const rejected = assert.rejects(scan, { code: 'PRECONDITION_FAILED' });
    if (reason === 'close') await preview.drain();
    else if (reason === 'owner') state.current = false;
    else {
      db.close();
      fs.renameSync(file, file + '.old');
      fs.copyFileSync(file + '.old', file);
    }
    await rejected;
    assert.deepEqual(events, ['reading', 'closed']);
    assert.equal(preview.pendingCount, 0);
    assert.equal(preview.corrupt, false);
  });
}
