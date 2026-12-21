import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDetachedSandbox } from '../src/test-support/detached.js';

if (process.argv.length !== 2) throw new Error('独立后台验证不接受外部路径、命令或账号');
const sandbox = createDetachedSandbox();
try {
  const first = await sandbox.attach();
  const id = randomUUID();
  assert.equal((await sandbox.request('start', id)).type, 'running');
  const second = await sandbox.attach();
  assert.equal(first.started, true);
  assert.equal(second.started, false);
  assert.equal(first.pid, second.pid);
  assert.equal(first.instanceId, second.instanceId);
  const result = await sandbox.request('collect', id);
  assert.equal(result.type, 'completed');
  assert.equal(result.result?.messageCount, 2);
  await sandbox.stop();
  console.log(JSON.stringify({ launched: true, reattached: true, completed: 1, stopped: true }));
} finally {
  await sandbox.dispose();
}
