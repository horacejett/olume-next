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
import { INPUT_MERGE, INPUT_SET_HOLD } from './agent/paused-input.js';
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
  const changed: string[] = [];
  const dispatch = createIsolatedTaskService({
    db, check() { if (!current) throw new Error('writer changed'); },
  }, root, id => changed.push(id));
  const id = randomUUID();
  const clientId = randomUUID();
  await dispatch('isolated-cli', MAKER_INVOKE.CREATE_SESSION, [{
    id, title: '测试任务', workspaceKind: 'dialogue', agentKind: 'claude-code', model: 'test-model',
  }]);
  const invoke = (channel: string, ...args: unknown[]) => dispatch('isolated-cli', channel, [id, ...args]);
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: 'original' });
  const read = db.prepare<[string], string>('SELECT payload FROM agent_input_queue_snapshots WHERE session_id = ?').pluck();
  const payload = () => read.get(id);
  const move = (key: string, index: number, opts?: object) => invoke(MAKER_INVOKE.INPUT_MOVE, key, index, opts);
  const order = () => JSON.parse(payload()!).slice(0, -1).map((item: { clientId: string }) => item.clientId);
  return { db, id, clientId, invoke, payload, move, order, changed, revoke() { current = false; } };
}

test('写入或删除后、事务提交前失去权限会回滚，保留原快照', async t => {
  for (const [op, channel, ...args] of [
    ['UPDATE', MAKER_INVOKE.INPUT_UPDATE_TEXT, 'edited'],
    ['UPDATE', INPUT_SET_HOLD, {}],
    ['DELETE', MAKER_INVOKE.INPUT_REMOVE],
  ] as const) {
    const { db, id, invoke, clientId, payload, changed, revoke } = await fixture(t);
    const original = payload();
    assert.ok(original);
    db.function('revoke_writer', { directOnly: false }, () => { revoke(); return 1; });
    db.exec(`CREATE TEMP TRIGGER revoke_after_write AFTER ${op} ON agent_input_queue_snapshots
      BEGIN SELECT revoke_writer(); END;`);
    await assert.rejects(invoke(channel, clientId, ...args), /writer changed/);
    assert.equal(payload(), original);
    assert.deepEqual(changed, [id]); // 只发布初次成功的入队，回滚不可广播。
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
    encoded({ held: 'true' }), encoded({ held: false }),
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
    { clientId, text: 'test', held: true },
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

// 改自 Cindy v0.1.198 input-queue.test.mjs 的 setHold（Copyright 2026 XD Inc.，Apache-2.0）。
// DB 专项用 Host 入口验证旧整队暂停用例缺少的两条暂缓输入。只解除第二条不能影响第一条或恢复派发。
test('单条暂缓可独立解除，编辑和定向重试不会更改其他输入的暂停状态', async t => {
  const { id, clientId, invoke, payload } = await fixture(t);
  const second = { clientId: 'b', text: '第二条' };
  const third = { clientId: 'c', text: '第三条' };
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, second);
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, third);
  await invoke(INPUT_SET_HOLD, clientId, {});
  await invoke(INPUT_SET_HOLD, 'b', {});
  const first = { clientId, text: '第一条修订' };
  const snapshot = { sessionId: id, queuePaused: true, turnInProgress: false };
  const held = [{ ...first, held: true }, { ...second, held: true }, third];
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, clientId, first.text), {
    ...snapshot, pendingQueue: held,
  });
  const saved = payload();
  assert.ok(saved);
  for (const options of [
    { releaseClientId: '' }, { releaseClientId: 42 }, { releaseClientId: ' b' },
    { releaseClientId: 'x'.repeat(257) }, { releaseClientId: null }, { releaseId: 'b' }, [],
  ]) {
    await assert.rejects(invoke(INPUT_SET_HOLD, null, options), { code: 'INVALID_PARAMS' });
  }
  await assert.rejects(invoke(INPUT_SET_HOLD, 'b', { releaseClientId: clientId }), { code: 'INVALID_PARAMS' });
  assert.equal(payload(), saved);

  const release = (releaseClientId: string) => invoke(INPUT_SET_HOLD, null, { releaseClientId });
  const capability = { ...snapshot, queueHoldPerMessage: true };
  const targeted = { ...capability, pendingQueue: [held[0], second, third] };
  assert.deepEqual(await release('b'), targeted);
  assert.deepEqual(await release('b'), targeted);
  assert.deepEqual(await release('missing'), targeted);
  assert.deepEqual(await invoke(INPUT_SET_HOLD, null, {}), { ...capability, pendingQueue: [first, second, third] });
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_GET_PROJECTION), {
    ...snapshot, pendingQueue: [first, second, third],
  });
});

test('旧输入编号仍可编辑移除，无法定向解除的编号不能进入单条暂缓', async t => {
  const { invoke, clientId, payload } = await fixture(t);
  await invoke(INPUT_SET_HOLD, clientId, {});
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId: 'b c', text: '兼容旧输入' });
  const before = payload();
  await assert.rejects(invoke(INPUT_SET_HOLD, 'b c', {}), { code: 'INVALID_PARAMS' });
  assert.equal(payload(), before);
  await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, 'b c', '已修订');
  await invoke(MAKER_INVOKE.INPUT_REMOVE, 'b c');
  assert.equal(JSON.parse(payload()!)[0].held, true);
});

// 移植 Cindy v0.1.198 Host ipc-bindings/input-queue-move.test.ts、input-queue.test.mjs:2534
// 和 agent-input-coordinator.test.ts 的手动合并用例（Copyright 2026 XD Inc.，Apache-2.0）。
// DB 专项。原暂缓用例未覆盖改序后沿用旧顺序合并、跨越暂缓项、提交前撤权等场景。
test('本机移动按原插入点持久化，过期顺序不能合并，合并保留首条编号与接收时间', async t => {
  const { invoke, clientId, id, payload, db, revoke, move, order } = await fixture(t);
  for (const key of ['b', 'c']) await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId: key, text: key });
  const initial = JSON.parse(payload()!);
  await move('b', 0, { expectedClearBoundaryMs: null });
  assert.deepEqual(order(), ['b', clientId, 'c']);
  const before = payload();
  await move('missing', 0);
  for (const index of [NaN, Infinity]) {
    await assert.rejects(move('b', index), { code: 'INVALID_PARAMS' });
  }
  await assert.rejects(move(clientId, 0, { expectedClearBoundaryMs: 2 }), /CLEARED/);
  const missingMiddle = ['b'];
  missingMiddle[2] = 'c';
  const missingFirst = new Array<string>(2);
  missingFirst[1] = 'c';
  for (const invalid of [['b', 'b'], missingMiddle, missingFirst, ['b']]) {
    await assert.rejects(invoke(INPUT_MERGE, invalid), { code: 'INVALID_PARAMS' });
  }
  for (const invalid of [['b', 'c'], [clientId, 'b']]) {
    await assert.rejects(invoke(INPUT_MERGE, invalid), { code: 'PRECONDITION_FAILED' });
  }
  await assert.rejects(invoke(INPUT_MERGE, ['b', clientId], { expectedClearBoundaryMs: -1 }), { code: 'INVALID_PARAMS' });
  assert.equal(payload(), before);
  const merged = await invoke(INPUT_MERGE, ['b', clientId], { expectedClearBoundaryMs: null });
  assert.deepEqual(merged, {
    sessionId: id, queuePaused: true, turnInProgress: false,
    pendingQueue: [{ clientId: 'b', text: 'b\n\noriginal' }, { clientId: 'c', text: 'c' }],
  });
  const [saved] = JSON.parse(payload()!);
  assert.equal(saved.text, saved.chatMessage.content);
  assert.equal(saved.persistedContent, saved.text);
  assert.equal(saved.hostAcceptedAtMs, initial[1].hostAcceptedAtMs);
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_GET_PROJECTION), merged);
  await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, 'b', '改过的合并文本');
  await invoke(MAKER_INVOKE.INPUT_MOVE, 'b', 2);
  assert.deepEqual(order(), ['c', 'b']);
  const previous = payload();
  db.function('revoke_writer', { directOnly: false }, () => { revoke(); return 1; });
  db.exec('CREATE TEMP TRIGGER revoke_after_merge AFTER UPDATE ON agent_input_queue_snapshots BEGIN SELECT revoke_writer(); END;');
  await assert.rejects(invoke(INPUT_MERGE, ['c', 'b']), /writer changed/);
  assert.equal(payload(), previous);
});

test('暂缓、命令和不同执行配置不可合并，普通相邻输入可在暂缓项之后合并', async t => {
  const { invoke, id, clientId, db, payload } = await fixture(t);
  await invoke(INPUT_SET_HOLD, clientId, {});
  for (const key of ['a', 'b']) await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId: key, text: key });
  const before = payload();
  await assert.rejects(invoke(INPUT_MERGE, [clientId, 'a']), { code: 'PRECONDITION_FAILED' });
  assert.equal(payload(), before);
  await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, 'b', ' /help');
  await assert.rejects(invoke(INPUT_MERGE, ['a', 'b']), { code: 'PRECONDITION_FAILED' });
  await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, 'b', 'b');
  db.prepare('UPDATE sessions SET model = ? WHERE id = ?').run('other', id);
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId: 'c', text: 'c' });
  await assert.rejects(invoke(INPUT_MERGE, ['b', 'c']), { code: 'PRECONDITION_FAILED' });
  await invoke(INPUT_MERGE, ['a', 'b']);
  const after = payload();
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_GET_PROJECTION), {
    sessionId: id, queuePaused: true, turnInProgress: false,
    pendingQueue: [{ clientId, text: 'original', held: true }, { clientId: 'a', text: 'a\n\nb' }, { clientId: 'c', text: 'c' }],
  });
  await assert.rejects(invoke(INPUT_MERGE, ['a', 'b']), { code: 'PRECONDITION_FAILED' });
  assert.equal(payload(), after);
});

// DB 专项，对应上游 agent-input-coordinator.test.ts:16624 和 snapshot-db-dedup。
// 模拟清除或提交消息后、覆盖旧快照前崩溃，先前的暂停标记检查不能阻止旧输入再次出现。
test('恢复时排除已清除、无回执时间和已提交输入，旧窗口编辑不能覆盖清除后的队列', async t => {
  const { db, id, invoke, payload } = await fixture(t);
  const [entry, marker] = JSON.parse(payload()!);
  const row = (key: string, hostAcceptedAtMs?: number) => ({
    ...entry, clientId: key, hostAcceptedAtMs, chatMessage: { ...entry.chatMessage, clientId: key },
  });
  db.prepare('UPDATE sessions SET cleared_at = 2000 WHERE id = ?').run(id);
  db.prepare("INSERT INTO messages(id, session_id, client_id, role, content, created_at) VALUES (?, ?, 'sent', 'user', '已提交', 2002)")
    .run(randomUUID(), id);
  const original = JSON.stringify([
    row('old', 1999), row('at-clear', 2000), row('missing'), row('sent', 2002), row('fresh', 2001), marker,
  ]);
  db.prepare('UPDATE agent_input_queue_snapshots SET payload = ? WHERE session_id = ?').run(original, id);
  const expected = {
    sessionId: id, queuePaused: true, turnInProgress: false, clearBoundaryMs: 2000,
    pendingQueue: [{ clientId: 'fresh', text: 'original' }],
  };
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_GET_PROJECTION), expected);
  assert.deepEqual(await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId: 'sent', text: '重试' }), expected);
  assert.equal(payload(), original);
  const mutations: [string, ...unknown[]][] = [
    [MAKER_INVOKE.INPUT_MOVE, 'fresh', 0],
    [MAKER_INVOKE.INPUT_ENQUEUE, { clientId: 'other', text: '之前窗口的输入' }],
    [MAKER_INVOKE.INPUT_UPDATE_TEXT, 'fresh', '之前窗口的修改'],
    [MAKER_INVOKE.INPUT_REMOVE, 'fresh'],
    [INPUT_SET_HOLD, 'fresh'],
  ];
  for (const [channel, ...args] of mutations) {
    await assert.rejects(invoke(channel, ...args, { expectedClearBoundaryMs: null }), /CLEARED/);
    await assert.rejects(invoke(channel, ...args, { unexpected: true }), { code: 'INVALID_PARAMS' });
  }
  assert.equal(payload(), original);
  await invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, 'fresh', '已改', { expectedClearBoundaryMs: 2000 });
  const [fresh, paused] = JSON.parse(payload()!);
  assert.equal(fresh.clientId, 'fresh');
  assert.equal(fresh.hostAcceptedAtMs, 2001);
  assert.deepEqual(paused, marker);
});

// 对应 v198 Host agent/input-queue.test.mjs:2547。DB 专项中复现拖动期间相邻输入被移除，
// 已过期的目标下标不得覆盖仍有效的锚点，目标锚点消失时也不能退回旧下标。
test('按当前队列的相邻输入移动，拒绝歧义、自身或已消失的锚点', async t => {
  const { invoke, payload, clientId, move, order } = await fixture(t);
  for (const id of ['c', 'd', 'e']) await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId: id, text: id });
  await invoke(MAKER_INVOKE.INPUT_REMOVE, clientId);
  await move('e', 2, { beforeClientId: 'd', expectedClearBoundaryMs: null });
  assert.deepEqual(order(), ['c', 'e', 'd']);
  const before = payload();
  await assert.rejects(move('d', 0, { beforeClientId: clientId }), { code: 'PRECONDITION_FAILED', message: /QUEUE_MOVE_ANCHOR_STALE/ });
  for (const opts of [{ beforeClientId: 'c', afterClientId: 'e' }, { afterClientId: 'd' }, { beforeClientId: ' c' }]) {
    await assert.rejects(move('d', 0, opts), { code: 'INVALID_PARAMS' });
  }
  await assert.rejects(move('d', 0, { beforeClientId: 'c', expectedClearBoundaryMs: 12345 }),
    { code: 'PRECONDITION_FAILED', message: /REMOTE_OPTIMISTIC_INPUT_CLEARED/ });
  await assert.rejects(invoke(INPUT_SET_HOLD, 'e', { expectedClearBoundaryMs: 12345 }), /REMOTE_OPTIMISTIC_INPUT_CLEARED/);
  await move('c', 1);
  assert.equal(payload(), before);
  await move('c', 0, { afterClientId: 'e' });
  assert.deepEqual(order(), ['e', 'c', 'd']);
});

// 真实 SQLite 写入。只有持久化提交后才通知，不把读取转成新的刷新循环。
test('重复入队、投影读取及无效移动不会再次通知专窗', async t => {
  const { id, invoke, clientId, changed, move } = await fixture(t);
  await invoke(MAKER_INVOKE.INPUT_GET_PROJECTION);
  await invoke(MAKER_INVOKE.INPUT_ENQUEUE, { clientId, text: 'duplicate' });
  await move(clientId, 0);
  assert.deepEqual(changed, [id]);
  await invoke(INPUT_SET_HOLD, clientId, {});
  await invoke(INPUT_SET_HOLD, clientId, {});
  await invoke(MAKER_INVOKE.INPUT_REMOVE, clientId);
  assert.deepEqual(changed, [id, id, id]);
});
