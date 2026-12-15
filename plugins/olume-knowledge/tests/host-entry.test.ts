import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { handleGhostSecretsRequest } from '../../../apps/desktop/src/main/cindy-brain/runtime/ghostSecretsEndpoint.js';
import { renderSourceManager } from '../source-view.js';

const code = readFile(new URL('../main.js', import.meta.url), 'utf8');
const stateModule = import(new URL('../connection-state.js', import.meta.url).href);
const localeModule = import(new URL('../locale.js', import.meta.url).href);
const referencesModule = import(new URL('../resource-reference.js', import.meta.url).href);
const before = '11111111-1111-1111-1111-111111111234';
const after = '22222222-2222-2222-2222-222222221234';

type State = 'ready' | 'changing' | 'disconnected';
type StateDatabase = { connections: Record<string, { state: State; generation: string }> };

function inMemoryLocks() {
  let queued: Promise<unknown> = Promise.resolve();
  return { request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
    const result = queued.then(callback);
    queued = result.catch(() => {});
    return result;
  } };
}

async function setup(nodeResult: (request: Record<string, unknown>) => Promise<unknown>, initial?: StateDatabase,
    managed?: Record<string, Record<string, unknown>>, libraryFiles = new Map<string, string>()) {
  let current = initial ?? { connections: { gbrain: { state: 'ready', generation: before } } };
  const locks = inMemoryLocks();
  const requests: Record<string, unknown>[] = [];
  const messages: Record<string, unknown>[] = [];
  const confirmations: string[] = [];
  let handler: (message: unknown) => Promise<void> = async () => {};
  let broadcast: (message: unknown) => Promise<void> = async () => {};
  const pushed: Record<string, unknown>[] = [];
  const fetcher = async (path: string, init?: RequestInit) => {
    if (path === '/app-context') return Response.json({ context: { locale: 'zh-CN' } });
    const route = '/secrets/knowledge-sources';
    if (path === route) return managed
      ? Response.json({ sources: Object.entries(managed).map(([source, entry]) => ({ source, ...entry })) })
      : new Response(null, { status: 404 });
    if (path.startsWith(route + '/')) {
      const source = path.slice(route.length + 1);
      return managed?.[source] ? Response.json({ source, ...managed[source] }) : new Response(null, { status: 404 });
    }
    equal(path, '/kv');
    if (init?.method === 'PUT') {
      current = JSON.parse(String(init.body));
      return new Response(null, { status: 204 });
    }
    return Response.json(current);
  };
  runInNewContext((await code).replace("import('./connection-state.js')", 'connectionStateModule')
    .replace("import('./locale.js')", 'localeModule')
    .replace("import('./resource-reference.js')", 'referencesModule'), {
    BroadcastChannel: class {
      set onmessage(value: typeof broadcast) { broadcast = value; }
      postMessage(message: Record<string, unknown>) { pushed.push(message); }
    },
    connectionStateModule: stateModule,
    localeModule,
    referencesModule,
    fetch: fetcher,
    URL,
    navigator: { locks },
    cindy: {
      onHostMessage: (callback: typeof handler) => { handler = callback; },
      library: async ({ op, path, content }: { op: string; path: string; content: string }) => {
        if (op === 'open') return { ok: true };
        if (op === 'read') return { ok: libraryFiles.has(path), content: libraryFiles.get(path) };
        equal(op, 'write');
        if (libraryFiles.has(path)) return { ok: false, errorCode: 'ALREADY_EXISTS' };
        libraryFiles.set(path, content);
        return { ok: true };
      },
      node: { request: async (request: Record<string, unknown>) => {
        requests.push(request);
        return nodeResult(request);
      } },
      send: (message: Record<string, unknown>) => messages.push(message),
      confirm: async ({ body }: { body: string }) => {
        confirmations.push(body);
        return { ok: true, confirmed: false };
      },
    },
  });
  return {
    fetcher, locks, requests, messages, pushed, confirmations, state: () => current,
    changeLocale: (locale: string) => handler({ type: 'host-context-changed', context: { region: 'cn', locale } }),
    broadcast: (data: Record<string, unknown>) => broadcast({ data: { type: 'request', id: 'test', ...data } }),
    call: (tool: string, args: Record<string, unknown>) => handler({
      type: 'tool-call', callId: 'task-call', tool, args,
    }),
    invoke: () => handler({ type: 'tool-call', callId: 'task-call', tool: 'read_knowledge', args: {
      source: 'gbrain', nodeId: 'policy/operating', url: 'unused', credential: 'unused', generation: 'unused',
    } }),
  };
}

test('已运行的知识库在切换桌面语言后使用简体中文工具提示和连接确认', async () => {
  const fixture = await setup(async () => { throw new Error('无效查询不应访问服务商'); });
  const reportInvalidQuery = () => fixture.call('search_knowledge_resources', { query: '' });
  await fixture.changeLocale('en');
  await reportInvalidQuery();
  equal(fixture.messages.at(-1)?.message, 'Check the search or document and try again.');
  await fixture.changeLocale('zh-CN');
  await reportInvalidQuery();
  equal(fixture.messages.at(-1)?.message, '请检查搜索词或文档，然后重试。');
  await fixture.broadcast({ source: 'gbrain', operation: 'approveLocalOrigin', params: { origin: 'http://gbrain.example.invalid' } });
  equal(fixture.confirmations.at(-1), '连接到 http://gbrain.example.invalid 上的局域网知识库？');
  equal(fixture.requests.length, 0);
});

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

// Unit：在设置卡片修改 0.1.0 已连接的固定来源，旧包需要可读的凭据协议与启用状态。
// 现有主进程和升级安装用例不会点击保存，也就没有发现保险库记录被改写成 v2。
test('保存原有公网知识库后可回退，内网和新增来源保留独立授权', { timeout: 2000 }, async t => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
    JSDOM: new (html: string) => { window: Window & typeof globalThis };
  };
  const { window } = new JSDOM('<div id="sources"></div>');
  const container = window.document.getElementById('sources')!;
  const { wordsForLocale } = await localeModule;
  const words = wordsForLocale('zh-CN');
  const slots = ['bisheng', 'gbrain', 'source1', 'source2'];
  const vault = new Map<string, string>();
  let state: { connections: Record<string, { state: string; generation: string }> } = { connections: {} };
  for (const source of slots.slice(0, 2)) {
    state.connections[source] = { state: 'ready', generation: before };
    vault.set(`${source}_connection`, JSON.stringify({ version: 1, revision: before,
      url: `https://${source}.example`, username: 'fixture', credential: 'original' }));
  }
  t.mock.method(globalThis, 'fetch', async (path: string, init?: RequestInit) => {
    if (path === '/kv') {
      if (init?.method !== 'PUT') return Response.json(state);
      state = JSON.parse(String(init.body));
      return new Response(null, { status: 204 });
    }
    const result = await handleGhostSecretsRequest({
      method: init?.method ?? 'GET', pathname: path, readBodyText: async () => String(init?.body ?? ''),
      ghostId: 'olume-knowledge', userSecretKeys: slots.map(slot => `${slot}_connection`),
      vault: {
        saved: (_id, key) => vault.has(key), tail: () => null,
        store: (_id, key, value) => { vault.set(key, value); return true; },
        remove: (_id, key) => { vault.delete(key); },
      },
    });
    return new Response(result.body ?? null, { status: result.status });
  });
  for (const [target, property, value] of [
    [globalThis, 'document', window.document],
    [globalThis, 'Option', window.Option],
    [navigator, 'locks', inMemoryLocks()],
  ] as const) {
    const previous = Object.getOwnPropertyDescriptor(target, property);
    Object.defineProperty(target, property, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(target, property, previous);
      else Reflect.deleteProperty(target, property);
    });
  }
  t.after(() => window.close());

  const approvals: string[] = [];
  let allowLocal = false;
  let changed = Promise.withResolvers<string>();
  const render = () => renderSourceManager({ container, words, providerNames: { bisheng: '毕昇', gbrain: 'GBrain' },
    operation: async (_slot: string, command: string, args?: { origin: string }) => {
      if (command === 'probe') return { ok: true };
      equal(command, 'approveLocalOrigin');
      approvals.push(args!.origin);
      return allowLocal ? { ok: true, value: args!.origin } : { ok: false, error: 'cancelled' };
    },
    onChanged: (message: string) => changed.resolve(message),
  });
  const submit = (form: HTMLFormElement, url: string, local: boolean) => {
    form.querySelector<HTMLInputElement>('[name="url"]')!.value = url;
    form.querySelector<HTMLInputElement>('[name="username"]')!.value = 'fixture';
    form.querySelector<HTMLInputElement>('[type="checkbox"]')!.checked = local;
    const secret = form.querySelector<HTMLInputElement>('[name="credential"]')!;
    secret.value = 'replacement';
    changed = Promise.withResolvers<string>();
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
    equal(secret.value, '');
  };
  const stored = (source: string) => JSON.parse(vault.get(`${source}_connection`)!);
  for (const source of slots.slice(0, 2)) {
    await render();
    const index = slots.indexOf(source);
    const url = `https://${source}.example/mcp`;
    submit(container.querySelectorAll('form')[index], url, false);
    equal(await changed.promise, words.reachable);
    equal(stored(source).version, 1, '知识库 0.1.0 仅读取 v1 凭据');
    equal(stored(source).url, url);
    equal(stored(source).credential, 'replacement');
    equal(stored(source).revision, state.connections[source].generation);
    equal(state.connections[source].state, 'ready');
    ok(!JSON.stringify(state).includes('replacement'));

    await render();
    const form = container.querySelectorAll('form')[index];
    changed = Promise.withResolvers<string>();
    [...form.querySelectorAll('button')].find(button => button.textContent === words.disable)!.click();
    equal(await changed.promise, words.disabled);
    equal(state.connections[source].state, 'disabled', '知识库 0.1.0 只调用 ready 槽');
    equal(stored(source).credential, 'replacement');
  }
  deepEqual(approvals, []);

  await render();
  const [bisheng, gbrain, extra] = container.querySelectorAll('form');
  submit(gbrain, 'https://gbrain.example/updated/mcp', false);
  equal(await changed.promise, words.disabled);
  equal(stored('gbrain').version, 1);
  equal(state.connections.gbrain.state, 'disabled');

  submit(bisheng, 'http://127.0.0.1:8080', true);
  await new Promise<void>(resolve => setImmediate(resolve));
  equal(bisheng.querySelector('[role="status"]')?.textContent, words.cancelled);
  equal(stored('bisheng').version, 1);
  allowLocal = true;
  submit(bisheng, 'http://127.0.0.1:8080', true);
  equal(await changed.promise, words.disabled);
  equal(state.connections.bisheng.state, 'disabled');
  equal(stored('bisheng').version, 2);
  equal(stored('bisheng').privateOrigin, 'http://127.0.0.1:8080');
  deepEqual(approvals, ['http://127.0.0.1:8080', 'http://127.0.0.1:8080']);
  submit(extra, 'https://additional.example', false);
  equal(await changed.promise, words.reachable);
  equal(stored('source1').version, 2);
  equal(stored('source1').kind, 'bisheng');
  equal(stored('source1').privateOrigin, undefined);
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


test('超长文档引用可跨逻辑页重开，仅以原知识来源和授权代次读取', async () => {
  const files = new Map<string, string>();
  const nodeId = '政策/'.repeat(130) + '文档';
  const searchResult = { ok: true, result: { ok: true, value: [
    { nodeId, title: '长路径文档', excerpt: '正文不可进入任务引用' },
  ] } };
  const search = await setup(async () => searchResult, undefined, undefined, files);
  await search.call('search_knowledge_resources', { query: '政策' });
  const [entry] = search.messages[0].result as { id: string; title: string }[];
  ok(/^kr1:[0-9a-f]{64}$/.test(entry.id));
  equal(entry.title, '长路径文档');
  ok(!JSON.stringify(search.messages[0]).includes(nodeId));
  ok(!JSON.stringify(search.messages[0]).includes('正文不可进入任务引用'));
  await search.call('search_knowledge_resources', { query: '政策' });
  deepEqual(search.messages[1].result, search.messages[0].result);
  equal(files.size, 1);

  const reopened = await setup(async () => toolResult, undefined, undefined, files);
  await reopened.call('resolve_knowledge_resource', { resourceId: entry.id });
  equal(reopened.messages[0].ok, true);
  equal((reopened.requests[0].params as { nodeId: string }).nodeId, nodeId);
  const replaced = await setup(async () => toolResult,
    { connections: { gbrain: { state: 'ready', generation: after } } }, undefined, files);
  await replaced.call('resolve_knowledge_resource', { resourceId: entry.id });
  equal(replaced.messages[0].ok, false);
  equal(replaced.requests.length, 0);
  const differentOwner = await setup(async () => toolResult);
  await differentOwner.call('resolve_knowledge_resource', { resourceId: entry.id });
  equal(differentOwner.messages[0].ok, false);
  equal(differentOwner.requests.length, 0);

  const [stored] = files.keys();
  files.set(stored, `gbrain:${before}:伪造的目标`);
  await reopened.call('resolve_knowledge_resource', { resourceId: entry.id });
  equal(reopened.messages[1].ok, false);
  equal(reopened.requests.length, 1);
});

test('all 12 knowledge sources are searchable with controlled concurrency and failure detail', async () => {
  const ids = Array.from({ length: 12 }, (_, index) => 'ks_' + (index + 1).toString(16).padStart(24, '0'));
  const managed = Object.fromEntries(ids.map((source, index) => [source, {
    kind: 'gbrain', name: `来源 ${index + 1}`, state: 'ready', generation: before, epoch: after,
  }]));
  let active = 0;
  let peak = 0;
  const fixture = await setup(async ({ method }) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    const source = String(method).split('/')[0];
    if (source === ids[1]) return { ok: false };
    return { ok: true, result: { ok: true, value: [{
      nodeId: 'policy/operating', title: source === ids[11] ? '运行规程' : '其他结果', excerpt: '检索结果',
    }] } };
  }, { connections: {} }, managed);
  await fixture.call('list_knowledge_sources', {});
  equal((fixture.messages[0].result as unknown[]).length, 12);
  await fixture.broadcast({ operation: 'searchAll', params: { query: '运行规程' } });
  equal(peak, 3);
  equal(fixture.requests.length, 12);
  const value = (fixture.pushed[1].result as { value: {
    hits: Array<{ source: string }>;
    failedSources: string[];
  } }).value;
  equal(value.hits.length, 11);
  equal(value.hits[0].source, ids[11]);
  equal(value.failedSources.join(','), '来源 2');
  await fixture.call('search_knowledge_resources', { query: '运行规程' });
  const resources = fixture.messages[1].result as Array<{ id: string; sourceLabel: string; title: string }>;
  equal(resources[0].sourceLabel, '来源 12');
  equal(resources[0].id, `${ids[11]}:${before}:policy/operating`);
  await fixture.call('resolve_knowledge_resource', { resourceId: resources[0].id });
  equal(fixture.requests.at(-1)?.method, `${ids[11]}/read`);
  delete managed[ids[11]];
  const count = fixture.requests.length;
  await fixture.call('resolve_knowledge_resource', { resourceId: resources[0].id });
  equal(fixture.requests.length, count);
  equal(fixture.messages.at(-1)?.message, '所选文档暂不可用。');
});
