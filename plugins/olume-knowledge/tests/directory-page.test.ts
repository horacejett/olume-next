import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { directoryScope, pageDirectory, readDirectoryCursor } from '../node/directory-page.js';
import { execute } from '../node/operations.js';
import type { KnowledgeNode } from '../node/types.js';

const generation = '11111111-1111-1111-1111-111111111111';
const secret = { version: 2, kind: 'bisheng', url: 'https://fixture.example', username: 'staff',
  credential: 'fixture-only', revision: generation };
const cindy = { secrets: { bisheng_connection: JSON.stringify(secret) } };

test('Bisheng requests native pages and opens a document after the old 2,000 limit', async () => {
  const providerPages: number[] = [];
  const fetcher = () => async (input: RequestInfo | URL) => {
    const url = new URL(input as string);
    const body = (data: unknown) => Response.json({ status_code: 200, data });
    if (url.pathname.endsWith('/public_key')) return new Response(null, { status: 404 });
    if (url.pathname.endsWith('/login')) return body({ access_token: 'fixture-token' });
    if (url.pathname.endsWith('/knowledge')) {
      return url.searchParams.has('cursor')
        ? body({ data: [{ id: 9, name: '其他资料' }] })
        : body({ data: [{ id: 7, name: '设备档案' }], has_more: true, next_cursor: 'native-cursor' });
    }
    if (url.pathname.endsWith('/chunk')) return body({ data: [{ text: '末页档案内容。' }], total: 1 });
    equal(url.pathname, '/api/v1/knowledge/file_list/7');
    if (url.searchParams.has('file_ids')) {
      equal(url.searchParams.get('file_ids'), '2053');
      return body({ data: [{ id: 2053, file_name: '末页档案' }], total: 1 });
    }
    const page = Number(url.searchParams.get('page_num'));
    const partLength = Math.min(100, 2053 - (page - 1) * 100);
    providerPages.push(page);
    return body({ data: Array.from({ length: partLength }, (_, index) => ({
      id: (page - 1) * 100 + index + 1, file_name: `文档 ${page} / ${index + 1}`,
    })), total: 2053 });
  };
  const call = (operation: string, params: Record<string, unknown> = {}) =>
    execute({ method: 'bisheng/' + operation, cindy, params: { generation, ...params } }, fetcher);

  const firstBases = await call('bases', { paged: true });
  ok(firstBases.ok);
  const baseCursor = (firstBases.value as { nextCursor: string }).nextCursor;
  const nextBases = await call('bases', { paged: true, cursor: baseCursor });
  ok(nextBases.ok);
  equal((nextBases.value as { items: Array<{ id: string }> }).items[0].id, '9');
  deepEqual(await call('browse', { paged: true, parentId: '7', cursor: baseCursor }), { ok: false, error: 'directoryChanged' });

  let cursor: string | undefined;
  const ids: string[] = [];
  do {
    const page = await call('browse', { paged: true, parentId: '7', cursor });
    ok(page.ok);
    const result = page.value as { items: Array<{ id: string }>; nextCursor?: string; incomplete: boolean };
    ids.push(...result.items.map(item => item.id));
    equal(result.incomplete, false);
    cursor = result.nextCursor;
  } while (cursor);
  equal(ids.length, 2053);
  equal(new Set(ids).size, 2053);
  equal(ids.at(-1), '7:2053');
  deepEqual(providerPages, Array.from({ length: 21 }, (_, index) => index + 1));
  const doc = await call('read', { nodeId: ids.at(-1) });
  ok(doc.ok);
  equal((doc.value as { content: string }).content, '末页档案内容。');
});

test('projected pages fit the broker frame and resume at the same source and directory', async () => {
  const scope = directoryScope('gbrain', generation, 'epoch', 'base:资料');
  let fetches = 0;
  const items: KnowledgeNode[] = Array.from({ length: 2600 }, (_, index) => ({
    id: '资料/' + '条目'.repeat(120) + '/' + index, sourceId: 'gbrain', kind: 'doc', title: '长标题'.repeat(80), hasChildren: false,
  }));
  const collected: string[] = [];
  let cursor: unknown;
  do {
    const parsed = readDirectoryCursor(cursor, scope);
    ok(parsed);
    const page = await pageDirectory({ scope, cursor: parsed, nativePages: false, fetchPage: async () => {
      fetches++;
      return { items };
    } });
    ok(page);
    ok(Buffer.byteLength(JSON.stringify(page), 'utf8') < 1024 * 1024);
    collected.push(...page.items.map(item => item.id));
    cursor = page.nextCursor;
    if (cursor) {
      equal(readDirectoryCursor(cursor, directoryScope('gbrain', generation, 'changed-epoch', 'base:资料')), undefined);
      equal(readDirectoryCursor(cursor, directoryScope('gbrain', generation, 'epoch', 'base:其他资料')), undefined);
    }
  } while (cursor);
  equal(collected.length, 2600);
  equal(collected.at(-1), items.at(-1)?.id);
  equal(new Set(collected).size, 2600);
  equal(fetches, 1);
});

test('repeated provider pages are identified and do not repeat the same documents', async () => {
  const scope = directoryScope('bisheng', generation, 'epoch', '7');
  const items: KnowledgeNode[] = [{ id: '7:8', sourceId: 'bisheng', kind: 'doc', title: '设备说明', hasChildren: false }];
  const first = await pageDirectory({ scope, cursor: {}, nativePages: true, fetchPage: async () => ({ items, nextCursor: '2' }) });
  ok(first?.nextCursor);
  const cursor = readDirectoryCursor(first.nextCursor, scope);
  ok(cursor);
  deepEqual(await pageDirectory({ scope, cursor, nativePages: true, fetchPage: async () => ({ items, nextCursor: '3' }) }),
    { items: [], incomplete: true });
});

test('GBrain timestamp pagination that cannot advance is visibly partial and still allows source search', async () => {
  const pages = Array.from({ length: 100 }, (_, index) => ({
    slug: 'plant/pump-' + index, title: '设备 ' + index, updated_at: '2026-12-10T09:30:00.000Z',
  }));
  const assignments = {
    version: 2, kind: 'gbrain', url: 'https://fixture.example/mcp', credential: 'fixture-token', revision: generation,
  };
  const host = { secrets: { gbrain_connection: JSON.stringify(assignments) } };
  const fetcher = () => async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET' || init?.method === 'DELETE') return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: request.id, result });
    if (request.method === 'initialize') {
      return reply({ protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'gbrain-fixture', version: '1.0.0' } });
    }
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = request.params.name === 'list_pages' ? pages : [pages[0]];
    return reply({ content: [{ type: 'text', text: JSON.stringify(result) }] });
  };
  const directory = await execute({ method: 'gbrain/browse', cindy: host,
    params: { generation, parentId: 'base:plant', paged: true } }, fetcher);
  ok(directory.ok);
  const result = directory.value as { items: unknown[]; nextCursor?: string; incomplete: boolean };
  equal(result.items.length, 100);
  equal(result.incomplete, true);
  equal(result.nextCursor, undefined);
  const search = await execute({ method: 'gbrain/search', cindy: host, params: { generation, query: '设备' } }, fetcher);
  ok(search.ok);
  equal((search.value as Array<{ nodeId: string }>)[0].nodeId, 'plant/pump-0');
});
