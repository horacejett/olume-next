import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { execute } from '../node/operations.js';
import { approvedEndpoint } from '../node/transport.js';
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
      if (url.pathname.endsWith('/knowledge')) return data({ data: [{ id: 7, name: 'Plant procedures' }] });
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
      list_pages: [{ slug: 'plant/pump', title: 'Pump inspections' }],
      search: [{ slug: 'plant/pump', title: 'Pump inspections', chunk_text: 'Check working pressure.' }],
      get_page: { slug: 'plant/pump', title: 'Pump inspections', compiled_truth: 'Check working pressure.' },
    };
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

test('Desktop manifest declares the real main view and only the two read tools', async () => {
  const raw = JSON.parse(await readFile(new URL('../ghost.json', import.meta.url), 'utf8'));
  const parsed = validateGhostManifest(raw);
  ok(parsed.ok, parsed.ok ? undefined : parsed.reason);
  equal(parsed.manifest.mainView?.html, 'main-view.html');
  deepEqual(parsed.manifest.tools?.map(tool => tool.name), ['search_knowledge', 'read_knowledge']);
});
