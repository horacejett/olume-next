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

// 沿用已有 Worker 预演与 MCP 初始化夹具，服务端原生 datasource 不用 success/data 包装。
function sync() {
  const calls: string[] = [];
  const bodies: Row[] = [];
  const ds = { id: 'ds', name: '订阅', type: 'rss', knowledge_base_id: 'kb', status: 'active', updated_at: 1,
    credentials: { credentials: { configured: true } }, config: { type: 'rss', resource_ids: ['A'], settings: { auth_headers: 'secret' } },
    sync_mode: 'incremental', conflict_strategy: 'skip', sync_deletions: false, sync_schedule: '', error_message: 'secret' };
  const log = { id: 'log', data_source_id: 'ds', started_at: '2026-12-18', status: 'running', error_message: 'secret' };
  const state = { permission: 'admin', foreign: false, denied: false, wrong: false };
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
    if (path === 'knowledge-bases/kb') return Response.json({ success: true, data: { ...bases[0], type: 'document', my_permission: state.permission } });
    if (method !== 'GET' && !path.endsWith('resource-ancestors')) {
      calls.push(method + ' ' + path);
      bodies.push(body);
      if (state.denied) return new Response(null, { status: 403 });
    }
    switch (method + ' ' + path) {
      case 'GET datasource/types': return Response.json([{ type: 'rss', name: '公开订阅' }]);
      case 'GET datasource?kb_id=kb': return Response.json([ds]);
      case 'GET datasource/ds': return Response.json(state.foreign ? { ...ds, knowledge_base_id: 'other' } : ds);
      case 'GET datasource/ds/logs?limit=50&offset=0': return Response.json([log]);
      case 'GET datasource/logs/log': return Response.json(log);
      case 'GET datasource/ds/resources': return Response.json([{ external_id: 'A' }, { external_id: 'B' }]);
      case 'GET datasource/ds/resources?parent_id=A': return Response.json([{ external_id: 'B', name: '目录', url: 'secret', metadata: { secret: 1 } }]);
      case 'POST datasource/ds/resource-ancestors': deepEqual(body, { resource_ids: ['B'] }); return Response.json({ ancestors: ['A'] });
      case 'POST datasource': return Response.json({ ...body, id: 'new' }, { status: 201 });
      case 'PUT datasource/ds': return Response.json({ ...ds, ...body });
      case 'PATCH datasource/ds/sync-settings': return Response.json({ ...ds, ...body, config: { resource_ids: body.resource_ids } });
      case 'POST datasource/ds/sync': return Response.json(log);
      case 'POST datasource/ds/pause': return Response.json({ status: state.wrong ? 'active' : 'paused' });
      case 'POST datasource/ds/resume': return Response.json({ status: 'active' });
      case 'POST datasource/ds/validate': return Response.json({ status: 'connected' });
      case 'DELETE datasource/ds': return new Response(null, { status: 204 });
      default: throw new Error(path);
    }
  };
  return { ...driver('weknora', fetcher), calls, bodies, state, ds, log };
}
const source = { source: 'ds' };

test('WeKnora 本库同步列表、类型、详情、资源树和日志不带原始错误及密钥', async () => {
  const { run, calls } = sync();
  await run('syncSources');
  await run('syncTypes');
  await run('syncInfo', source);
  await run('syncLogs', source);
  await run('syncLog', { ...source, log: 'log' });
  await run('syncResources', { ...source, parent: 'A' });
  await run('syncAncestors', { ...source, ids: 'B' });
  deepEqual(calls, []);
});
test('WeKnora 新增公开订阅、改名、局部设置、执行和删除均经过确认并核对回执', async () => {
  const { run, calls, bodies, preview } = sync();
  await run('syncCreate', { name: '手册', feeds: 'https://feed.example/book,http://feed.example/rss?category=books&lang=zh' });
  await run('syncRename', { ...source, name: '新名' });
  await run('syncSettings', { ...source, mode: 'full', conflict: 'overwrite', deletions: 'true', schedule: '0 0 9 * * *', ids: 'A\nB' });
  const pending = await preview('syncRun', source);
  equal(calls.length, 3);
  equal((await pending.submit()).status, 'processing');
  for (const act of ['syncPause', 'syncResume', 'syncValidate', 'syncDelete']) await run(act, source);
  deepEqual(calls, ['POST datasource', 'PUT datasource/ds', 'PATCH datasource/ds/sync-settings', 'POST datasource/ds/sync',
    'POST datasource/ds/pause', 'POST datasource/ds/resume', 'POST datasource/ds/validate', 'DELETE datasource/ds']);
  deepEqual(bodies[2], { sync_mode: 'full', conflict_strategy: 'overwrite', sync_deletions: true, sync_schedule: '0 0 9 * * *', resource_ids: ['A', 'B'] });
  equal('config' in bodies[1], false);
  equal(JSON.stringify(bodies).includes('secret'), false);
});
test('WeKnora 禁止跨库、跨数据源、无效计划、夹带凭据以及预演后状态和权限变化', async () => {
  const { preview, state, calls, ds, log } = sync();
  const plan = await preview('syncDelete', source);
  ds.updated_at++;
  await rejects(plan.submit(), /documentChanged/u);
  state.foreign = true;
  await rejects(preview('syncRun', source), /writeDenied/u);
  state.foreign = false;
  log.data_source_id = 'other';
  await rejects(preview('syncLog', { ...source, log: 'log' }), /writeDenied/u);
  await rejects(preview('syncCreate', { name: '公开', feeds: 'https://feed.example/rss?token=abc' }), /invalidWebUrl/u);
  await rejects(preview('syncSettings', { ...source, schedule: 'invalid' }), /invalidRequest/u);
  await rejects(preview('syncSettings', { ...source, ids: 'A\nA' }), /invalidRequest/u);
  await rejects(preview('syncSettings', { ...source, ids: 'http://other.example/rss' }), /writeDenied/u);
  await rejects(preview('syncSettings', { ...source, ids: Array.from({ length: 51 }, (_, i) => i).join('\n') }), /invalidRequest/u);
  await rejects(preview('syncSettings', { ...source, credentials: 'secret' }), /invalidRequest/u);
  const run = await preview('syncRun', source);
  state.permission = 'viewer';
  await rejects(run.submit(), /writeDenied/u);
  deepEqual(calls, []);
});
test('WeKnora 拒绝授权与回执不符不重放', async () => {
  const { run, calls, state } = sync();
  state.wrong = true;
  await rejects(run('syncPause', source), /writeUncertain/u);
  state.denied = true;
  await rejects(run('syncValidate', source), /writeDenied/u);
  equal(calls.length, 2);
});
