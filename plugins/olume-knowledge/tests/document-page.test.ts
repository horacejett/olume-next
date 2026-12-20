import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { execute } from '../node/operations.js';

const generation = '11111111-1111-1111-1111-111111111234';
type DocumentPage = { content: string; nextCursor?: string; continuesPage?: boolean; partial?: boolean };

function documentRequest(source: 'gbrain' | 'bisheng', nodeId: string, fetcher: typeof fetch) {
  const credential = JSON.stringify({
    version: 1, url: `https://${source}.example`, username: 'fixture', credential: 'fixture-secret', revision: generation,
  });
  return async (method: 'read' | 'chunks', cursor?: string) => {
    const response = await execute({
      method: `${source}/${method}`, params: { nodeId, generation, cursor },
      cindy: { secrets: { [source + '_connection']: credential } },
    }, () => fetcher);
    ok(response.ok);
    return response.value as DocumentPage;
  };
}

test('GBrain 单个供应商页也会续读到完整尾部，续读游标不拆开 emoji', async () => {
  const head = '首'.repeat(15_999);
  const tail = '😀' + '中'.repeat(16_100) + '最后一行';
  const fetcher: typeof fetch = async (_input, init) => {
    if (init?.method === 'GET' || init?.method === 'DELETE') return new Response(null, { status: 405 });
    const packet = JSON.parse(String(init?.body));
    if (packet.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = packet.method === 'initialize'
      ? { protocolVersion: packet.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : { content: [{ type: 'text', text: JSON.stringify({ slug: 'long-page', compiled_truth: head + tail }) }] };
    return Response.json({ jsonrpc: '2.0', id: packet.id, result });
  };
  const read = documentRequest('gbrain', 'long-page', fetcher);
  const first = await read('read');
  equal(first.content, head);
  equal(first.partial, true);
  let next = first.nextCursor;
  let remaining = '';
  for (let part = 0; next && part < 3; part++) {
    const page = await read('chunks', next);
    equal(page.continuesPage, true);
    ok(page.content.length <= 16_000);
    remaining += page.content;
    next = page.nextCursor;
  }
  equal(next, undefined);
  equal(remaining, tail);
});

test('毕昇先读完当前页再使用现有供应商页码，第二个长页也能读全', async () => {
  const docs = ['甲'.repeat(16_010) + '第一尾', '乙'.repeat(16_020) + '第二尾'];
  const requestedPages: number[] = [];
  const data = (body: unknown) => Response.json({ status_code: 200, data: body });
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/public_key')) return new Response(null, { status: 404 });
    if (url.pathname.endsWith('/login')) return data({ access_token: 'fixture-access' });
    if (url.pathname.includes('/file_list/')) return data({ data: [{ id: 11, file_name: '长文档' }], total: 1 });
    equal(url.pathname, '/api/v1/knowledge/chunk');
    const page = Number(url.searchParams.get('page'));
    requestedPages.push(page);
    const limit = Number(url.searchParams.get('limit'));
    return data({ data: [{ text: docs[page - 1] }], total: limit + 1 });
  };
  const read = documentRequest('bisheng', '7:11', fetcher);
  const first = await read('read');
  ok(first.nextCursor);
  const firstTail = await read('chunks', first.nextCursor);
  equal(first.content + firstTail.content, docs[0]);
  equal(firstTail.continuesPage, true);
  equal(firstTail.nextCursor, '2');
  const second = await read('chunks', '2');
  equal(second.continuesPage, undefined);
  ok(second.nextCursor);
  const secondTail = await read('chunks', second.nextCursor);
  equal(second.content + secondTail.content, docs[1]);
  equal(secondTail.continuesPage, true);
  equal(secondTail.nextCursor, undefined);
  deepEqual(requestedPages, [1, 1, 2, 2]);
});
