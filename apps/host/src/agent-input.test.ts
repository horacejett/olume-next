// OLUME 修改自 Cindy v0.1.192 agentInputQueueSnapshotsPersistence.test.ts（Apache-2.0）。
// DB 专项使用真实 SQLite 写入入口和事务触发器，在 SQL 已执行、提交前撤销写者权限。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import { MAKER_INVOKE } from '../../desktop/src/main/maker-ipc/channels.js';
import { createIsolatedTaskService } from './isolated-task-service.js';
import { createStorageFixture } from './test-support/storage-profile.js';

async function fixture(t: TestContext) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-paused-')));
  const db = new Database(createStorageFixture(root), { fileMustExist: true });
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  let current = true;
  const dispatch = createIsolatedTaskService({
    db, check() { if (!current) throw new Error('writer changed'); },
  }, root);
  const id = randomUUID();
  const clientId = randomUUID();
  await dispatch('isolated-cli', MAKER_INVOKE.CREATE_SESSION, [{
    id, title: '测试任务', workspaceKind: 'dialogue', agentKind: 'claude-code', model: 'test-model',
  }]);
  const invoke = (channel: string, ...args: unknown[]) => dispatch('isolated-cli', channel, [id, ...args]);
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: 'original' });
  const read = db.prepare<[string], string>('SELECT payload FROM agent_input_queue_snapshots WHERE session_id = ?').pluck();
  return { db, id, clientId, invoke, payload: () => read.get(id), revoke() { current = false; } };
}

test('写入或删除后、事务提交前失去权限会回滚，保留原快照', async t => {
  for (const op of ['UPDATE', 'DELETE']) {
    const { db, invoke, clientId, payload, revoke } = await fixture(t);
    const original = payload();
    assert.ok(original);
    db.function('revoke_writer', { directOnly: false }, () => { revoke(); return 1; });
    db.exec(`CREATE TEMP TRIGGER revoke_after_write AFTER ${op} ON agent_input_queue_snapshots
      BEGIN SELECT revoke_writer(); END;`);
    const mutation = op === 'UPDATE'
      ? invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, clientId, 'edited')
      : invoke(MAKER_INVOKE.INPUT_REMOVE, clientId);
    await assert.rejects(mutation, /writer changed/);
    assert.equal(payload(), original);
  }
});

test('暂停标记与输入分开落盘，损坏或其他版本快照不被覆盖，清空后删除整行', async t => {
  const { db, id, invoke, clientId, payload } = await fixture(t);
  const original = payload();
  assert.ok(original);
  const [item, marker] = JSON.parse(original);
  const encoded = (patch: Record<string, unknown>) => JSON.stringify([{ ...item, ...patch }, marker]);
  assert.deepEqual(marker, { type: 'queue-user-paused', version: 1 });
  assert.equal(item.clientId, clientId);
  const replace = db.prepare('UPDATE agent_input_queue_snapshots SET payload = ? WHERE session_id = ?');
  const unsupported = [
    '{', JSON.stringify([item]), JSON.stringify([marker]), JSON.stringify([item, { ...marker, version: 2 }]),
    JSON.stringify([item, marker, { type: 'unrecognized' }]), JSON.stringify([item, item, marker]),
    encoded({ chatMessage: {} }), encoded({ origin: { kind: 'scheduler' } }),
    encoded({ text: '[UI_ACTION_TRIGGER]hidden' }), encoded({ silent: true }),
    encoded({ chatMessage: { ...item.chatMessage, files: [{ name: 'example', path: 'example' }] } }),
  ];
  for (const raw of unsupported) {
    replace.run(raw, id);
    await assert.rejects(invoke(MAKER_INVOKE.INPUT_GET_PROJECTION), { code: 'PRECONDITION_FAILED' });
    await assert.rejects(invoke(MAKER_INVOKE.INPUT_REMOVE, clientId), { code: 'PRECONDITION_FAILED' });
    assert.equal(payload(), raw);
  }
  replace.run(original, id);
  await invoke(MAKER_INVOKE.INPUT_REMOVE, clientId);
  assert.equal(payload(), undefined);
});

test('超过上游快照上限时保留原记录，同一编号可以缩短后重试', async t => {
  const { invoke, payload } = await fixture(t);
  const original = payload();
  const clientId = randomUUID();
  await assert.rejects(invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: 'x'.repeat(16 * 1024 * 1024 + 1) }), /16 MB/);
  assert.equal(payload(), original);
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: '缩短重试' });
  assert.notEqual(payload(), original);
});

// 上游 agentInputQueue.test.ts 的隐藏编号用例，在真实 Host 调用边界验证保留前缀和重试。
test('输入编号可沿用原客户端格式，系统消息和伪造的来源不进入用户队列', async t => {
  const { invoke, payload } = await fixture(t);
  const original = payload();
  const clientId = 'queued-1';
  for (const item of [
    { clientId: 'remote-exec-bg:7', text: 'test' },
    { clientId: 'question-reply:answered:42', text: 'test' },
    { clientId, text: '[UI_ACTION_TRIGGER]hidden' },
    { clientId, text: 'test', origin: { kind: 'scheduler' } },
    { clientId, text: 'test', createOpts: { workingDir: '../' } },
  ]) {
    await assert.rejects(invoke(MAKER_INVOKE.INPUT_ENQUEUE, item));
    assert.equal(payload(), original);
  }
  const first = await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: '{"text":"draft"}' });
  await assert.rejects(invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, clientId, '[UI_ACTION_TRIGGER]hidden'));
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_GET_PROJECTION), first);
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: 'retry' }), first);
  await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, clientId, '文本修订');
  const saved = payload();
  assert.ok(saved);
  const [, edited] = JSON.parse(saved);
  assert.equal(edited.text, '文本修订');
  assert.equal(edited.persistedContent, edited.text);
  assert.equal(edited.chatMessage.content, edited.text);
  await invoke(MAKER_INVOKE.INPUT_REMOVE, clientId);
  assert.equal(payload(), original);
});
