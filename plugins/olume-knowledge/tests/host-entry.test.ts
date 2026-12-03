import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFile(new URL('../main.js', import.meta.url), 'utf8');

test('Desktop Agent tool result returns its citation and uses only the selected provider method', async () => {
  const requests: Record<string, unknown>[] = [];
  const messages: Record<string, unknown>[] = [];
  let handler: (message: unknown) => Promise<void> = async () => {};
  const reference = { content: 'Approved excerpt', citation: '[GBrain · Operating policy]' };
  runInNewContext(await code, {
    BroadcastChannel: class { onmessage = undefined; },
    fetch: async (path: string) => {
      equal(path, '/secrets');
      return Response.json([{ key: 'gbrain_connection', saved: true, tail: '123a' }]);
    },
    cindy: {
      onHostMessage: (callback: typeof handler) => { handler = callback; },
      node: { request: async (request: Record<string, unknown>) => {
        requests.push(request);
        return { ok: true, result: { ok: true, value: reference } };
      } },
      send: (message: Record<string, unknown>) => messages.push(message),
    },
  });
  await handler({ type: 'tool-call', callId: 'task-call', tool: 'read_knowledge', args: { source: 'gbrain', nodeId: 'policy/operating', url: 'unused', credential: 'unused' } });
  equal(requests.length, 1);
  equal(requests[0].method, 'gbrain/read');
  equal(requests[0].callId, 'task-call');
  ok(!JSON.stringify(requests).includes('unused'));
  equal(messages.length, 1);
  equal(messages[0].type, 'tool-result');
  equal(messages[0].ok, true);
  deepEqual(messages[0].result, reference);
});

test('A removed connection suppresses a completed Worker result', async () => {
  let reads = 0;
  let handler: (message: unknown) => Promise<void> = async () => {};
  const messages: Record<string, unknown>[] = [];
  runInNewContext(await code, {
    BroadcastChannel: class { onmessage = undefined; },
    fetch: async () => Response.json([{ key: 'gbrain_connection', saved: ++reads === 1, tail: '123a' }]),
    cindy: {
      onHostMessage: (callback: typeof handler) => { handler = callback; },
      node: { request: async () => ({ ok: true, result: { ok: true, value: 'should not return' } }) },
      send: (message: Record<string, unknown>) => messages.push(message),
    },
  });
  await handler({ type: 'tool-call', callId: 'task-call', tool: 'read_knowledge', args: { source: 'gbrain', nodeId: 'policy/operating' } });
  equal(messages[0].ok, false);
  ok(!JSON.stringify(messages).includes('should not return'));
});
