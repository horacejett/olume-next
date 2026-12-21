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
  return { send, finish, child };
}

const isolated = { timeout: 40_000, skip: process.platform === 'win32' };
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
  const id = randomUUID();
  await send('not-json', false);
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
