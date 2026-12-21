import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createLifecycleSandbox } from '../src/test-support/launch.js';

if (process.argv.length !== 2) throw new Error('驻留验证不接受外部数据库、账号或启动参数');
const sandbox = createLifecycleSandbox();
try {
  const host = await sandbox.ensureResident();
  const id = randomUUID();
  assert.equal((await host.request('start', id)).type, 'running');
  const reused = await sandbox.ensureResident();
  assert.equal(reused.started, false);
  assert.equal(reused.instance, host.instance);
  assert.deepEqual((await reused.request('list')).tasks?.map(task => task.taskId), [id]);
  await host.stop();

  const next = await sandbox.ensureResident();
  assert.notEqual(next.instance, host.instance);
  assert.deepEqual((await next.request('list')).tasks?.map(task => task.taskId), [id]);
  const result = await next.request('collect', id);
  assert.equal(result.type, 'completed');
  assert.equal(result.result?.messageCount, 2);
  assert.deepEqual((await next.request('list')).tasks, []);
  await next.stop();
  console.log(JSON.stringify({ reused: true, recovered: 1, completed: 1, result: result.result }));
} finally {
  await sandbox.dispose();
}
