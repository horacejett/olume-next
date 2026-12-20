import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import { test } from 'node:test';
import { createTencentAdapter } from '../node/tencent.js';
import { manageLibrary, stageLibrary } from '../node/library-management.js';
import { row, type Row } from '../node/provider-read.js';
import type { KnowledgeSource, LibraryInput } from '../node/types.js';
import { recordManagement } from './library-coverage.js';

const key = (...parts: string[]) => Buffer.from(JSON.stringify(parts)).toString('base64url');
const aliases = { weknora: 'https://weknora.example/mcp/scope', ima: 'https://ima.qq.com' };
const bases = [{ id: 'kb', name: '测试库' }, { id: 'other', name: '另一个库' }];

function driver(kind: 'weknora' | 'ima', fetcher: typeof fetch) {
  const source: KnowledgeSource = { id: 'fake', name: '测试来源', type: kind, baseUrl: aliases[kind], username: 'client',
    authMode: 'bearer', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '', uploadKey: 'rest-secret' };
  const adapter = createTencentAdapter(kind, fetcher, 'demo-token', 'client', () => fetcher);
  const baseId = kind === 'weknora' ? key('knowledge', 'kb') : key('library', 'kb');
  const preview = async (action: string, values: LibraryInput['values'] = {}) => {
    const input = stageLibrary({ baseId: action === 'createBase' ? undefined : baseId, action });
    const bytes = Buffer.from(JSON.stringify(values));
    const result = await manageLibrary(adapter, source, input, bytes, 'preview', false);
    ok('summary' in result && result.summary);
    ok(!JSON.stringify(result).includes('secret'));
    if (result.readOnly) {
      equal(input.preview, undefined);
      recordManagement(kind, input.action);
    } else ok(input.preview?.body);
    const submit = async () => {
      const data = await manageLibrary(adapter, source, input, bytes, 'commit', false);
      ok('status' in data);
      if (data.status !== 'partial') recordManagement(kind, input.action);
      return data;
    };
    return { result, submit };
  };
  const run = async (action: string, values?: LibraryInput['values']) => {
    const { result, submit } = await preview(action, values);
    if (!result.readOnly) await submit();
    return result;
  };
  return { run, preview, adapter, source, baseId };
}


// 复用腾讯 MCP 列表与权限预演的协议夹具。测试域不建立生产连接。
function extended() {
  const state = { role: '', org: '测试组织', foreign: false, members: 2, denial: false, stale: false };
  const writes: string[] = [];
  const calls: Row[] = [];
  const org = () => ({ id: 'team', name: state.org, my_role: 'editor', member_count: state.members, invite_code: 'secret' });
  const grant = () => ({ id: 'grant', organization_id: 'team', organization_name: state.org, permission: state.role,
    knowledge_base_id: state.foreign ? 'other' : 'kb', shared_by_user_id: 'secret' });
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    equal(url.origin, 'https://weknora.example');
    const headers = new Headers(init?.headers);
    const method = init?.method || 'GET';
    if (url.pathname === '/mcp/scope') {
      equal(headers.get('authorization'), 'Bearer demo-token');
      equal(headers.has('X-API-Key'), false);
      if (method === 'GET' || method === 'DELETE') return new Response(null, { status: 405 });
      const request = JSON.parse(String(init?.body));
      const send = (result: unknown) => Response.json({ jsonrpc: '2.0', id: request.id, result });
      if (request.method === 'initialize') return send({ protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: 'weknora', version: '0.9.1' } });
      if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (request.method === 'tools/list') return send({ tools: ['list_knowledge_bases', 'read_document', 'list_documents']
        .map(name => ({ name, inputSchema: { type: 'object' } })) });
      equal(request.params.name, 'list_knowledge_bases');
      return send({ structuredContent: { knowledge_bases: bases }, content: [] });
    }
    equal(headers.get('X-API-Key'), 'rest-secret');
    equal(headers.has('authorization'), false);
    equal(init?.redirect, 'error');
    const path = url.pathname.slice('/api/v1/'.length) + url.search;
    const body = row(JSON.parse(String(init?.body || '{}')));
    const ok = (data: unknown) => Response.json({ success: true, data });
    const doc = { id: 'doc', title: '手册', file_name: '手册.txt', knowledge_base_id: 'kb' };
    const page = { slug: 'kb/page', title: '页面', knowledge_base_id: 'kb' };
    const image = { id: 'chunk#0', chunk_id: 'chunk', knowledge_id: 'doc', caption: '图', url: 'resource://handle' };
    const request = method + ' ' + path.split('?')[0];
    if (request.endsWith('kb/shares') || request.endsWith('shares/grant')) {
      if (state.denial) return new Response(null, { status: 403 });
      if (method !== 'GET') writes.push(request);
    }
    switch (request) {
      case 'GET knowledge-bases/kb': return ok({ ...bases[0], my_permission: 'admin', type: 'document', indexing_strategy: { wiki_enabled: true } });
      case 'GET organizations': return ok({ organizations: [org()] });
      case 'GET organizations/team/shares': return ok({ shares: [grant()] });
      case 'GET organizations/team/shared-knowledge-bases':
      case 'GET shared-knowledge-bases': return ok([{ knowledge_base: bases[0], permission: 'viewer' }, { knowledge_base: { id: 'hidden', name: 'secret' } }]);
      case 'GET knowledge-bases/kb/shares': return ok({ shares: state.role ? [grant()] : [] });
      case 'POST knowledge-bases/kb/shares':
        deepEqual(body, { organization_id: 'team', permission: 'viewer' });
        state.role = String(body.permission);
        return ok(grant());
      case 'PUT knowledge-bases/kb/shares/grant':
        deepEqual(body, { permission: 'editor' });
        if (!state.stale) state.role = 'editor';
        return Response.json({ success: true });
      case 'DELETE knowledge-bases/kb/shares/grant': state.role = ''; return Response.json({ success: true });
      case 'GET knowledge-bases/kb/knowledge': return Response.json({ data: [doc], success: true, total: 1 });
      case 'GET knowledge/doc': return ok(doc);
      case 'GET knowledge/doc/preview': return new Response('手册内容');
      case 'GET knowledge/doc/download': return new Response('原件', { headers: { 'content-disposition': 'attachment' } });
      case 'GET knowledge-bases/kb/images': return Response.json({ success: true, data: [image], total: 1 });
      case 'GET chunks/by-id/chunk': return ok({ id: 'chunk', knowledge_id: 'doc', knowledge_base_id: 'kb', image_info: [image] });
      case 'GET knowledge-bases/kb/files':
        equal(url.searchParams.get('file_path'), 'resource://handle');
        return new Response('png', { headers: { 'content-type': 'image/png' } });
      case 'GET knowledge/search':
        if (url.searchParams.get('offset') === '0') return Response.json({ success: true, data: [{ id: 'x', knowledge_base_id: 'hidden', title: 'secret' }], has_more: true });
        equal(url.searchParams.get('offset'), '1');
        return ok([doc]);
      case 'GET knowledge-bases/kb/move-targets': return ok([bases[1], { id: 'private', name: 'secret' }]);
      case 'POST knowledge-bases/kb/graph-search':
        deepEqual(body, { query: '测试', max_nodes: 50, max_relations: 100, max_source_chunks: 20 });
        return ok({ knowledge_base_id: state.foreign ? 'other' : 'kb', entities: [{ name: '实体' }], relationships: [], source_chunks: [] });
      case 'POST knowledge-bases/kb/hybrid-search':
      case 'POST knowledge-search':
        calls.push(body);
        return ok([{ knowledge_title: '手册', content: '命中', score: 1, knowledge_base_id: 'kb' }]);
      case 'GET knowledgebase/kb/wiki/index': {
        const next = url.searchParams.get('cursor');
        if (next) equal(url.searchParams.get('types'), 'concept');
        return Response.json({ version: 1, groups: [{ type: 'concept', total: 2, items: [{ ...page, slug: next || 'page' }],
          next_cursor: next ? '' : 'next' }] });
      }
      case 'GET knowledgebase/kb/wiki/search': return Response.json({ pages: [page] });
      case 'POST wiki-search': deepEqual(body.knowledge_base_ids, ['kb', 'other']); return ok([page]);
      default: throw new Error(request);
    }
  };
  return { ...driver('weknora', fetcher), writes, calls, state };
}

test('按真实组织编号、权限、成员范围确认后才分享，更新和撤销后核对服务端结果', async () => {
  const { run, preview, writes } = extended();
  const review = await preview('kbShareCreate', { organization: 'team', permission: 'viewer' });
  ok(review.result.summary.includes('只读') && review.result.summary.includes('测试组织'));
  equal(writes.length, 0);
  await review.submit();
  await run('kbShares');
  await run('kbOrgShares', { organization: 'team' });
  await run('kbOrgBases', { organization: 'team' });
  await run('kbShared');
  await run('kbShareUpdate', { share: 'grant', permission: 'editor' });
  await run('kbShareDelete', { share: 'grant' });
  equal(writes.length, 3);
});
test('组织变化、跨库、撤权、回执无效均停止，已提交操作不会重复发送', async () => {
  const { state, preview, run, writes } = extended();
  const review = await preview('kbShareCreate', { organization: 'team', permission: 'viewer' });
  state.members++;
  await rejects(review.submit(), /documentChanged/u);
  state.foreign = true;
  state.role = 'viewer';
  await rejects(run('kbShareDelete', { share: 'grant' }), /writeDenied/u);
  state.foreign = false;
  state.denial = true;
  await rejects(run('kbShares'), /writeDenied/u);
  equal(writes.length, 0);
  state.denial = false;
  state.stale = true;
  await rejects(run('kbShareUpdate', { share: 'grant', permission: 'editor' }), /writeUncertain/u);
  equal(writes.length, 1);
});
test('混合、文字与图片检索、图谱、跨库维基和文件检索均走真实适配器及选库校验', async () => {
  const { run, state, calls } = extended();
  const query = { query: '测试', limit: '10' };
  await run('kbHybrid', { ...query, options: '{"disable_vector_match":true}' });
  await run('kbSearch', { ...query, files: '[]', bases: ['other'] });
  await run('kbSearch', { limit: '2', files: JSON.stringify([{ name: '图片.png', base64: 'iVBORw0KGgo=' }]) });
  equal(calls[0].query_text, '测试');
  equal(calls[0].disable_vector_match, true);
  deepEqual(calls[1].knowledge_base_ids, ['kb', 'other']);
  equal(calls[2].query_image, 'iVBORw0KGgo=');
  await rejects(run('kbHybrid', { ...query, options: '{"knowledge_base_ids":["hidden"]}' }), /invalidRequest/u);
  await run('kbWikiSearch', query);
  await run('kbWikiAcross', { ...query, bases: ['other'] });
  equal((await run('kbWikiIndex')).details?.length, 2);
  equal((await run('kbMoveTargets')).details?.length, 1);
  equal((await run('kbFiles')).details?.length, 1);
  const graph = { query: '测试', nodes: '50', relations: '100', chunks: '20' };
  await run('kbGraph', graph);
  state.foreign = true;
  await rejects(run('kbGraph', graph), /writeDenied/u);
});
test('预览、原件和图库下载只使用同源文件端点，重新核验归属', async () => {
  const { run } = extended();
  equal((await run('kbPreview', { document: 'doc' })).details?.[0], '手册内容');
  equal((await run('kbDownload', { document: 'doc' })).exportName, '手册.txt');
  equal((await run('kbGalleryFile', { image: 'chunk#0' })).exportName, '图库图片.png');
});
