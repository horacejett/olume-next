import { deepEqual, equal, match, ok, rejects, throws } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { execute } from '../node/operations.js';
import { approvedEndpoint, approvedLocalAddresses, isPermittedLocalAddress } from '../node/transport.js';
import { validateGhostManifest } from '../../../apps/desktop/src/shared/ghost.js';

const generation = '11111111-1111-1111-1111-111111111234';
const bishengPassword = 'test-only-bisheng';
const gbrainToken = 'test-only-gbrain';
const data = (body: unknown) => Response.json({ status_code: 200, data: body });

const credentials = (url: string, credential: string) => JSON.stringify({ version: 1, url, username: 'mock-account', credential, revision: generation });
const host = { secrets: {
  bisheng_connection: credentials('https://bisheng.example', bishengPassword),
  gbrain_connection: credentials('https://gbrain.example/mcp', gbrainToken),
} };

function fixture(requests: string[]) {
  return (origin: string): typeof fetch => async (input, init) => {
    const url = new URL(String(input));
    equal(url.origin, origin);
    requests.push(`${url.hostname} ${url.pathname}`);
    if (origin === 'https://bisheng.example') {
      if (url.pathname.endsWith('/public_key')) return new Response(null, { status: 404 });
      if (url.pathname.endsWith('/login')) {
        deepEqual(JSON.parse(String(init?.body)), { user_name: 'mock-account', password: bishengPassword });
        return data({ access_token: 'fixture-access' });
      }
      equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-access');
      equal(new Headers(init?.headers).get('cookie'), 'access_token_cookie=fixture-access');
      if (url.pathname.endsWith('/upload/7')) {
        const form = init?.body;
        ok(form instanceof FormData);
        const file = form.get('file');
        ok(file instanceof File);
        equal(file.name, 'Repair notes.md');
        equal(await file.text(), 'Check the supply valve.');
        return data({ file_path: 'fixture/repair.md' });
      }
      if (url.pathname.endsWith('/process')) {
        deepEqual(JSON.parse(String(init?.body)), { knowledge_id: 7, file_list: [{ file_path: 'fixture/repair.md' }] });
        return data({});
      }
      if (url.pathname.endsWith('/knowledge')) return data({ data: [{ id: 7, name: 'Plant procedures' }] });
      if (url.pathname.endsWith('/file_share')) {
        equal(url.searchParams.get('file_id'), '11');
        return data({ preview_url: '/files/report.pdf?signature=fixture', original_url: '/files/report.docx' });
      }
      if (url.pathname.includes('/file_list/')) return data({ data: [{ id: 11, file_name: 'Pump inspection' }], total: 1 });
      if (url.pathname.endsWith('/chunk')) return data({ data: [{ text: 'Inspect the seal.', metadata: { document_id: 11 } }], total: 1 });
      throw new Error('Unexpected REST route');
    }
    equal(url.pathname, '/mcp');
    equal(new Headers(init?.headers).get('authorization'), `Bearer ${gbrainToken}`);
    if (init?.method === 'GET' || init?.method === 'DELETE') return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body));
    const send = (result: unknown, headers?: HeadersInit) => Response.json({ jsonrpc: '2.0', id: request.id, result }, { headers });
    if (request.method === 'initialize') {
      return send({ protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock-gbrain', version: '0.60.794.0' } }, { 'Mcp-Session-Id': 'mock-session' });
    }
    equal(new Headers(init?.headers).get('mcp-session-id'), 'mock-session');
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    equal(request.method, 'tools/call');
    const results: Record<string, unknown> = {
      list_pages: [{ slug: 'plant/pump', title: 'Pump inspections' }, { slug: 'plant/valve', title: 'Valve inspection' }],
      get_links: [{ from_slug: 'plant/pump', to_slug: 'plant/valve', link_type: 'mentions' }],
      traverse_graph: [{ slug: 'plant/pump', links: [{ to_slug: 'plant/valve', link_type: 'mentions' }] }, { slug: 'plant/valve' }],
      search: [{ slug: 'plant/pump', title: 'Pump inspections', chunk_text: 'Check working pressure.' }],
      get_page: { slug: 'plant/pump', title: 'Pump inspections', compiled_truth: 'Check working pressure.' },
    };
    if (request.params.name === 'get_page' && request.params.arguments.slug === 'plant/repair-notes') {
      return send({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'page_not_found' }) }] });
    }
    if (request.params.name === 'put_page') {
      match(request.params.arguments.slug, /^plant\/repair-notes-[0-9a-f-]{36}$/u);
      match(request.params.arguments.content, /Check the supply valve\./u);
      return send({ content: [{ type: 'text', text: '{}' }] });
    }
    ok(Object.hasOwn(results, request.params.name));
    return send({ content: [{ type: 'text', text: JSON.stringify(results[request.params.name]) }] });
  };
}

for (const { source, nodeId, body } of [
  { source: 'bisheng', nodeId: '7:11', body: 'Inspect the seal.' },
  { source: 'gbrain', nodeId: 'plant/pump', body: 'Check working pressure.' },
]) {
  test(`${source} connection, browsing, search and cite use the old provider wire contracts`, async () => {
    const requests: string[] = [];
    const fetch = fixture(requests);
    const call = (operation: string, params?: Record<string, unknown>) => execute({ method: `${source}/${operation}`, cindy: host, params: { ...params, generation } }, fetch);
    deepEqual(await call('probe'), { ok: true, value: true });
    const bases = await call('bases');
    ok(bases.ok && Array.isArray(bases.value) && bases.value.length > 0);
    const search = await call('search', { query: 'pump' });
    ok(search.ok && Array.isArray(search.value));
    equal(search.value[0].nodeId, nodeId);
    const result = await call('read', { nodeId });
    ok(result.ok);
    const document = result.value as { citation: string; content: string; contentRole: string };
    match(document.citation, /pump/i);
    equal(document.content, body);
    equal(document.contentRole, 'external_reference');
    ok(requests.every(request => request.startsWith(source)));
    ok(!JSON.stringify(result).includes('test-only'));
  });
}

test('Missing or stale vault binding or malformed Worker method cannot open an upstream connection', async () => {
  const noFetch = () => { throw new Error('Unexpected network access'); };
  deepEqual(await execute({ method: 'gbrain/read', params: { nodeId: 'plant/pump' } }, noFetch), { ok: false, error: 'notConfigured' });
  deepEqual(await execute({ method: 'gbrain/write', cindy: host }, noFetch), { ok: false, error: 'invalidRequest' });
  deepEqual(await execute({ method: 'bisheng/probe', cindy: { secrets: { bisheng_connection: credentials('https://user@wrong.example', bishengPassword) } } }, noFetch), { ok: false, error: 'notConfigured' });
  deepEqual(await execute({ method: 'gbrain/read', cindy: host, params: { nodeId: 'plant/pump', generation: '22222222-2222-2222-2222-222222221234' } }, noFetch), { ok: false, error: 'notConfigured' });
  equal(approvedEndpoint('https://bisheng.example').origin, 'https://bisheng.example');
});

test('Bisheng requests a preview only for an authorized document and keeps signed URLs out of Agent reads', async () => {
  const requests: string[] = [];
  const fetch = fixture(requests);
  const call = (operation: string, nodeId: string, providerFetch = fetch) => execute({
    method: `bisheng/${operation}`, params: { nodeId, generation }, cindy: host,
  }, providerFetch);
  const detail = await call('read', '7:11');
  ok(detail.ok);
  ok(!requests.some(path => path.endsWith('/file_share')));
  deepEqual(await call('preview', '7:12'), { ok: false, error: 'operationFailed' });
  ok(!requests.some(path => path.endsWith('/file_share')));
  deepEqual(await call('preview', '7:11'), { ok: true, value: 'https://bisheng.example/files/report.pdf?signature=fixture' });
  const invalidPreview = (origin: string): typeof globalThis.fetch => async (input, init) => {
    if (String(input).includes('/file_share')) return data({ original_url: 'file:///private/report.pdf' });
    return fetch(origin)(input, init);
  };
  deepEqual(await call('preview', '7:11', invalidPreview), { ok: false, error: 'operationFailed' });
});

test('Desktop manifest declares the real main view and only read tools for desktop tasks', async () => {
  const raw = JSON.parse(await readFile(new URL('../ghost.json', import.meta.url), 'utf8'));
  const parsed = validateGhostManifest(raw);
  ok(parsed.ok, parsed.ok ? undefined : parsed.reason);
  equal(parsed.manifest.mainView?.html, 'main-view.html');
  deepEqual(parsed.manifest.tools?.map(tool => tool.name), ['list_knowledge_sources', 'search_knowledge', 'read_knowledge',
    'search_knowledge_resources', 'resolve_knowledge_resource']);
});


test('Graph overview and neighbors use GBrain relation tools for the selected named source', async () => {
  const source = 'ks_' + '8'.repeat(24);
  const vault_key = '1'.repeat(64);
  const vault_input = JSON.stringify({ version: 2, name: 'Plant wiki', source, kind: 'gbrain',
    url: 'https://gbrain.example/mcp', credential: gbrainToken, revision: generation });
  const result = await execute({ method: 'vault/seal', cindy: { secrets: { vault_input, vault_key } },
    params: { source, generation } });
  ok(result.ok);
  const { sealed } = result.value as { sealed: string };
  for (const operation of ['graph', 'expand']) {
    const response = await execute({ method: `vault/${operation}`, cindy: { secrets: { vault_key } },
      params: { source, generation, sealed, ...(operation === 'expand' ? { nodeId: 'plant/pump' } : {}) } }, fixture([]));
    ok(response.ok);
    const graph = response.value as { nodes: { id: string }[]; edges: { source: string; target: string }[] };
    deepEqual(graph.nodes.map(node => node.id), ['plant/pump', 'plant/valve']);
    equal(graph.edges[0].source, 'plant/pump');
    equal(graph.edges[0].target, 'plant/valve');
  }
});

for (const { source, targetId, status } of [
  { source: 'bisheng', targetId: '7', status: 'processing' },
  { source: 'gbrain', targetId: 'base:plant', status: 'completed' },
]) {
  test(`${source} creates only after all file bytes arrive and reports the provider index state`, async () => {
    const bytes = Buffer.from('Check the supply valve.');
    const log: string[] = [];
    const invoke = (operation: string, params: Record<string, unknown>) =>
      execute({ method: `${source}/${operation}`, cindy: host, params: { ...params, generation } }, fixture(log));
    const started = await invoke('createBegin', { targetId, filename: 'repair.md', title: 'Repair notes', size: bytes.length });
    ok(started.ok);
    const { uploadId } = started.value as { uploadId: string };
    equal(log.length, 0);
    deepEqual(await invoke('createFinish', { uploadId }), { ok: false, error: 'invalidRequest' });
    deepEqual(await invoke('createChunk', { uploadId, chunk: bytes.toString('base64'), offset: 10 }),
      { ok: false, error: 'invalidRequest' });
    deepEqual(await invoke('createChunk', { uploadId, chunk: bytes.toString('base64'), offset: 0 }),
      { ok: true, value: { received: bytes.length } });
    const response = await invoke('createFinish', { uploadId });
    ok(response.ok);
    equal((response.value as { status: string }).status, status);
    ok(log.length > 0);
    deepEqual(await invoke('createFinish', { uploadId }), { ok: false, error: 'invalidRequest' });
  });
}

test('Local knowledge routing requires the exact confirmed origin and exclusively local DNS results', async () => {
  const internal = 'http://kb.internal:3232/base';
  throws(() => approvedEndpoint(internal));
  throws(() => approvedEndpoint(internal, 'http://kb.internal:3233'));
  equal(approvedEndpoint(internal, 'http://kb.internal:3232').href, internal);
  for (const unsafe of ['169.254.169.254', '100.100.100.200', '0.0.0.0', '224.0.0.1', 'fe80::1', '::ffff:10.0.0.1']) {
    equal(isPermittedLocalAddress(unsafe), false);
  }
  for (const local of ['10.2.3.4', '172.16.0.10', '192.168.8.15', '127.0.0.1', '::1', 'fd00::123']) {
    equal(isPermittedLocalAddress(local), true);
  }
  const lookupFor = (address: string) => async () => [{ address, family: 4 }];
  deepEqual(await approvedLocalAddresses('kb.internal', lookupFor('10.2.3.4')), [{ address: '10.2.3.4', family: 4 }]);
  await rejects(approvedLocalAddresses('kb.internal', lookupFor('169.254.169.254')));
  await rejects(approvedLocalAddresses('kb.internal', lookupFor('8.8.8.8')));
  await rejects(approvedLocalAddresses('kb.internal', async () => [
    { address: '10.2.3.4', family: 4 }, { address: '8.8.8.8', family: 4 },
  ]));
});
