import { coverage } from './document-coverage.js';
import { deepEqual, equal, match, ok, throws } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { execute } from '../node/operations.js';
import type { DocumentAction, DocumentState } from '../node/types.js';
import { imaFileType } from '../node/tencent-ima-upload.js';

const endpoints = { weknora: 'https://weknora.example/mcp/test-scope', ima: 'https://ima.qq.com' };
const clientId = 'test-client';
const token = 'test-key';
const uploadKey = 'test-rest-key';
const cosOrigin = 'https://ima-test.cos.ap-guangzhou.myqcloud.com';
const source = 'ks_0123456789abcdef01234567';
const secret = { vault_key: 'e'.repeat(64) };
type Params = Record<string, unknown>;
interface Page { items: { id: string; title: string; kind: string; noteTarget?: boolean; wikiTarget?: boolean }[]; nextCursor?: string; incomplete?: boolean }
interface Hit { nodeId: string; title: string; excerpt?: string }

async function connect(kind: keyof typeof endpoints, fetch: typeof globalThis.fetch, rest = false) {
  const generation = randomUUID();
  const value = { version: 2, source, kind, url: endpoints[kind], credential: token, revision: generation,
    username: kind === 'ima' ? clientId : undefined, uploadKey: rest ? uploadKey : undefined };
  const result = await execute({ method: 'vault/seal', params: { source, generation },
    cindy: { secrets: { ...secret, vault_input: JSON.stringify(value) } } });
  ok(result.ok);
  const params = { source, generation, ...result.value as Params, paged: true };
  const request = async (op: string, args: Params = {}) => {
    const reply = await execute({ method: 'vault/' + op, params: { ...params, ...args }, cindy: { secrets: secret } },
      (origin, options) => {
        if (origin === cosOrigin && kind === 'ima') deepEqual(options, { write: true });
        else equal(origin, new URL(endpoints[kind]).origin);
        return fetch;
      });
    for (const credential of [token, uploadKey, 'test-secret', 'test-token']) ok(!JSON.stringify(reply).includes(credential));
    return reply;
  };
  async function read<T = Page>(op: string, args?: Params) {
    const reply = await request(op, args);
    ok(reply.ok, JSON.stringify(reply));
    return reply.value as T;
  }
  async function prepare(targetId: string, filename: string, body: string, mode = 'file') {
    const data = Buffer.from(body);
    const { uploadId } = await read<{ uploadId: string }>('createBegin', {
      targetId, title: '检修记录', filename, size: data.length, mode,
    });
    await read('createChunk', { uploadId, offset: 0, chunk: data.toString('base64') });
    return { uploadId };
  }
  async function inspect(nodeId: string, chunkId?: string) {
    return read<DocumentState>('inspectDocument', { nodeId, chunkId });
  }
  async function review(nodeId: string, action: DocumentAction, content = '', extras: Params = {}) {
    const state = await inspect(nodeId, extras.chunkId as string | undefined);
    ok(state.actions.includes(action), JSON.stringify(state.actions));
    const bytes = Buffer.from(content);
    const { uploadId } = await read<{ uploadId: string }>('mutateDocument', {
      nodeId, action, phase: 'begin', size: bytes.length, expectedVersion: state.version, ...extras,
    });
    if (bytes.length) await read('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') });
    const response = await read<{ challenge: string; body: string }>('mutateDocument', { uploadId, phase: 'review' });
    ok(response.body.includes(state.title));
    return { uploadId, challenge: response.challenge, phase: 'commit' };
  }
  async function change(nodeId: string, action: DocumentAction, content = '', extras: Params = {}) {
    const result = await request('mutateDocument', await review(nodeId, action, content, extras));
    if (result.ok) covered(kind, action);
    return result;
  }
  async function reviewTarget(nodeId: string, action: DocumentAction, targetId: string) {
    const state = await inspect(nodeId);
    const { uploadId } = await read<{ uploadId: string }>('mutateDocument', {
      nodeId, action, targetId, phase: 'begin', size: 0, expectedVersion: state.version,
    });
    return request('mutateDocument', { uploadId, phase: 'review' });
  }
  return { read, request, prepare, inspect, review, change, reviewTarget };
}

// 沿用 WeKnora internal/mcpserver 的夹具形状，真实 SDK 握手并读取逐端点授权的工具。
function endpoint(tools: string[], resolve: (name: string, args: Params) => Params): typeof fetch {
  return async (input, init) => {
    equal(String(input), endpoints.weknora);
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + token);
    if (init?.method === 'GET' || init?.method === 'DELETE') return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body));
    const send = (result: unknown) => Response.json({ jsonrpc: '2.0', id: request.id, result });
    if (request.method === 'initialize') return send({ protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'weknora', version: '0.9.1' } });
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (request.method === 'tools/list') return send({ tools: tools.map(name => ({ name, inputSchema: { type: 'object' } })) });
    equal(request.method, 'tools/call');
    const { name, arguments: args } = request.params;
    ok(tools.includes(name), String(name));
    const result = resolve(name, args);
    return send({ structuredContent: result, content: [{ type: 'text', text: '用结构化结果' }] });
  };
}

const docTools = ['list_knowledge_bases', 'list_documents', 'search_knowledge', 'read_document'];
const wikiTools = ['wiki_index', 'wiki_read_page', 'wiki_search'];
const catalog = { knowledge_bases: [{ id: 'kb1', name: '资料库', capabilities: ['semantic', 'wiki'] }] };

test('WeKnora 按已授权工具隐藏维基，复用分页、搜索、按顺序位置续读和文档引用', async () => {
  const { read, request } = await connect('weknora', endpoint(docTools, (name, args) => {
    if (name === 'list_knowledge_bases') return catalog;
    if (name === 'list_documents') {
      equal(args.knowledge_base_id, 'kb1');
      return { page_size: 1, total: 2, documents: [{ id: 'doc' + args.page, title: '检修规程' + args.page }] };
    }
    if (name === 'search_knowledge') {
      equal(args.mode, 'hybrid');
      const hit = { knowledge_id: 'doc1', knowledge_title: '检修规程1', content: '检查阀门' };
      return { results: [hit, hit] };
    }
    equal(name, 'read_document');
    equal(args.knowledge_id, 'doc1');
    const offset = Number(args.offset);
    return { document: { title: '检修规程1' }, chunks: [{
      chunk_index: 10 + 3 * offset, chunk_id: 'c' + offset, content: offset === 0 ? '检查阀门' : '填写记录',
    }], next_offset: offset === 0 ? 1 : undefined };
  }));
  equal(await read<boolean>('probe'), true);
  const parentId = (await read('bases')).items[0].id;
  const docs = await read('browse', { parentId });
  equal(docs.items.length, 1);
  equal(docs.items[0].kind, 'doc');
  equal((await read('browse', { parentId, cursor: docs.nextCursor })).items[0].title, '检修规程2');
  const hits = await read<Hit[]>('search', { query: '阀门' });
  const nodeId = docs.items[0].id;
  equal(hits.length, 1);
  equal(hits[0].nodeId, nodeId);
  const first = await read<Params>('read', { nodeId });
  equal(first.content, '检查阀门');
  equal(first.nextCursor, '1');
  match(String(first.citation), /检修规程1/u);
  equal((await read<Params>('chunks', { nodeId, cursor: first.nextCursor })).content, '填写记录');
  deepEqual(await request('createBegin'), { ok: false, error: 'invalidRequest' });
  deepEqual(await request('bases', { writeTargets: true }), { ok: false, error: 'writeDenied' });
});

test('WeKnora 维基索引按知识库标识隔离同名页面，搜索不混入邻居，正文带来源', async () => {
  const { read } = await connect('weknora', endpoint([...docTools, ...wikiTools], (name, args) => {
    if (name === 'list_knowledge_bases') return { knowledge_bases: ['kb1', 'kb2'].map(id => ({ id, name: id, capabilities: ['wiki'] })) };
    if (name === 'list_documents') return { documents: [] };
    if (name === 'wiki_index') return { groups: [{ items: [{ slug: 'concept/pump', title: '水泵' }], total: 233 }] };
    const link = '<knowledge_base_id>kb1</knowledge_base_id>\n<link>[[concept/pump|水泵]]</link>';
    if (name === 'wiki_search') {
      equal(args.regex, false);
      return { found_kbs: { 'concept/pump': ['kb1'], 'concept/other': ['kb1'] },
        content: '<search_results><page>' + link + '<summary>设备</summary></page></search_results>' };
    }
    equal(name, 'wiki_read_page');
    deepEqual(args, { knowledge_base_id: 'kb1', slug: 'concept/pump' });
    return { content: '<wiki_page><metadata>' + link + '</metadata><sources>说明书</sources><content>水泵原理</content></wiki_page>' };
  }));
  const pages = [];
  for (const base of (await read('bases')).items) {
    const folder = (await read('browse', { parentId: base.id })).items[0];
    equal(folder.title, '维基页面');
    const page = await read('browse', { parentId: folder.id });
    equal(page.incomplete, true);
    pages.push(page.items[0].id);
  }
  ok(pages[0] !== pages[1]);
  const hits = await read<Hit[]>('search', { query: '泵' });
  equal(hits.length, 1);
  equal(hits[0].nodeId, pages[0]);
  const result = await read<Params>('read', { nodeId: pages[0] });
  equal(result.content, '水泵原理\n\n参考来源\n说明书');
  equal(result.title, '水泵');
  const page = await read<{ items: { excerpt?: boolean }[] }>('chunks', { nodeId: pages[0], structured: true });
  equal(page.items[0].excerpt, true);
});

function ima(resolve: (path: string, args: Params) => Params, file?: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    equal(url.origin, endpoints.ima);
    const headers = new Headers(init?.headers);
    if (init?.method === 'GET') {
      equal(headers.has('ima-openapi-apikey'), false);
      equal(headers.has('ima-openapi-clientid'), false);
      equal(headers.has('authorization'), false);
      equal(url.pathname, '/private/notes.txt');
      return new Response(file);
    }
    equal(init?.method, 'POST');
    equal(headers.get('ima-openapi-clientid'), clientId);
    equal(headers.get('ima-openapi-apikey'), token);
    return Response.json({ code: 0, data: resolve(url.pathname.replace('/openapi/', ''), JSON.parse(String(init.body))) });
  };
}

// 腾讯 WeKnora internal/datasource/connector/ima/fake_ima_test.go 的媒体类型和笔记正文流程。
test('ima 空查询与游标，保留文件夹 media_id，搜索摘要、笔记正文和任务引用一致', async () => {
  const folder = { media_id: 'folder_ab', title: '装置', media_type: 99, parent_folder_id: 'lib' };
  const note = { media_id: 'n1', title: '操作笔记', media_type: 11, parent_folder_id: 'folder_ab', folder_id: 'folder_ab' };
  const { read } = await connect('ima', ima((path, params) => {
    switch (path) {
      case 'wiki/v1/search_knowledge_base':
        equal(params.query, '');
        return params.cursor === '第二页'
          ? { info_list: [{ id: 'other', name: '其他' }], is_end: true }
          : { info_list: [{ id: 'lib', name: '检修' }], is_end: false, next_cursor: '第二页' };
      case 'wiki/v1/get_knowledge_list':
        equal(params.knowledge_base_id, 'lib');
        if (!('folder_id' in params)) return { knowledge_list: [folder] };
        equal(params.folder_id, 'folder_ab');
        return { knowledge_list: [note] };
      case 'wiki/v1/search_knowledge':
        if (params.knowledge_base_id === 'other') throw new Error('订阅知识库无权读取');
        return { info_list: [folder, { ...note, highlight_content: '检查轴承' }] };
      case 'wiki/v1/get_media_info':
        equal(params.media_id, 'n1');
        return { media_type: 11, notebook_ext_info: { notebook_id: 'note-1' } };
      default:
        equal(path, 'note/v1/get_doc_content');
        deepEqual(params, { note_id: 'note-1', target_content_format: 0 });
        return { content: '检查轴承并润滑' };
    }
  }));
  equal(await read<boolean>('probe'), true);
  const bases = await read('bases');
  equal((await read('bases', { cursor: bases.nextCursor })).items[0].title, '其他');
  const dir = (await read('browse', { parentId: bases.items[0].id })).items[0];
  equal(dir.kind, 'folder');
  const doc = (await read('browse', { parentId: dir.id })).items[0];
  equal(doc.kind, 'doc');
  const hits = await read<Hit[]>('search', { query: '轴承' });
  equal(hits.length, 1);
  equal(hits[0].nodeId, doc.id);
  equal(hits[0].excerpt, '检查轴承');
  const result = await read<Params>('read', { nodeId: doc.id });
  equal(result.content, '检查轴承并润滑');
  match(String(result.citation), /操作笔记/u);
});

test('ima 无原文权限、非法跳转和带认证头文件均不返回伪正文，签名下载不携带账号凭据', async () => {
  let url_info: Params = { url: endpoints.ima + '/private/notes.txt?signature=private-marker' };
  const { read, request } = await connect('ima', ima(path => {
    if (path === 'wiki/v1/search_knowledge_base') return { info_list: [], is_end: true };
    if (path === 'wiki/v1/get_addable_knowledge_base_list') return { addable_knowledge_base_list: [{ id: 'a', name: '我的库' }] };
    if (path === 'wiki/v1/get_knowledge_list') return { knowledge_list: [{ media_id: 'm', title: '说明.txt' }] };
    equal(path, 'wiki/v1/get_media_info');
    return { media_type: 13, url_info };
  }, '正文'));
  const parentId = (await read('bases')).items[0].id;
  const nodeId = (await read('browse', { parentId })).items[0].id;
  const result = await read<Params>('read', { nodeId });
  equal(result.content, '正文');
  ok(!JSON.stringify(result).includes('private-marker'));
  for (url_info of [{}, { url: 'https://ima.qq.com.invalid/private' },
    { url: 'http://127.0.0.1/' }, { url: endpoints.ima + '/private/notes.txt', headers: { Authorization: 'not-forwarded' } }]) {
    deepEqual(await request('read', { nodeId }), { ok: false, error: 'imaOriginalUnavailable' });
  }
  deepEqual(await request('createBegin'), { ok: false, error: 'invalidRequest' });
});

test('ima 对鉴权错误和重复游标明确失败，未向调用方泄露服务响应', async () => {
  const failed = await connect('ima', async () => Response.json({ code: 0, retcode: 110030, errmsg: token, data: {} }));
  deepEqual(await failed.request('probe'), { ok: false, error: 'connectionFailed' });
  const stuck = await connect('ima', ima(() => ({ info_list: [], is_end: false, next_cursor: 'stuck' })));
  deepEqual(await stuck.request('search', { query: '检查' }), { ok: false, error: 'operationFailed' });
});

test('WeKnora 文档和维基并行检索，任一类暂时不可用时保留可读命中', async () => {
  let unavailable = 'wiki_search';
  const { read } = await connect('weknora', endpoint([...docTools, ...wikiTools], (name) => {
    if (name === 'list_knowledge_bases') return catalog;
    if (name === unavailable) throw new Error('暂时不可用');
    if (name === 'search_knowledge') return { results: [{ knowledge_id: 'doc1', knowledge_title: '水泵检修' }] };
    equal(name, 'wiki_search');
    return { content: '<page><knowledge_base_id>kb1</knowledge_base_id><link>[[pump|水泵维基]]</link></page>' };
  }));
  const search = async () => (await read<Hit[]>('search', { query: '水泵' })).map(hit => hit.title);
  deepEqual(await search(), ['水泵检修']);
  unavailable = 'search_knowledge';
  deepEqual(await search(), ['水泵维基']);
  unavailable = '';
  deepEqual(await search(), ['水泵检修', '水泵维基']);
});

// WeKnora server.go → tools_ingest.go，SDK 调用只能新增，不能用目标 ID 修改原文。
test('WeKnora 在 MCP 授权范围内导入正文、网址和提取出的文件内容，停用后不提交', async () => {
  const writes: Params[] = [];
  const tools = [...docTools, 'add_document'];
  const { read, request, prepare } = await connect('weknora', endpoint(tools, (name, args) => {
    if (name === 'list_knowledge_bases') return catalog;
    if (name === 'list_documents') return { documents: [{ id: 'new', title: '检修记录' }] };
    equal(name, 'add_document');
    writes.push(args);
    return { knowledge_base_id: 'kb1', document: { id: 'new', parse_status: 'pending' } };
  }));
  const targetId = (await read('bases', { writeTargets: true })).items[0].id;
  const doc = (await read('browse', { parentId: targetId })).items[0].id;
  const commit = async (filename: string, body: string, mode: string) =>
    read<Params>('createFinish', await prepare(targetId, filename, body, mode));
  const first = await commit('检修记录.md', '# 说明', 'text');
  equal(first.documentId, doc);
  equal(first.status, 'processing');
  await commit('说明.txt', '正文', 'file');
  await commit('网页.url', 'https://example.com/abc', 'url');
  const target = { knowledge_base_id: 'kb1', title: '检修记录' };
  deepEqual(writes, [
    { ...target, content: '# 说明', publish: true },
    { ...target, content: '正文', publish: true },
    { ...target, url: 'https://example.com/abc' },
  ]);
  deepEqual(await request('createFinish', await prepare(doc, '说明.txt', '正文')), { ok: false, error: 'writeDenied' });
  deepEqual(await request('createFinish', await prepare(targetId, '示例.mp4', '文件')), { ok: false, error: 'textOnly' });
  const draft = await prepare(targetId, '说明.txt', '正文');
  tools.pop();
  deepEqual(await request('createFinish', draft), { ok: false, error: 'writeDenied' });
  equal(writes.length, 3);
});

test('WeKnora 同源 API 用独立密钥上传原件，MCP 未授权新增时也能用已配置 API 上传和新建', async () => {
  const calls: string[] = [];
  const mcp = endpoint(docTools, name => { equal(name, 'list_knowledge_bases'); return catalog; });
  let code = 200;
  const { read, request, prepare } = await connect('weknora', async (input, init) => {
    const headers = new Headers(init?.headers);
    if (String(input) === endpoints.weknora) {
      equal(headers.has('x-api-key'), false);
      return mcp(input, init);
    }
    equal(init?.method, 'POST');
    equal(init.redirect, 'error');
    equal(headers.has('authorization'), false);
    equal(headers.get('x-api-key'), uploadKey);
    const action = String(input).split('/').at(-1)!;
    equal(String(input), 'https://weknora.example/api/v1/knowledge-bases/kb1/knowledge/' + action);
    calls.push(action);
    if (action === 'file') {
      ok(init.body instanceof FormData);
      equal(init.body.get('fileName'), '检修记录.pdf');
      const file = init.body.get('file');
      ok(file instanceof Blob);
      equal(await file.text(), '原件');
    } else {
      const body = JSON.parse(String(init.body));
      deepEqual(body, action === 'manual'
        ? { title: '检修记录', content: '新文档', status: 'publish' }
        : { title: '检修记录', url: 'https://example.com/help' });
    }
    if (code !== 200) return new Response('失败', { status: code });
    return Response.json({ success: true, data: { id: 'doc2', knowledge_base_id: 'kb1', parse_status: 'completed' } });
  }, true);
  const target = (await read('bases', { writeTargets: true })).items[0].id;
  const file = () => prepare(target, '稿件.pdf', '原件');
  equal((await read<Params>('createFinish', await file())).status, 'completed');
  await read('createFinish', await prepare(target, '文档.md', '新文档', 'text'));
  await read('createFinish', await prepare(target, '网址.url', 'https://example.com/help', 'url'));
  for (const [status, error] of [[409, 'documentExists'], [403, 'writeDenied'], [503, 'writeUncertain']] as const) {
    code = status;
    deepEqual(await request('createFinish', await file()), { ok: false, error });
  }
  deepEqual(calls, ['file', 'manual', 'url', 'file', 'file', 'file']);
});

const addable = { addable_knowledge_base_list: [{ id: 'lib', name: '可添加库' }], is_end: true };
const cos = { token: 'test-token', secret_id: 'test-id', secret_key: 'test-secret', start_time: 1860000000,
  expired_time: 1860003600, bucket_name: 'ima-test', region: 'ap-guangzhou', cos_key: 'demo/file.txt' };

test('ima 仅展示可添加库，按官方顺序把中文原件传至子目录，临时 COS 身份与 ima 密钥互不混用', async () => {
  const calls: string[] = [];
  const target = { knowledge_base_id: 'lib', folder_id: 'folder_x' };
  const raw = { file_name: '记录.txt', file_size: 12 };
  const api = ima((path, args) => {
    if (path === 'note/v1/list_notebook') return { note_folder_infos: [], is_end: true };
    if (path.endsWith('get_addable_knowledge_base_list')) {
      return args.cursor ? addable : { is_end: false, next_cursor: '下一页', addable_knowledge_base_list: [] };
    }
    if (path.endsWith('get_knowledge_list')) return { knowledge_list: args.folder_id
      ? [{ media_id: 'mid', title: '记录.txt', media_type: 13 }]
      : [{ media_id: 'folder_x', title: '项目', media_type: 99 }] };
    calls.push(path);
    if (path.endsWith('check_repeated_names')) {
      deepEqual(args, { ...target, params: [{ name: '记录.txt', media_type: 13 }] });
      return { results: [{ name: '记录.txt', is_repeated: false }] };
    }
    if (path.endsWith('create_media')) {
      deepEqual(args, { ...raw, knowledge_base_id: 'lib', file_ext: 'txt', content_type: 'text/plain' });
      return { media_id: 'mid', cos_credential: cos };
    }
    deepEqual(args, { ...target, title: '记录.txt', media_type: 13, media_id: 'mid', file_info: { ...raw, cos_key: cos.cos_key } });
    return { media_id: 'mid' };
  });
  const { read, prepare } = await connect('ima', async (input, init) => {
    if (init?.method !== 'PUT') return api(input, init);
    calls.push('PUT');
    equal(String(input), cosOrigin + '/demo/file.txt');
    const headers = new Headers(init.headers);
    equal(headers.has('ima-openapi-clientid'), false);
    equal(headers.has('ima-openapi-apikey'), false);
    equal(headers.get('x-cos-security-token'), cos.token);
    equal(headers.get('x-cos-forbid-overwrite'), 'true');
    // 由 @oomol-lab/open-connector 1.12.1 原包的 upload_file_to_knowledge_base 生成。
    ok(headers.get('authorization')?.endsWith('q-signature=e7377357b66d650bd77502b8cf62e289e26d90c5'));
    equal(await new Response(init.body).text(), '示例文档');
    return new Response('');
  });
  const base = (await read('bases', { writeTargets: true })).items[0];
  equal(base.title, '可添加库');
  const folder = (await read('browse', { parentId: base.id })).items[0];
  const result = await read<Params>('createFinish', await prepare(folder.id, '记录.txt', '示例文档'));
  equal(result.documentId, (await read('browse', { parentId: folder.id })).items[0].id);
  equal(result.title, '记录.txt');
  deepEqual(calls, ['wiki/v1/check_repeated_names', 'wiki/v1/create_media', 'PUT', 'wiki/v1/add_knowledge']);
});

test('ima 根目录导入网址必须使用知识库 ID，拒绝非公网地址、业务拒绝和伪成功', async () => {
  const url = 'https://example.com/wiki';
  let ret = 0;
  let imported = 0;
  const { read, request, prepare } = await connect('ima', ima((path, args) => {
    if (path === 'note/v1/list_notebook') return { note_folder_infos: [], is_end: true };
    if (path.endsWith('get_addable_knowledge_base_list')) return addable;
    equal(path, 'wiki/v1/import_urls');
    deepEqual(args, { knowledge_base_id: 'lib', folder_id: 'lib', urls: [url] });
    imported++;
    return { results: { [url]: { ret_code: ret, media_id: 'linked' } } };
  }));
  const base = (await read('bases', { writeTargets: true })).items[0];
  const submit = async (value: string) => request('createFinish', await prepare(base.id, '网页.url', value, 'url'));
  ok((await submit(url)).ok);
  ret = 110030;
  deepEqual(await submit(url), { ok: false, error: 'writeDenied' });
  deepEqual(await submit('http://127.0.0.1/a'), { ok: false, error: 'invalidWebUrl' });
  equal(imported, 2);
});

test('ima 预检、重名、撤销授权、伪造 COS 地址和 PUT 失败均阻止 add_knowledge，失败不自动重试', async () => {
  const calls: string[] = [];
  let failure = '';
  const api = ima((path, args) => {
    if (path === 'note/v1/list_notebook') throw new Error('未授权访问笔记');
    if (path.endsWith('get_addable_knowledge_base_list')) return failure === 'denied' ? {} : addable;
    calls.push(path.split('/').at(-1)!);
    ok(!Object.hasOwn(args, 'folder_id'));
    if (path.endsWith('check_repeated_names')) return { results: [{ name: '笔记.md', is_repeated: failure === 'duplicate' }] };
    equal(path, 'wiki/v1/create_media');
    return { media_id: 'm', cos_credential: failure === 'unsafe' ? { ...cos, bucket_name: 'not.example.com/' } : cos };
  });
  const { read, request, prepare } = await connect('ima', async (input, init) => {
    if (init?.method !== 'PUT') return api(input, init);
    calls.push('PUT');
    return new Response('', { status: 503 });
  });
  const kb = (await read('bases', { writeTargets: true })).items[0].id;
  const fail = async (condition: string, expected: string) => {
    failure = condition;
    const draft = condition === 'invalid' ? await prepare(kb, '图片.png', '伪造') : await prepare(kb, '笔记.md', '内容', 'text');
    deepEqual(await request('createFinish', draft), { ok: false, error: expected });
  };
  await fail('invalid', 'formatUnsupported');
  await fail('denied', 'writeDenied');
  await fail('duplicate', 'documentExists');
  await fail('unsafe', 'writeUncertain');
  await fail('put', 'writeUncertain');
  deepEqual(calls, ['check_repeated_names', 'check_repeated_names', 'create_media', 'check_repeated_names', 'create_media', 'PUT']);
  equal(imaFileType('示例.epub', Buffer.from('abc')).mediaType, 21);
  equal(imaFileType('示例.html', Buffer.from('abc')).mediaType, 20);
  throws(() => imaFileType('示例.html', new Uint8Array(10 * 1024 * 1024 + 1)), /uploadTooLarge/u);
});

const completed = { ok: true, value: { status: 'completed' } };
const processing = { ok: true, value: { status: 'processing' } };

test('WeKnora MCP 只对手写文档提供覆盖，保留草稿，撤权、版本变化、取消和错误删除回执均不重试', async () => {
  const tools = [...docTools, 'update_document', 'delete_document'];
  const doc = { id: 'a', title: '手写文档', file_type: 'manual', parse_status: 'draft', updated_at: '2026-12-18T11:00:00Z' };
  const writes: Params[] = [];
  let mismatch = false;
  const client = await connect('weknora', endpoint(tools, (name, args) => {
    if (name === 'list_knowledge_bases') return catalog;
    if (name === 'list_documents') return { documents: [doc] };
    if (name === 'read_document') return { knowledge_base: { id: 'kb1' }, document: doc, chunks: [{ content: '仅节选' }] };
    writes.push({ name, ...args });
    if (name === 'delete_document') return { deleted: true, knowledge_id: mismatch ? '另一篇' : doc.id };
    return { document: doc };
  }));
  const parentId = (await client.read('bases')).items[0].id;
  const id = (await client.read('browse', { parentId })).items[0].id;
  const state = await client.inspect(id);
  deepEqual(state.actions, ['edit', 'replace', 'delete']);
  equal(state.content, undefined);
  match(state.warning ?? '', /完整/u);
  const cancel = await client.review(id, 'delete');
  await client.read('createCancel', { uploadId: cancel.uploadId });
  deepEqual(await client.request('mutateDocument', cancel), { ok: false, error: 'invalidRequest' });
  const stale = await client.review(id, 'edit', '过期修改');
  doc.updated_at = '2026-12-18T11:00:01Z';
  deepEqual(await client.request('mutateDocument', stale), { ok: false, error: 'documentChanged' });
  const revoked = await client.review(id, 'delete');
  tools.pop();
  deepEqual(await client.request('mutateDocument', revoked), { ok: false, error: 'writeDenied' });
  equal(writes.length, 0);
  deepEqual(await client.change(id, 'edit', '中文正文\n'), completed);
  deepEqual(await client.change(id, 'replace', '替换正文\n', { filename: '新文件.txt' }), completed);
  deepEqual(writes, ['中文正文\n', '替换正文'].map(content => ({
    name: 'update_document', knowledge_id: doc.id, content, publish: false,
  })));
  doc.file_type = 'pdf';
  tools.push('delete_document');
  deepEqual((await client.inspect(id)).actions, ['delete']);
  mismatch = true;
  deepEqual(await client.change(id, 'delete'), { ok: false, error: 'writeUncertain' });
  mismatch = false;
  deepEqual(await client.change(id, 'delete'), completed);
  equal(writes.length, 4);
});

// 以真实 Worker、MCP SDK 和 WeKnora 同源 API 路由测试，确认两个身份不会混用。
function restFixture(handler: (path: string, method: string, body: Params) => Response) {
  const mcp = endpoint([...docTools, ...wikiTools], name => {
    if (name === 'list_knowledge_bases') return { knowledge_bases: [...catalog.knowledge_bases, { id: 'kb2', name: '资料库' }] };
    if (name === 'list_documents') return { documents: [{ id: 'doc1', title: '手写文档' }] };
    if (name === 'wiki_index') return { groups: [{ items: [{ slug: 'guide/首页', title: '首页' }] }] };
    if (name === 'read_document') return { chunks: [{ chunk_id: 'part1', chunk_index: 2, content: '节选' }] };
    throw new Error('不得调用未声明的工具');
  });
  return connect('weknora', async (url, init) => {
    if (String(url) === endpoints.weknora) return mcp(url, init);
    const endpoint = new URL(String(url));
    equal(endpoint.origin, 'https://weknora.example');
    equal(new Headers(init?.headers).get('X-API-Key'), uploadKey);
    equal(new Headers(init?.headers).has('authorization'), false);
    equal(init?.redirect, 'error');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    return handler(decodeURIComponent(endpoint.pathname + endpoint.search), String(init?.method), body);
  }, true);
}

test('WeKnora REST 维护同名知识库下的原文、标题、摘要和目录，异步任务核对回执', async () => {
  const doc = { id: 'doc1', knowledge_base_id: 'kb1', type: 'manual', title: '手写文档', parse_status: 'completed',
    metadata: { content: '完整原文\n', version: 1, status: 'publish' }, folder_path: '旧址', custom_metadata: { 作者: '测试' } };
  const writes: Params[] = [];
  const client = await restFixture((path, method, body) => {
    if (method === 'GET') {
      equal(path, '/api/v1/knowledge/doc1');
      return Response.json({ success: true, data: doc });
    }
    writes.push({ path, method, ...body });
    if (path.endsWith('/folder')) return Response.json({ success: true, data: { moved_count: 1, folder_path: body.folder_path } });
    if (path.endsWith('/move')) return Response.json({ success: true, data: {
      task_id: 'task', source_kb_id: 'kb1', target_kb_id: 'kb2', knowledge_count: 1,
    } });
    if (method === 'DELETE') return Response.json({ success: true, data: { task_id: 'deletion-task' } });
    const parsing = path.endsWith('/reparse') || path.includes('/manual/');
    return Response.json({ success: true, data: { ...doc, parse_status: parsing ? 'pending' : 'completed' } });
  });
  const [source, target] = (await client.read('bases')).items;
  const id = (await client.read('browse', { parentId: source.id })).items[1].id;
  const state = await client.inspect(id);
  equal(state.content, doc.metadata.content);
  ok(!state.actions.includes('editChunk'));
  deepEqual(await client.change(id, 'edit', '改后\n'), processing);
  deepEqual(await client.change(id, 'rename', '', { title: '新标题' }), completed);
  deepEqual(await client.change(id, 'metadata', '{"summary":"摘要","metaFields":"{}"}'), completed);
  deepEqual(await client.change(id, 'moveFolder', '', { targetId: '' }), completed);
  deepEqual(await client.change(id, 'moveFolder', '', { targetId: '../越界' }), { ok: false, error: 'invalidRequest' });
  deepEqual(await client.reviewTarget(id, 'move', '未列出的库'), { ok: false, error: 'writeDenied' });
  deepEqual(await client.change(id, 'move', '', { targetId: target.id }), processing);
  deepEqual(await client.change(id, 'reparse'), processing);
  doc.parse_status = 'finalizing';
  deepEqual(await client.change(id, 'stop'), completed);
  deepEqual(await client.change(id, 'delete'), processing);
  const path = '/api/v1/knowledge/';
  deepEqual(writes, [
    { path: path + 'manual/doc1', method: 'PUT', content: '改后\n', title: '手写文档', status: 'publish' },
    { path: path + 'doc1', method: 'PUT', title: '新标题' },
    { path: path + 'doc1', method: 'PUT', description: '摘要', custom_metadata: {} },
    { path: path + 'folder', method: 'POST', kb_id: 'kb1', knowledge_ids: ['doc1'], folder_path: '' },
    { path: path + 'move', method: 'POST', knowledge_ids: ['doc1'], source_kb_id: 'kb1', target_kb_id: 'kb2', mode: 'reparse' },
    { path: path + 'doc1/reparse', method: 'POST' }, { path: path + 'doc1/cancel-parse', method: 'POST' },
    { path: path + 'doc1', method: 'DELETE' },
  ]);
});

test('WeKnora 分块按原始 ID 及修订版本更新、停用或删除，拒绝跨文档 ID 与并发冲突', async () => {
  const part = { id: 'part1', knowledge_id: 'doc1', content: '完整分块', content_revision: 0, is_enabled: true };
  let stale = false;
  const writes: Params[] = [];
  const client = await restFixture((path, method, body) => {
    if (path === '/api/v1/knowledge/doc1') return Response.json({ success: true, data: {
      id: 'doc1', title: '手写文档', knowledge_base_id: 'kb1', parse_status: 'completed',
    } });
    if (path === '/api/v1/chunks/by-id/part1') return Response.json({ success: true, data: part });
    equal(path, '/api/v1/chunks/doc1/part1');
    writes.push({ method, ...body });
    if (stale) return new Response('', { status: 409 });
    return Response.json(method === 'DELETE' ? { success: true } : { success: true, data: part });
  });
  const parentId = (await client.read('bases')).items[0].id;
  const nodeId = (await client.read('browse', { parentId })).items[1].id;
  const chunkId = (await client.read('chunks', { nodeId, structured: true })).items[0].id;
  equal(chunkId, 'part1');
  const state = await client.inspect(nodeId, chunkId);
  equal(state.content, '完整分块');
  deepEqual(state.actions, ['editChunk', 'deleteChunk', 'disable']);
  deepEqual(await client.change(nodeId, 'editChunk', '新分块', { chunkId }), completed);
  deepEqual(await client.change(nodeId, 'disable', '', { chunkId }), completed);
  part.is_enabled = false;
  deepEqual(await client.change(nodeId, 'enable', '', { chunkId }), completed);
  stale = true;
  deepEqual(await client.change(nodeId, 'editChunk', '冲突', { chunkId }), { ok: false, error: 'documentChanged' });
  stale = false;
  deepEqual(await client.change(nodeId, 'deleteChunk', '', { chunkId }), completed);
  part.knowledge_id = '别的文档';
  deepEqual(await client.request('inspectDocument', { nodeId, chunkId }), { ok: false, error: 'writeDenied' });
  deepEqual(writes, [
    { method: 'PUT', content: '新分块', expected_revision: 0 }, { method: 'PUT', is_enabled: false, expected_revision: 0 },
    { method: 'PUT', is_enabled: true, expected_revision: 0 }, { method: 'PUT', content: '冲突', expected_revision: 0 },
    { method: 'DELETE' },
  ]);
});

test('WeKnora 维基按层级 slug 定位，以原生 version 更新、归档、移动和删除', async () => {
  const page = { id: 'w', knowledge_base_id: 'kb1', slug: 'guide/首页', title: '首页', content: '原文', version: 5, status: 'published' };
  let conflict = false;
  const changes: Params[] = [];
  const client = await restFixture((path, method, body) => {
    const base = '/api/v1/knowledgebase/kb1/wiki/';
    if (path === base + 'revisions/guide/首页?limit=200') return Response.json({ current_version: 5, revisions: [] });
    if (path === base + 'folders') return Response.json({ folders: [{ name: '说明', id: 'abc' }] });
    if (path === base + 'move-page') {
      deepEqual(body, { slug: page.slug, folder_id: 'abc' });
      return Response.json({ ...page, folder_id: 'abc' });
    }
    equal(path, base + 'pages/guide/首页');
    if (method === 'GET') return Response.json(page);
    if (method === 'DELETE') return new Response(null, { status: 204 });
    changes.push(body);
    if (conflict) return new Response('', { status: 409 });
    return Response.json({ ...page, ...body, version: page.version + 1 });
  });
  const parentId = (await client.read('bases')).items[0].id;
  const wiki = (await client.read('browse', { parentId })).items[0].id;
  const id = (await client.read('browse', { parentId: wiki })).items[0].id;
  deepEqual(await client.change(id, 'edit', '更新'), completed);
  deepEqual(await client.change(id, 'archive'), completed);
  page.status = 'archived';
  deepEqual(await client.change(id, 'unarchive'), completed);
  deepEqual(await client.change(id, 'moveFolder', '', { targetId: '说明' }), completed);
  conflict = true;
  deepEqual(await client.change(id, 'rename', '', { title: '冲突' }), { ok: false, error: 'documentChanged' });
  deepEqual(await client.change(id, 'delete'), completed);
  deepEqual(changes, [{ content: '更新', version: 5 }, { status: 'archived', version: 5 },
    { status: 'published', version: 5 }, { title: '冲突', version: 5 }]);
});

test('ima 我的笔记支持同名笔记本、目录游标与正文检索，创建、追加和加入知识库都使用上游标识', async () => {
  const writes: Params[] = [];
  const note = { note_id: 'note-1', title: '检修记录', modify_time: 1777001, summary: '设备点检' };
  let body = '检查轴承';
  const client = await connect('ima', ima((path, params) => {
    if (path === 'wiki/v1/search_knowledge_base') return { info_list: [{ id: 'lib', name: '检修' }] };
    if (path === 'wiki/v1/get_addable_knowledge_base_list') return addable;
    if (path === 'wiki/v1/search_knowledge') return { info_list: [] };
    if (path === 'note/v1/list_notebook') {
      equal(params.limit, 20);
      return params.cursor === '0'
        ? { note_folder_infos: [{ name: '同名', folder_id: 'other' }], is_end: false, next_cursor: '1' }
        : { note_folder_infos: [{ name: '同名', folder_id: 'book' }], is_end: true };
    }
    if (path === 'note/v1/list_note') {
      if (params.folder_id) equal(params.folder_id, 'book');
      return params.cursor === ''
        ? { note_book_list: [{ note_id: 'other', title: note.title }], is_end: false, next_cursor: 'next' }
        : { note_book_list: [note], is_end: true };
    }
    if (path === 'note/v1/get_doc_content') {
      deepEqual(params, { note_id: 'note-1', target_content_format: 0 });
      return { content: body };
    }
    if (path === 'note/v1/search_note') {
      deepEqual(params.query_info, { content: '轴承' });
      return { search_note_infos: [{ note_book_info: note }] };
    }
    writes.push({ path, ...params });
    if (path === 'wiki/v1/add_knowledge') return { media_id: 'media-1' };
    return { note_id: note.note_id };
  }));
  const bases = await client.read('bases');
  const notes = bases.items.find(item => item.title === '我的笔记')!;
  const first = await client.read('browse', { parentId: notes.id });
  equal(first.items[0].title, '全部笔记');
  const book = (await client.read('browse', { parentId: notes.id, cursor: first.nextCursor })).items[0];
  const cursor = (await client.read('browse', { parentId: book.id })).nextCursor;
  const id = (await client.read('browse', { parentId: book.id, cursor })).items[0].id;
  equal((await client.read<Params>('read', { nodeId: id })).content, body);
  const hits = await client.read<Hit[]>('search', { query: '轴承' });
  equal((await client.read<Params>('read', { nodeId: hits[0].nodeId })).content, body);
  const targets = (await client.read('bases', { writeTargets: true })).items;
  const destination = targets.find(item => item.id === book.id);
  equal(destination?.noteTarget, true);
  const create = await client.prepare(book.id, '检修记录.md', '检查轴承', 'text');
  equal((await client.read<Params>('createFinish', create)).documentId, id);
  const stale = await client.review(id, 'append', '已过期');
  body = '已变更正文';
  deepEqual(await client.request('mutateDocument', stale), { ok: false, error: 'documentChanged' });
  const state = await client.inspect(id);
  deepEqual(state.actions, ['append', 'addToLibrary']);
  equal(state.content, undefined);
  match(state.reason ?? '', /未提供覆盖/u);
  ok((await client.change(id, 'append', '补充记录')).ok);
  deepEqual(await client.reviewTarget(id, 'addToLibrary', book.id), { ok: false, error: 'writeDenied' });
  ok((await client.change(id, 'addToLibrary', '', { targetId: targets[0].id })).ok);
  deepEqual(writes, [
    { path: 'note/v1/import_doc', content_format: 1, content: '# 检修记录\n\n检查轴承', folder_id: 'book' },
    { path: 'note/v1/append_doc', note_id: 'note-1', content_format: 1, content: '补充记录' },
    { path: 'wiki/v1/add_knowledge', media_type: 11, note_info: { content_id: 'note-1' }, title: '检修记录', knowledge_base_id: 'lib' },
  ]);
});

test('ima 知识库笔记核对作者权限，拒绝错误回执，普通文件不提供假删除或泄露签名链接', async () => {
  let code = 0;
  let writes = 0;
  const fetch = ima((path, params) => {
    if (path === 'wiki/v1/search_knowledge_base') return { info_list: [{ id: 'lib', name: '检修' }] };
    if (path === 'wiki/v1/get_knowledge_list') return {
      knowledge_list: [{ title: '我的笔记', media_id: 'm' }, { title: '文件', media_id: 'f' }],
    };
    if (path === 'wiki/v1/get_media_info') return params.media_id === 'f'
      ? { media_type: 13, url_info: { url: 'https://ima.qq.com/abc?sign=temporary' } }
      : { media_type: 11, notebook_ext_info: { notebook_id: 'n' } };
    if (path === 'note/v1/get_doc_content') return { content: '记录' };
    equal(path, 'note/v1/append_doc');
    equal(params.note_id, 'n');
    writes++;
    return { note_id: '另一篇' };
  });
  const client = await connect('ima', async (url, init) => {
    if (code && String(url).endsWith('/get_doc_content')) return Response.json({ code, data: {} });
    return fetch(url, init);
  });
  const parentId = (await client.read('bases')).items[0].id;
  const [note, file] = (await client.read('browse', { parentId })).items;
  const state = await client.inspect(file.id);
  deepEqual(state.actions, []);
  ok(!JSON.stringify(state).includes('temporary'));
  deepEqual(await client.change(note.id, 'append', '收到'), { ok: false, error: 'writeUncertain' });
  code = 210005;
  const unavailable = await client.inspect(note.id);
  deepEqual(unavailable.actions, []);
  match(unavailable.reason ?? '', /作者/u);
  code = 210008;
  deepEqual(await client.request('inspectDocument', { nodeId: note.id }), { ok: false, error: 'documentChanged' });
  equal(writes, 1);
});

const covered = coverage('weknora', 'ima');

test('WeKnora 新建独立维基页先查重，拒绝覆盖、网址和未授权目录，保留中文内容', async () => {
  const base = '/api/v1/knowledgebase/kb1/wiki/pages';
  const slug = 'concept/检修记录';
  let exists = false;
  const writes: Params[] = [];
  const client = await restFixture((path, method, body) => {
    if (method === 'GET') {
      equal(path, base + '/' + slug);
      return exists ? Response.json({ id: 'existing' }) : new Response('', { status: 404 });
    }
    equal(method, 'POST');
    equal(path, base);
    writes.push(body);
    return Response.json({ ...body, knowledge_base_id: 'kb1', id: 'new-page' }, { status: 201 });
  });
  const targets = (await client.read('bases', { writeTargets: true })).items.filter(item => item.wikiTarget);
  equal(targets.length, 1);
  const target = targets[0];
  equal(target.title, '资料库 / 维基页面');
  const create = async (name: string, content: string, mode: string) =>
    client.request('createFinish', await client.prepare(target.id, name, content, mode));
  ok((await create('示例.md', '正文\n', 'text')).ok);
  ok((await create('示例.txt', '提取内容\n', 'file')).ok);
  exists = true;
  deepEqual(await create('示例.md', '不得覆盖', 'text'), { ok: false, error: 'documentExists' });
  deepEqual(await create('示例.url', 'https://example.com/page', 'url'), { ok: false, error: 'formatUnsupported' });
  deepEqual(writes, ['正文\n', '提取内容'].map(content => ({
    slug, title: '检修记录', page_type: 'concept', status: 'published', content,
  })));
});

test('WeKnora 恢复维基前读取所选版本，排除同名页面旧快照，版本变化时不写入', async () => {
  const base = '/api/v1/knowledgebase/kb1/wiki/';
  const page = { id: 'new', knowledge_base_id: 'kb1', slug: 'guide/首页', title: '首页', content: '正文', version: 5 };
  const revision = { id: 'snapshot', knowledge_base_id: 'kb1', page_id: 'new', slug: page.slug, version: 3, title: '上一版' };
  let changed = false;
  let restores = 0;
  const client = await restFixture((path, method, body) => {
    if (path === base + 'pages/' + page.slug) return Response.json(page);
    if (path === base + 'revisions/' + page.slug + '?limit=200') return Response.json({
      current_version: 5, total: 2, revisions: [revision],
    });
    if (path === base + 'revisions/' + page.slug + '?limit=200&offset=1') return Response.json({
      current_version: 5, total: 2, revisions: [{ ...revision, id: 'foreign', page_id: 'other', version: 2 }],
    });
    if (path === base + 'revisions/' + page.slug + '?content_version=3') return Response.json({
      current_version: changed ? 6 : 5, revisions: [{ ...revision, content: '上一版正文' }],
    });
    equal(method, 'POST');
    equal(path, base + 'revert');
    deepEqual(body, { slug: page.slug, version: 3 });
    restores++;
    return Response.json({ ...page, version: 6, content: '上一版正文' });
  });
  const parentId = (await client.read('bases')).items[0].id;
  const wiki = (await client.read('browse', { parentId })).items[0].id;
  const id = (await client.read('browse', { parentId: wiki })).items[0].id;
  deepEqual((await client.inspect(id)).versions, [{ id: '3', title: '版本 3 · 上一版' }]);
  deepEqual(await client.reviewTarget(id, 'restore', '2'), { ok: false, error: 'documentChanged' });
  changed = true;
  deepEqual(await client.change(id, 'restore', '', { targetId: '3' }), { ok: false, error: 'documentChanged' });
  changed = false;
  deepEqual(await client.change(id, 'restore', '', { targetId: '3' }), completed);
  equal(restores, 1);
});

test('WeKnora 分块可恢复原始版本 0，使用当前修订号防止并发覆盖', async () => {
  let restores = 0;
  const chunk = { id: 'part1', knowledge_id: 'doc1', content: '现有正文', content_revision: 2, is_enabled: true };
  const client = await restFixture((path, method, body) => {
    if (path === '/api/v1/knowledge/doc1') return Response.json({ success: true, data: {
      id: 'doc1', title: '手写文档', knowledge_base_id: 'kb1', parse_status: 'completed',
    } });
    if (path === '/api/v1/chunks/by-id/part1') return Response.json({ success: true, data: chunk });
    if (path === '/api/v1/chunks/doc1/part1/revisions') return Response.json({ success: true, data: [
      { id: 'rev0', chunk_id: 'part1', knowledge_id: 'doc1', revision: 0, content: '旧正文' },
      { id: 'rev1', chunk_id: 'part2', knowledge_id: 'doc1', revision: 1 },
    ] });
    equal(path, '/api/v1/chunks/doc1/part1/revert');
    equal(method, 'POST');
    deepEqual(body, { revision: 0, expected_revision: 2 });
    restores++;
    return Response.json({ success: true, data: { ...chunk, content_revision: 3 } });
  });
  const parentId = (await client.read('bases')).items[0].id;
  const id = (await client.read('browse', { parentId })).items[1].id;
  const state = await client.inspect(id, 'part1');
  deepEqual(state.versions, [{ id: '0', title: '版本 0' }]);
  ok(!JSON.stringify(state).includes('旧正文'));
  deepEqual(await client.change(id, 'restore', '', { targetId: '0', chunkId: 'part1' }), completed);
  equal(restores, 1);
});
