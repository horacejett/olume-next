// Copyright 2026 XD Inc. Apache-2.0。移植自 v0.1.206 events.test.mjs。
// 隔离 Host 回环测试。覆盖回放、游标丢失和已授权客户端的失联撤销，旧的 POST 测试不经过 SSE。

import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createHostFrameDecoder } from '../../../packages/maker-shared/src/hostEventStream.js';

import { createEventHub } from './events.mjs';
import { createHostServer } from './server.mjs';

const TOKEN = 'test-token-value';

test('createEventHub assigns monotonic sequence IDs and supports getEventsSince', () => {
  const hub = createEventHub();
  assert.equal(hub.currentSeq(), 0);

  const e1 = hub.publish({ type: 'session_changed', sessionId: 's1', status: 'active' });
  const e2 = hub.publish({ type: 'message_created', sessionId: 's1', messageId: 'm1' });
  const e3 = hub.publish({ type: 'settings_changed', domain: 'appearance', value: { theme: 'dark' } });

  assert.equal(e1.seq, 1);
  assert.equal(e2.seq, 2);
  assert.equal(e3.seq, 3);
  assert.equal(hub.currentSeq(), 3);

  const since1 = hub.getEventsSince(1);
  assert.equal(since1.length, 2);
  assert.equal(since1[0].seq, 2);
  assert.equal(since1[1].seq, 3);

  const sinceAll = hub.getEventsSince(0);
  assert.equal(sinceAll.length, 3);

  const sinceFuture = hub.getEventsSince(10);
  assert.equal(sinceFuture.length, 0);
});

test('versioned replay distinguishes complete history, restart, overflow and bad cursors', () => {
  const hub = createEventHub();
  const initial = hub.replay({});
  assert.equal(initial.reason, 'initial');
  for (let n = 0; n < 1002; n++) hub.publish({ type: 'test' });
  const runtime = initial.runtime;
  assert.equal(hub.replay({ runtime, since: '1' }).reason, 'history-lost');
  assert.equal(hub.replay({ runtime, since: '2' }).events.length, 1000);
  assert.equal(hub.replay({ runtime, since: '1001' }).events[0].seq, 1002);
  for (const since of ['-1', '1.5', 'no', '1003', '9007199254740993']) {
    assert.equal(hub.replay({ runtime, since }).reason, 'invalid-cursor');
  }
  const restarted = createEventHub();
  for (let n = 0; n < 1003; n++) restarted.publish({ type: 'test' });
  assert.equal(restarted.replay({ runtime, since: '1002' }).reason, 'restarted');
  hub.clear();
  assert.equal(hub.replay({ runtime, since: '1001' }).reason, 'history-lost');
  assert.deepEqual(hub.replay({ runtime, since: '1002' }).events, []);
});

test('v2 回放只提供同账号同代次的队列变更，恢复后续收，撤销即断开', { timeout: 5000 }, async t => {
  const hub = createEventHub();
  const owner = { dataOwnerId: 'isolated-probe', ownerGeneration: 3 };
  const instanceId = 'test-instance';
  const server = createHostServer({
    token: TOKEN, events: hub, instanceId, readSessionOwnerStamp: () => owner,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/events?protocol=2';
  const headers = {
    authorization: 'Bearer ' + TOKEN, 'x-cindy-host-instance': instanceId,
    'x-cindy-host-owner': owner.dataOwnerId, 'x-cindy-host-owner-generation': String(owner.ownerGeneration),
  };
  for (const [extra, expected] of [
    [{ authorization: '' }, 401], [{ 'x-cindy-host-instance': '' }, 409], [{ 'x-cindy-host-instance': 'different' }, 409],
    [{ 'x-cindy-host-owner': 'other' }, 409], [{ 'x-cindy-host-owner-generation': '2' }, 409],
    [{ origin: new URL(url).origin }, 403], [{ cookie: 'synthetic' }, 403],
  ] as const) {
    const response = await fetch(url, { headers: { ...headers, ...extra } });
    assert.equal(response.status, expected);
    await response.body?.cancel();
  }
  assert.equal(hub.size(), 0);
  const runtime = hub.replay({}).runtime;
  const queue = { type: 'input_projection', sessionId: 's1', ownerStamp: { ...owner } };
  hub.publish({ ...queue, projection: { text: '不能通过广播传递的内容' } });
  hub.publish({ ...queue, ownerStamp: { ...owner, ownerGeneration: 2 } });
  hub.publish({ type: 'session_changed', sessionId: 's1' });
  const response = await fetch(url + '&since=0&runtime=' + runtime, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-cindy-event-protocol'), '2');
  const reader = response.body!.getReader();
  const frames: Record<string, unknown>[] = [];
  const decode = createHostFrameDecoder(frame => frames.push(frame));
  async function receive(n: number) {
    while (frames.length < n) {
      const part = await reader.read();
      assert.ok(!part.done);
      decode(part.value);
    }
  }
  await receive(5);
  const cursor = { type: 'host_stream', runtime, seq: 3, reason: null };
  assert.deepEqual(frames, [{ ...cursor, phase: 'start' }, { ...queue, seq: 1 },
    { type: 'host_event_hidden', seq: 2 }, { type: 'host_event_hidden', seq: 3 }, { ...cursor, phase: 'ready' }]);
  hub.publish(queue);
  await receive(6);
  assert.deepEqual(frames[5], { ...queue, seq: 4 });
  owner.ownerGeneration++;
  hub.publish({ ...queue, ownerStamp: owner });
  assert.equal((await reader.read()).done, true);
  assert.equal(hub.size(), 0);
});

test('Host 开始交接就结束 SSE，重复停止共用同一次排空结果', { timeout: 5000 }, async t => {
  const hub = createEventHub();
  const owner = { dataOwnerId: 'isolated-probe', ownerGeneration: 3 };
  const server = createHostServer({
    token: TOKEN, events: hub, instanceId: 'test-instance', readSessionOwnerStamp: () => owner,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const handoff = Promise.withResolvers<void>();
  t.after(() => { handoff.resolve(); server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const response = await fetch('http://127.0.0.1:' + address.port + '/events?protocol=2', {
    headers: {
      authorization: 'Bearer ' + TOKEN, 'x-cindy-host-instance': 'test-instance',
      'x-cindy-host-owner': owner.dataOwnerId, 'x-cindy-host-owner-generation': String(owner.ownerGeneration),
    },
  });
  assert.equal(response.status, 200);
  assert.equal(hub.size(), 1);
  const stop = server.stopAccepting(handoff.promise);
  assert.equal(server.stopAccepting(Promise.resolve()), stop);
  assert.match(await response.text(), /host_stream/);
  assert.equal(hub.size(), 0);
  handoff.resolve();
  const outcome = await stop;
  assert.deepEqual(outcome, { drained: true });
  assert.ok(Object.isFrozen(outcome));
});
