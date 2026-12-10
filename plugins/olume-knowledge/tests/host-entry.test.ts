import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFile(new URL('../main.js', import.meta.url), 'utf8');
const stateModule = import(new URL('../connection-state.js', import.meta.url).href);
const before = '11111111-1111-1111-1111-111111111234';
const after = '22222222-2222-2222-2222-222222221234';

type State = 'ready' | 'changing' | 'disconnected';
type StateDatabase = { connections: Record<string, { state: State; generation: string }> };

async function setup(nodeResult: () => Promise<unknown>, initial?: StateDatabase) {
  let current = initial ?? { connections: { gbrain: { state: 'ready', generation: before } } };
  let queued: Promise<unknown> = Promise.resolve();
  const requests: Record<string, unknown>[] = [];
  const messages: Record<string, unknown>[] = [];
  let handler: (message: unknown) => Promise<void> = async () => {};
  const fetcher = async (path: string, init?: RequestInit) => {
    equal(path, '/kv');
    if (init?.method === 'PUT') {
      current = JSON.parse(String(init.body));
      return new Response(null, { status: 204 });
    }
    return Response.json(current);
  };
  const locks = { request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
    const result = queued.then(callback);
    queued = result.catch(() => {});
    return result;
  } };
  runInNewContext((await code).replace("import('./connection-state.js')", 'connectionStateModule'), {
    BroadcastChannel: class { onmessage = undefined; },
    connectionStateModule: stateModule,
    fetch: fetcher,
    navigator: { locks },
    cindy: {
      onHostMessage: (callback: typeof handler) => { handler = callback; },
      node: { request: async (request: Record<string, unknown>) => {
        requests.push(request);
        return nodeResult();
      } },
      send: (message: Record<string, unknown>) => messages.push(message),
    },
  });
  return {
    fetcher, locks, requests, messages, state: () => current,
    call: (tool: string, args: Record<string, unknown>) => handler({
      type: 'tool-call', callId: 'task-call', tool, args,
    }),
    invoke: () => handler({ type: 'tool-call', callId: 'task-call', tool: 'read_knowledge', args: {
      source: 'gbrain', nodeId: 'policy/operating', url: 'unused', credential: 'unused', generation: 'unused',
    } }),
  };
}

const reference = { content: 'Approved excerpt', citation: '[GBrain · Operating policy]' };
const toolResult = { ok: true, result: { ok: true, value: reference } };

test('Desktop Agent invokes only the selected provider and trusted connection generation', async () => {
  const fixture = await setup(async () => toolResult);
  await fixture.invoke();
  equal(fixture.requests.length, 1);
  equal(fixture.requests[0].method, 'gbrain/read');
  equal(fixture.requests[0].callId, 'task-call');
  equal((fixture.requests[0].params as { generation: string }).generation, before);
  ok(!JSON.stringify(fixture.requests).includes('unused'));
  equal(fixture.messages.length, 1);
  equal(fixture.messages[0].type, 'tool-result');
  equal(fixture.messages[0].ok, true);
  deepEqual(fixture.messages[0].result, reference);
});

for (const enabled of [true, false]) {
  test(`${enabled ? 'Same-tail replacement' : 'Deletion'} blocks the previous connection result even during the vault mutation`, async () => {
    const started = Promise.withResolvers<void>();
    const finishQuery = Promise.withResolvers<void>();
    const vaultStarted = Promise.withResolvers<void>();
    const finishVault = Promise.withResolvers<void>();
    const fixture = await setup(async () => {
      started.resolve();
      await finishQuery.promise;
      return toolResult;
    });
    const running = fixture.invoke();
    await started.promise;
    const { changeConnection } = await stateModule;
    const changing = changeConnection({ fetcher: fixture.fetcher, locks: fixture.locks, source: 'gbrain', generation: after, enabled,
      commit: async () => { vaultStarted.resolve(); await finishVault.promise; },
    });
    await vaultStarted.promise;
    equal(fixture.state().connections.gbrain.state, 'changing');
    finishQuery.resolve();
    equal(fixture.messages.length, 0);
    finishVault.resolve();
    await Promise.all([changing, running]);
    equal(fixture.messages[0].ok, false);
    ok(!JSON.stringify(fixture.messages).includes(reference.content));
    equal(fixture.state().connections.gbrain.generation, after);
    equal(fixture.state().connections.gbrain.state, enabled ? 'ready' : 'disconnected');
  });
}

test('A failed vault update leaves the connection unavailable until it can be saved or removed', async () => {
  const fixture = await setup(async () => toolResult);
  const { changeConnection } = await stateModule;
  await rejects(changeConnection({ fetcher: fixture.fetcher, locks: fixture.locks, source: 'gbrain', generation: after,
    enabled: true, commit: async () => { throw new Error('vault error'); },
  }), /vault error/u);
  await fixture.invoke();
  equal(fixture.requests.length, 0);
  equal(fixture.messages[0].ok, false);
  equal(fixture.state().connections.gbrain.state, 'changing');
});

test('Disable and re-enable preserve a credential but never return an earlier response', async () => {
  const started = Promise.withResolvers<void>();
  const respond = Promise.withResolvers<void>();
  const fixture = await setup(async () => {
    started.resolve();
    await respond.promise;
    return toolResult;
  });
  const running = fixture.invoke();
  await started.promise;
  const { setConnectionEnabled } = await stateModule;
  for (const [enabled, epoch] of [[false, 'disabled'], [true, 'reenabled']] as const) {
    await setConnectionEnabled({ fetcher: fixture.fetcher, locks: fixture.locks, source: 'gbrain', generation: before, enabled, epoch });
  }
  equal(fixture.state().connections.gbrain.generation, before);
  respond.resolve();
  await running;
  equal(fixture.messages[0].ok, false);
  ok(!JSON.stringify(fixture.messages).includes(reference.content));
});

test('desktop resource palette returns metadata and resolves only an identical source generation', async () => {
  const search = await setup(async () => ({ ok: true, result: { ok: true, value: [
    { nodeId: 'policy/operating', title: 'Operating policy', excerpt: 'fixture private excerpt' },
  ] } }));
  await search.call('search_knowledge_resources', { query: 'policy' });
  equal(search.requests[0].method, 'gbrain/search');
  const resourceId = `gbrain:${before}:policy/operating`;
  ok(JSON.stringify(search.messages[0]).includes(resourceId));
  ok(!JSON.stringify(search.messages[0]).includes('fixture private excerpt'));
  const read = await setup(async () => toolResult);
  await read.call('resolve_knowledge_resource', { resourceId });
  equal(read.requests[0].method, 'gbrain/read');
  equal((read.requests[0].params as { nodeId: string }).nodeId, 'policy/operating');
  equal(read.messages[0].ok, true);
  await read.call('resolve_knowledge_resource', { resourceId: `gbrain:${after}:policy/operating` });
  equal(read.requests.length, 1);
  equal(read.messages[1].ok, false);
});
