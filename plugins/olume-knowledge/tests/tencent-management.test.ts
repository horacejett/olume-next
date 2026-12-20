import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { randomUUID } from 'node:crypto';
import { execute } from '../node/operations.js';
import { createTencentAdapter } from '../node/tencent.js';
import { libraryCatalog, manageLibrary, stageLibrary } from '../node/library-management.js';
import { row, type Row } from '../node/provider-read.js';
import type { KnowledgeSource, LibraryInput } from '../node/types.js';
import { recordManagement } from './library-coverage.js';

const key = (...parts: string[]) => Buffer.from(JSON.stringify(parts)).toString('base64url');
const files = JSON.stringify(['甲.txt', '乙.txt'].map(name => ({ name, base64: Buffer.from('示例').toString('base64') })));
const docs = { documents: [key('doc', 'doc1'), key('doc', 'doc2')] };
const aliases = { weknora: 'https://weknora.example/mcp/scope', ima: 'https://ima.qq.com' };
const bases = [{ id: 'kb', name: '测试库' }, { id: 'other', name: '另一个库' }];

function driver(kind: 'weknora' | 'ima', fetcher: typeof fetch) {
  const source: KnowledgeSource = { id: 'fake', name: '测试来源', type: kind, baseUrl: aliases[kind], username: 'client',
    authMode: 'bearer', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '', uploadKey: 'rest-secret' };
  const adapter = createTencentAdapter(kind, fetcher, 'demo-token', 'client', () => fetcher);
  const baseId = kind === 'weknora' ? key('knowledge', 'kb') : key('library', 'kb');
  const preview = async (action: string, values: LibraryInput['values'] = {}) => {
    const input = stageLibrary({ baseId: action === 'createBase' ? undefined : action.startsWith('note') ? key('notes') : baseId, action });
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

function weknora(type = 'document') {
  const downloads: { ids: string[]; bytes: Buffer }[] = [];
  const writes: string[] = [];
  const params: Row[] = [];
  const state = { version: 1, permission: 'admin', denied: false, partial: false, foreign: false, badReceipt: false, untagged: 0, n: 1 };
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
    const path = url.pathname.replace(/^\/api\/v1\//u, '').replace('knowledge-bases/kb', 'kb').replace('knowledgebase/kb/wiki/', 'wiki/');
    const request = method + ' ' + path;
    const data = init?.body && !(init.body instanceof FormData) ? row(JSON.parse(String(init.body))) : {};
    const success = (data?: unknown) => Response.json({ success: true, data });
    const page = (data: Row[]) => success({ total: data.length, data });
    const tag = { id: 't', name: '项目', seq_id: 9, knowledge_base_id: 'kb', knowledge_count: 2, chunk_count: 1 };
    const folder = { id: 'f', knowledge_base_id: 'kb', name: '项目', path: '项目', parent_id: '', page_count: 0, has_children: false };
    const items = Array.from({ length: state.n }, (_, i) => ({ id: i + 1, standard_question: '问题' + i, answers: ['答案'],
      knowledge_base_id: 'kb', is_enabled: true, tag_id: i + 1 === state.untagged ? 0 : 9, updated_at: state.version }));
    const doc = (id: string, kb = 'kb') => ({ id, title: '资料' + id, knowledge_base_id: state.foreign ? 'other' : kb,
      updated_at: state.version, parse_status: id === 'active' ? 'processing' : 'completed', folder_path: '项目' });
    const progress = { task_id: 'task', source_id: 'kb', target_id: 'other', progress: 100, status: 'completed', total: 1, processed: 1 };
    if (method !== 'GET' && !['POST kb/images', 'POST chunker/preview', 'POST image-pipelines/validate', 'POST kb/faq/search', 'POST kb/knowledge/batch-download'].includes(request)) {
      writes.push(request);
      params.push(data);
      if (state.denied || state.partial && writes.length > 1) return new Response(null, { status: 403 });
    }
    const entries = [{ id: 'part#0', knowledge_id: 'doc1', chunk_id: 'part', source_name: '设备',
      caption: '设备图', ocr_text: '铭牌', url: 'https://test.invalid/never-return-secret', attrs: { page: 2 } }];
    switch (request) {
      case 'GET knowledge/doc1/spans':
        equal(url.searchParams.get('attempt'), '2');
        return success({ knowledge_id: 'doc1', attempt: 2, latest_attempt: 3, parse_status: 'failed',
          trace: { status: 'failed', name: '解析', children: [{ name: '读文件', status: 'failed', output: { secret: 'secret' } }] },
          last_error: { stage: '读文件', code: 'DOCREADER_TIMEOUT', message: '超时' } });
      case 'POST chunker/preview':
        return success({ chunks: [{ seq: 1, size_chars: 2, content: data.text }], stats: { count: 1, avg_chars: 2 } });
      case 'POST kb/images': case 'GET kb/images':
        return Response.json({ success: true, data: entries, total: entries.length });
      case 'GET kb/gallery-config': return success({ attributes: ['页码'] });
      case 'GET image-attrs/schema': return success({ version: 1, attributes: ['页码'] });
      case 'GET image-pipelines': return success([{ id: 'p', name: '处理图片' }]);
      case 'POST image-pipelines/validate':
        equal(data.pipeline_id, 'p');
        return success({ valid: false, violations: [{ field: 'ocr', message_key: '必填' }] });
      case 'GET chunks/by-id/part': return success({ id: 'part', knowledge_id: 'doc1', knowledge_base_id: state.foreign ? 'other' : 'kb',
        content_revision: state.version, image_info: JSON.stringify([...entries, { caption: '保留原值' }]) });
      case 'PUT knowledge/image/doc1/part': return success();
      case 'GET models': return success([{ id: 'vec', name: '向量', type: 'Embedding' }]);
      case 'GET knowledge-bases': return success([{ ...bases[0], is_pinned: true }]);
      case 'GET kb': return success({ ...bases[0], type, updated_at: 1, my_permission: state.permission,
        indexing_strategy: { wiki_enabled: type === 'wiki' }, storage_config: { sensitive: 'never-return-secret' } });
      case 'GET knowledge-bases/other': return success({ ...bases[1], type });
      case 'GET kb/knowledge': case 'GET knowledge-bases/other/knowledge':
        return Response.json({ success: true, data: [doc('doc1', path.startsWith('kb') ? 'kb' : 'other')], total: 1 });
      case 'GET knowledge/batch':
        equal(url.searchParams.get('kb_id'), 'kb');
        return success(url.searchParams.getAll('ids').map(id => doc(id)));
      case 'POST knowledge-bases': return success({ id: 'new', name: data.name });
      case 'PATCH kb': return success({ id: 'kb', name: data.name });
      case 'PUT kb/pin': return success({ id: 'kb', is_pinned: false });
      case 'POST kb/profile/generate': return success({ description: '生成的简介' });
      case 'POST kb/duplicate': case 'POST knowledge-bases/copy': case 'GET knowledge-bases/copy/progress/task': return success(progress);
      case 'GET knowledge/move/progress/task': return success({ ...progress, source_kb_id: 'kb' });
      case 'DELETE kb': return success();
      case 'DELETE kb/knowledge': return success({ deleted_count: 1 });
      case 'POST kb/rebuild-index': return success({ document_count: 1, task_ids: ['task'] });
      case 'GET kb/tags': return page([tag]);
      case 'POST kb/tags': case 'PUT kb/tags/t': return success({ ...tag, ...data });
      case 'DELETE kb/tags/t': equal(url.searchParams.get('force'), 'true'); return success();
      case 'GET kb/knowledge/folders': return success({ folders: [{ path: '项目', total_count: 1 }] });
      case 'PUT kb/knowledge/folders': return success({ moved_count: 1, folder_path: data.to });
      case 'POST knowledge/folder': return success({ moved_count: 2, folder_path: data.folder_path });
      case 'POST knowledge/move': return success({ task_id: 'task', knowledge_count: 2, ...data });
      case 'PUT knowledge/tags': return success();
      case 'POST knowledge/batch-delete': case 'POST knowledge/batch-reparse':
        ok(Array.isArray(data.ids) && data.ids.length <= 200);
        return success({ task_id: 'task', deleted_count: state.badReceipt ? 0 : data.ids.length, reparse_count: data.ids.length });
      case 'POST knowledge/doc1/regenerate-summary': return success({ ...doc('doc1'), summary_status: 'completed' });
      case 'POST knowledge/doc2/regenerate-summary': return success({ ...doc('doc2'), summary_status: 'pending' });
      case 'GET chunks/doc1':
        return Response.json({ success: true, total: 1, data: [{ id: 'part', content_revision: state.version, knowledge_id: 'doc1',
          knowledge_base_id: 'kb', content: '数据结构', metadata: { generated_questions: [{ id: 'q', question: '什么是数据结构' }] } }] });
      case 'PUT chunks/doc1/part': return success({ id: 'part', knowledge_id: 'doc1' });
      case 'DELETE chunks/doc1/part': case 'DELETE chunks/doc1':
      case 'DELETE chunks/by-id/part/questions': return success();
      case 'PUT chunks/by-id/part/questions': return success({ id: data.question_id || 'new-q', question: data.question });
      case 'POST chunks/by-id/part/questions/regenerate': return success([{ id: 'q2', question: '新问句' }]);
      case 'POST knowledge/active/cancel-parse': return success(doc('active'));
      case 'POST kb/knowledge/file':
        ok(init?.body instanceof FormData && init.body.get('fileName'));
        return success(doc('uploaded'));
      case 'POST kb/knowledge/batch-download': {
        ok(Array.isArray(data.ids) && data.ids.length > 0 && data.ids.length <= 200);
        const ids = data.ids.map(String);
        const zip = new JSZip();
        for (const id of ids) zip.file(id + '.txt', '原件' + id);
        const bytes = await zip.generateAsync({ type: 'nodebuffer' });
        downloads.push({ ids, bytes });
        if (state.partial && downloads.length === 2) return new Response(null, { status: 403 });
        return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/zip' } });
      }
      case 'GET kb/faq/entries': return page(items);
      case 'GET kb/faq/entries/1': return success(items[0]);
      case 'PUT kb/faq/entries/tags': case 'PUT kb/faq/entries/fields': return success();
      case 'POST kb/faq/search': return success(items);
      case 'GET kb/faq/entries/export': return url.searchParams.get('format') === 'csv' ? new Response('标准问题,答案') : Response.json(items);
      case 'POST kb/faq/entry': case 'PUT kb/faq/entries/1': case 'POST kb/faq/entries/1/similar-questions':
        return success({ ...items[0], ...data });
      case 'POST kb/faq/entries': return success({ task_id: 'task' });
      case 'PATCH kb/faq/entries': case 'DELETE kb/faq/entries': case 'PUT kb/faq/import/last-result/display': return success();
      case 'GET faq/import/progress/task': return success({ ...progress, kb_id: 'kb', success_count: 1, failed_count: 0 });
      case 'GET wiki/folders': return Response.json({ parent_id: '', folders: [folder] });
      case 'POST wiki/folders': case 'PUT wiki/folders/f': return Response.json({ ...folder, ...data });
      case 'DELETE wiki/folders/f': return new Response(null, { status: 204 });
      case 'GET wiki/pages': return Response.json({ pages: [{ id: 'p', knowledge_base_id: 'kb' }], total: 1 });
      case 'GET wiki/stats': return Response.json({ total_pages: 1, total_links: 1, orphan_count: 0, pending_tasks: 0, pending_issues: 1 });
      case 'GET wiki/graph': return Response.json({ nodes: [{ slug: 'p', title: '页面' }], edges: [], meta: { truncated: true } });
      case 'GET wiki/lint': return Response.json({ knowledge_base_id: 'kb', health_score: 80,
        issues: [{ page_slug: 'p', description: '链接失效', auto_fixable: true }] });
      case 'POST wiki/auto-fix': return Response.json({ fixed: 1 });
      case 'GET wiki/issues': return Response.json([{ id: 'i', slug: 'p', knowledge_base_id: 'kb', description: '问题', status: 'pending' }]);
      case 'PUT wiki/issues/i/status': case 'POST wiki/rebuild-links': return Response.json({ message: 'ok' });
      default: throw new Error('未预期的请求 ' + request);
    }
  };
  return { ...driver('weknora', fetcher), writes, params, state, fetcher, downloads };
}

test('WeKnora 选择整个标签时预演列出每项并排除指定条目，原生 by_tag 不接受空标签或其他分类的排除编号', async () => {
  const { state, params, preview, adapter, source, baseId } = weknora('faq');
  state.n = 4;
  state.untagged = 4;
  const values = { grouping: 'tags', groups: ['9'], excluded: ['2'], enabled: 'no', recommended: 'yes', tag: '0' };
  const ui = await libraryCatalog(adapter, source, { action: 'faqBatch', baseId, selection: { grouping: 'tags' } });
  const fields = ui.actions.find(a => a.id === 'faqBatch')?.fields;
  deepEqual(fields?.find(f => f.key === 'groups')?.options?.map(opt => opt.id), ['9']);
  deepEqual(fields?.find(f => f.key === 'excluded')?.options?.map(opt => opt.id), ['1', '2', '3']);
  const review = await preview('faqBatch', values);
  equal(review.result.count, 2);
  deepEqual(review.result.details, ['原标签 · 项目', '修改 · 1 · 问题0', '修改 · 3 · 问题2', '排除 · 2 · 问题1']);
  state.n = 5;
  await rejects(review.submit(), /documentChanged/u);
  state.n = 4;
  await rejects(preview('faqBatch', { ...values, excluded: ['4'] }), /documentChanged/u);
  await rejects(preview('faqBatch', { ...values, groups: ['0'] }), /documentChanged/u);
  await rejects(preview('faqBatch', { ...values, excluded: ['1', '2', '3'] }), /invalidRequest/u);
  equal(params.length, 0);
  await (await preview('faqBatch', values)).submit();
  deepEqual(params, [{ by_tag: { '9': { is_enabled: false, is_recommended: true, tag_id: 0 } }, exclude_ids: [2] }]);
});

test('WeKnora 可单独读取问答全文，按编号批量设置不同的标签、启用和推荐状态', async () => {
  const { run, state, params } = weknora('faq');
  state.n = 2;
  equal((await run('faqList', { entry: '1' })).summary, '问答详情 · 1');
  const config = { enabled: 'keep', recommended: 'keep', tag: 'keep', entries: ['1', '2'] };
  const fields = { '1': { is_enabled: false }, '2': { is_recommended: true } };
  await run('faqBatch', { ...config, individual: JSON.stringify(fields) });
  await run('faqBatch', { ...config, individual: '{"1":{"tag_id":0},"2":{"tag_id":9}}' });
  deepEqual(params, [{ by_id: fields }, { updates: { '1': 0, '2': 9 } }]);
  await rejects(run('faqBatch', { ...config, individual: '{"1":{"tag_id":9}}' }), /invalidRequest/u);
});

test('WeKnora 按原生库管理协议新建、修改、复制、查询进度、清空和删除，预演可无副作用取消', async () => {
  const { run, preview, writes, params, state } = weknora();
  await preview('deleteBase');
  await run('baseInfo');
  equal(writes.length, 0);
  await run('createBase', { name: '新库', type: 'document', embedding_model_id: 'vec' });
  await run('updateBase', { name: '改名', settings: '{"indexing_strategy":{"wiki_enabled":true}}' });
  deepEqual(params[1], { name: '改名', indexing_strategy: { wiki_enabled: true } });
  match((await run('pinBase')).summary, /取消置顶/u);
  await run('generateProfile');
  await run('duplicateBase');
  const copy = await preview('copyBase', { target: 'other' });
  match(copy.result.summary, /覆盖.*另一个库/u);
  state.version++;
  await rejects(copy.submit(), /documentChanged/u);
  ok(!writes.includes('POST knowledge-bases/copy'));
  await run('copyBase', { target: 'other' });
  await run('taskProgress', { kind: 'copy', task: 'task' });
  await run('taskProgress', { kind: 'move', task: 'task' });
  await run('rebuildIndex');
  await run('clearBase');
  await run('deleteBase');
  deepEqual(writes.slice(-3), ['POST kb/rebuild-index', 'DELETE kb/knowledge', 'DELETE kb']);
});

test('WeKnora 批量目录、上传、原件、标签、跨库、删除、重解析和停止均经宿主预演', async () => {
  const { run, params, writes } = weknora();
  await run('tagList');
  await run('tagCreate', { name: '新分类' });
  await run('tagUpdate', { tag: 't', name: '其他', sort: '2' });
  await run('batchTags', { ...docs, tags: ['t'] });
  deepEqual(params.at(-1), { kb_id: 'kb', knowledge_ids: ['doc1', 'doc2'], tag_ids: ['t'] });
  await run('tagDelete', { tag: 't', mode: 'force' });
  await run('batchFolder', { ...docs, folder: '一级/二级' });
  await run('renameFolder', { from: '项目', to: '一级/项目' });
  await run('batchMove', { ...docs, target: 'other', mode: 'reparse' });
  await run('batchUpload', { files });
  equal(writes.filter(w => w === 'POST kb/knowledge/file').length, 2);
  equal((await run('batchDownload', docs)).exportName, '知识库原件.zip');
  await run('batchDelete', docs);
  await run('batchReparse', docs);
  await run('batchStop', { documents: [...docs.documents, key('doc', 'active')] });
  deepEqual(writes.slice(-3), ['POST knowledge/batch-delete', 'POST knowledge/batch-reparse', 'POST knowledge/active/cancel-parse']);
});

test('WeKnora 只读、越权、混入维基、撤权、回执异常和分批部分失败不自动重试', async () => {
  const { run, preview, writes, state } = weknora();
  state.permission = 'viewer';
  await rejects(preview('deleteBase'), /writeDenied/u);
  state.permission = 'admin';
  await rejects(preview('batchDelete', { documents: [key('page', 'kb', 'p')] }), /invalidRequest/u);
  state.foreign = true;
  await rejects(preview('batchDelete', docs), /writeDenied/u);
  state.foreign = false;
  const approval = await preview('clearBase');
  state.denied = true;
  await rejects(approval.submit(), /writeDenied/u);
  deepEqual(writes, ['DELETE kb/knowledge']);
  state.denied = false;
  state.badReceipt = true;
  await rejects(run('batchDelete', docs), /writeUncertain/u);
  const group = weknora();
  group.state.partial = true;
  const batch = await group.preview('batchDelete', { documents: Array.from({ length: 401 }, (_, i) => key('doc', String(i))) });
  equal((await batch.submit()).status, 'partial');
  equal(group.writes.length, 2);
});

test('WeKnora 问答按数字序号批量更新、删除和导入，保留多行答案，校验与覆盖明确区分', async () => {
  const { run, preview, params, state, adapter, source, baseId } = weknora('faq');
  await run('faqList');
  const catalog = await libraryCatalog(adapter, source, { baseId, action: 'faqUpdate', selection: { entry: '1' } });
  equal(catalog.actions.find(a => a.id === 'faqUpdate')?.fields?.find(f => f.key === 'question')?.value, '问题0');
  await run('faqSearch', { query: '你好', limit: '5', threshold: '0', onlyRecommended: 'no' });
  const edit = { question: '问题甲', answers: JSON.stringify(['第一行\n第二行']), enabled: 'yes',
    recommended: 'no', strategy: 'all', tag: '9' };
  await run('faqCreate', edit);
  await run('faqUpdate', { ...edit, entry: '1' });
  deepEqual(params.at(-1)?.answers, ['第一行\n第二行']);
  equal(params.at(-1)?.tag_id, 9);
  await run('faqSimilar', { entry: '1', similar_questions: 'A\nB' });
  deepEqual(params.at(-1), { similar_questions: ['A', 'B'] });
  state.n = 21;
  await run('faqBatch', { entries: Array.from({ length: 21 }, (_, n) => String(n + 1)),
    enabled: 'keep', recommended: 'yes', tag: '0' });
  deepEqual(params.at(-1), { entry_ids: [21], is_recommended: true, tag_id: 0 });
  await run('faqDelete', { entries: ['1', '21'] });
  deepEqual(params.at(-1), { ids: [1, 21] });
  const exported = await run('faqExport', { format: 'json' });
  ok(exported.exportText);
  equal((await run('faqExport', { format: 'csv' })).exportText, '标准问题,答案');
  await run('faqImport', { entries: exported.exportText, mode: 'append', dryRun: 'yes' });
  equal(params.at(-1)?.dry_run, true);
  const overwrite = await preview('faqImport', { entries: exported.exportText, mode: 'replace', dryRun: 'no' });
  match(overwrite.result.summary, /替换全库/u);
  state.version++;
  await rejects(overwrite.submit(), /documentChanged/u);
  await run('faqProgress', { task: 'task' });
  await run('faqDisplay', { status: 'close' });
});

test('WeKnora 原生维基目录及问题、链接、自动修复使用无包装的响应与 204', async () => {
  const { run, preview, writes } = weknora('wiki');
  await run('wikiStats');
  await run('wikiIssues');
  await run('wikiIssueStatus', { issue: 'i', status: 'resolved' });
  const graph = await run('wikiGraph', { center: 'p', limit: '50', depth: '2' });
  match(graph.summary, /部分节点/u);
  match(graph.exportText || '', /页面/u);
  await run('wikiLint');
  await run('wikiAutoFix');
  await run('wikiRebuild');
  await run('wikiFolders');
  await rejects(preview('wikiFolderCreate', { parent: '@root', name: '项目' }), /documentExists/u);
  await run('wikiFolderCreate', { parent: '@root', name: '工作' });
  await run('wikiFolderUpdate', { parent: '@root', name: '工作', folder: 'f' });
  await run('wikiFolderDelete', { folder: 'f' });
  deepEqual(writes.slice(-3), ['POST wiki/folders', 'PUT wiki/folders/f', 'DELETE wiki/folders/f']);
});

function ima() {
  const checks: number[] = [];
  const imports: number[] = [];
  const uploads: string[] = [];
  const state = { posted: [] as Row[], searches: [] as number[], modified: 1, sameTitle: false, partial: false, writable: true, repeated: false, noteBody: '仅本人可读的正文' };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (init?.method === 'PUT') {
      equal(url.origin, 'https://ima-test.cos.ap-guangzhou.myqcloud.com');
      equal(headers.has('ima-openapi-apikey'), false);
      equal(headers.get('x-cos-forbid-overwrite'), 'true');
      return new Response('');
    }
    equal(url.origin, aliases.ima);
    equal(headers.get('ima-openapi-apikey'), 'demo-token');
    const data = row(JSON.parse(String(init?.body)));
    const result = (payload: Row) => Response.json({ code: 0, data: payload });
    switch (url.pathname.split('/').at(-1)) {
      case 'search_knowledge_base': return result({ info_list: bases, is_end: true });
      case 'get_addable_knowledge_base_list': return result({ addable_knowledge_base_list: state.writable ? bases : [], is_end: true });
      case 'list_note': return result({ note_book_list: ['甲', '乙'].map(note_id => ({ note_id, modify_time: state.modified, title: state.sameTitle ? '会议记录' : '笔记' + note_id })), is_end: true });
      case 'get_doc_content': return result({ content: data.target_content_format === 2 ? '{"blocks":[1]}' : state.noteBody });
      case 'search_note':
        state.searches.push(Number(data.start));
        deepEqual(data.query_info, { title: '轴承' });
        equal(data.sort_type, 3);
        return result({ search_note_infos: [{ note_book_info: { note_id: 'n' + data.start, title: '轴承' } }], is_end: data.start === 20 });
      case 'append_doc': case 'import_doc':
        state.posted.push(data);
        return result({ note_id: data.note_id || 'new' });
      case 'get_knowledge_base': return result({ infos: { kb: { ...bases[0], recommended_questions: ['问题'] } } });
      case 'get_knowledge_list': return result({ knowledge_list: [{ media_type: 99, media_id: 'f', title: '测试' }] });
      case 'check_repeated_names':
        ok(Array.isArray(data.params));
        checks.push(data.params.length);
        return result({ results: data.params.map(item => ({ name: row(item).name, is_repeated: state.repeated && !String(row(item).name).includes('_20261218') })) });
      case 'import_urls':
        ok(Array.isArray(data.urls));
        imports.push(data.urls.length);
        equal(data.folder_id, 'f');
        return result({ results: Object.fromEntries(data.urls.map((url, i) =>
          [url, { ret_code: state.partial && i === 0 ? 210006 : 0, media_id: 'id' }])) });
      case 'create_media': return result({ media_id: 'id', cos_credential: { token: 'token', secret_id: 'id', secret_key: 'secret',
        start_time: 1860000000, expired_time: 1860003600, bucket_name: 'ima-test', region: 'ap-guangzhou', cos_key: 'demo/file.txt' } });
      case 'add_knowledge':
        equal(data.folder_id, 'f');
        if ([2,6,12].includes(Number(data.media_type))) state.posted.push(data);
        if (data.media_type === 11) equal('笔记' + row(data.note_info).content_id, data.title);
        uploads.push(String(data.title));
        return result({ media_id: 'id' });
      default: throw new Error('未预期的请求 ' + url.pathname);
    }
  };
  return { ...driver('ima', fetcher), checks, imports, uploads, state };
}

test('ima 2001 个文件名按 2000 项检查，21 个链接按 10 项提交，批量上传复用重名检查、COS 与添加', async () => {
  const { run, preview, checks, imports, uploads, state } = ima();
  const folder = '测试';
  const urls = Array.from({ length: 21 }, (_, n) => 'https://example.com/' + n + '?secret=local').join('\n');
  await run('baseInfo');
  await run('checkNames', { names: Array.from({ length: 2001 }, (_, n) => n + '.md').join('\n') });
  deepEqual(checks, [2000, 1]);
  const batch = await preview('importUrls', { urls, folder });
  equal(imports.length, 0);
  equal((await batch.submit()).status, 'processing');
  deepEqual(imports, [10, 10, 1]);
  await run('batchUpload', { files, folder });
  deepEqual(uploads, ['甲.txt', '乙.txt']);
  state.repeated = true;
  await rejects(preview('batchUpload', { files, folder }), /documentExists/u);
  state.partial = true;
  const mixed = await preview('importUrls', { urls, folder });
  equal((await mixed.submit()).status, 'partial');
  await rejects(preview('importUrls', { urls: 'http://127.0.0.1/file', folder }), /invalidWebUrl/u);
  state.writable = false;
  await rejects(preview('importUrls', { urls, folder }), /writeDenied/u);
});

test('WeKnora 按当前文档读取真实分块和生成问题，批量开关、删除、重新生成、清空均绑定修订版本', async () => {
  const { run, preview, params, state, writes, adapter, baseId, source } = weknora();
  const part = { document: 'doc1', chunk: 'part' };
  const selected = { document: 'doc1', chunks: ['part'] };
  const form = await libraryCatalog(adapter, source, { baseId, action: 'questionSave', selection: { ...part, questionId: 'q' } });
  const question = form.actions.find(a => a.id === 'questionSave')?.fields?.find(f => f.key === 'question');
  equal(question?.value, '什么是数据结构');
  await run('batchSummary', docs);
  await run('chunkBatch', { ...selected, mode: 'enable' });
  deepEqual(params.at(-1), { expected_revision: 1, is_enabled: true });
  await run('chunkBatch', { ...selected, mode: 'disable' });
  deepEqual(params.at(-1), { expected_revision: 1, is_enabled: false });
  await run('questionSave', { ...part, questionId: '@new', question: '新问题' });
  deepEqual(params.at(-1), { question_id: '', question: '新问题' });
  await run('questionSave', { ...part, questionId: 'q', question: '修改问题' });
  deepEqual(params.at(-1), { question_id: 'q', question: '修改问题' });
  await run('questionDelete', { ...part, questionId: 'q' });
  await run('questionRegenerate', part);
  const clearing = await preview('chunkClear', { document: 'doc1' });
  state.version++;
  await rejects(clearing.submit(), /documentChanged/u);
  await rejects(run('questionDelete', { ...part, questionId: 'foreign' }), /documentChanged/u);
  await run('chunkBatch', { ...selected, mode: 'deleteChunk' });
  await run('chunkClear', { document: 'doc1' });
  deepEqual(writes.slice(-2), ['DELETE chunks/doc1/part', 'DELETE chunks/doc1']);
});

test('Worker 真实入口从合成保险箱读授权，预演、取消、确认和一次性提交相互隔离', async () => {
  const { fetcher, baseId, writes } = weknora();
  const generation = randomUUID();
  const source = 'ks_0123456789abcdef01234567';
  const secrets = { vault_key: 'b'.repeat(64) };
  const vault_input = JSON.stringify({ version: 2, source, kind: 'weknora', url: aliases.weknora,
    credential: 'demo-token', uploadKey: 'rest-secret', revision: generation });
  const sealed = await execute({ method: 'vault/seal', params: { source, generation }, cindy: { secrets: { ...secrets, vault_input } } });
  ok(sealed.ok);
  const request = async (op: string, args: Row) => {
    const data = await execute({ method: 'vault/' + op, params: { ...row(sealed.value), source, generation, ...args },
      cindy: { secrets } }, () => fetcher);
    ok(!JSON.stringify(data).includes('secret'));
    return data;
  };
  const send = async (op: string, args: Row) => {
    const reply = await request(op, args);
    ok(reply.ok, JSON.stringify(reply));
    return row(reply.value);
  };
  const catalog = await send('inspectDocument', { baseId, library: 'actions' });
  ok(Array.isArray(catalog.actions) && catalog.actions.some(item => row(item).id === 'batchTags'));
  const begin = async () => {
    const payload = Buffer.from(JSON.stringify({ ...docs, tags: ['t'] }));
    const { uploadId } = await send('mutateDocument', { baseId, phase: 'libraryBegin', action: 'batchTags', size: payload.length });
    await send('createChunk', { uploadId, offset: 0, chunk: payload.toString('base64') });
    const result = await send('mutateDocument', { uploadId, phase: 'libraryPreview' });
    equal(result.readOnly, false);
    return uploadId;
  };
  const cancelled = await begin();
  ok((await request('createCancel', { uploadId: cancelled })).ok);
  equal((await request('mutateDocument', { uploadId: cancelled, phase: 'review' })).ok, false);
  const uploadId = await begin();
  const { challenge, body } = await send('mutateDocument', { uploadId, phase: 'review' });
  match(String(body), /测试库/u);
  const approval = { uploadId, challenge, phase: 'commit' };
  equal((await request('mutateDocument', { ...approval, challenge: 'invalid' })).ok, false);
  equal(writes.length, 0);
  equal((await send('mutateDocument', approval)).status, 'completed');
  equal((await request('mutateDocument', approval)).ok, false);
  deepEqual(writes, ['PUT knowledge/tags']);
});

test('WeKnora 201 份原件分成 200 和 1 两卷，保持原生 ZIP 字节，后续请求失败不导出半包', async () => {
  const ids = Array.from({ length: 201 }, (_, i) => 'doc' + (i + 1));
  const values = { documents: ids.map(id => key('doc', id)) };
  const { run, downloads } = weknora();
  const result = await run('batchDownload', values);
  ok(result.exportBase64);
  deepEqual(downloads.map(d => d.ids), [ids.slice(0, 200), ids.slice(200)]);
  const zip = await JSZip.loadAsync(result.exportBase64, { base64: true, checkCRC32: true });
  deepEqual(Object.keys(zip.files), ['1-原件分卷.zip', '2-原件分卷.zip']);
  for (const [i, original] of downloads.entries()) {
    const bytes = await zip.files[(i + 1) + '-原件分卷.zip'].async('nodebuffer');
    deepEqual(bytes, original.bytes);
    const part = await JSZip.loadAsync(bytes, { checkCRC32: true });
    deepEqual(Object.keys(part.files), original.ids.map(id => id + '.txt'));
  }
  const single = await run('batchDownload', docs);
  equal(single.exportBase64, downloads[2].bytes.toString('base64'));
  const denied = weknora();
  denied.state.partial = true;
  await rejects(denied.run('batchDownload', values), /writeDenied/u);
  equal(denied.downloads.length, 2);
});

test('WeKnora 原生分块预览、解析失败阶段、图片筛选及设置校验不提交写入或返回签名地址', async () => {
  const { run, writes } = weknora();
  const history = await run('parseHistory', { document: 'doc1', attempt: '2' });
  match(history.details!.join(' '), /读文件.*超时/u);
  await rejects(run('parseHistory', { document: 'doc1', attempt: '-1' }), /invalidRequest/u);
  const preview = await run('parsePreview', { sample: '示例', config: '{"chunk_size":300}' });
  match(preview.details!.join(' '), /示例/u);
  await rejects(run('parsePreview', { sample: '文'.repeat(65537), config: '{}' }), /uploadTooLarge/u);
  const images = await run('imageList', { filter: '{"is_enabled":true}' });
  match(images.details!.join(' '), /设备图.*铭牌/u);
  await run('imageSettings');
  const result = await run('imageValidate', { pipeline: 'p', params: '{}' });
  match(result.details!.join(' '), /ocr/u);
  equal(writes.length, 0);
});

test('WeKnora 编辑图片说明只改所选分块的一张图，图片版本变化、来源不符时拒绝提交', async () => {
  const { writes, params, state, run, preview } = weknora();
  const values = { image: 'part#0', caption: '新说明', ocr: '新文字' };
  const stale = await preview('imageEdit', values);
  state.version++;
  await rejects(stale.submit(), /documentChanged/u);
  state.foreign = true;
  await rejects(preview('imageEdit', values), /writeDenied/u);
  state.foreign = false;
  equal(writes.length, 0);
  await run('imageEdit', values);
  deepEqual(writes, ['PUT knowledge/image/doc1/part']);
  const images = JSON.parse(String(params[0].image_info));
  equal(images[0].url, 'https://test.invalid/never-return-secret');
  equal(images[0].caption, '新说明');
  equal(images[0].ocr_text, '新文字');
  deepEqual(images[1], { caption: '保留原值' });
});

test('ima 按作者、笔记版本和所选目录批量加入，预览不回传正文，内容改变后要求重新确认', async () => {
  const { state, preview, run, uploads } = ima();
  const input = { folder: '测试', notes: [key('note', '甲'), key('note', '乙')] };
  const stale = await preview('addNotes', input);
  ok(!JSON.stringify(stale.result).includes(state.noteBody));
  state.noteBody = '修改后的正文';
  await rejects(stale.submit(), /documentChanged/u);
  equal(uploads.length, 0);
  const imageChange = await preview('addNotes', input);
  state.modified++;
  await rejects(imageChange.submit(), /documentChanged/u);
  equal(uploads.length, 0);
  await run('addNotes', input);
  deepEqual(uploads, ['笔记甲', '笔记乙']);
});

test('ima 高级查找翻页到结束，笔记结构化导出与按名称导入，图文按原版预检批次依序写入', async () => {
  const { run, preview, state } = ima();
  const search = await run('noteSearch', { query: '轴承', mode: 'title', sort: '3' });
  deepEqual(state.searches, [0, 20]);
  equal(search.details?.length, 2);
  equal(JSON.parse((await run('noteJson', { note: '甲' })).exportText!).blocks[0], 1);
  await run('noteImport', { folderName: '设备', markdown: '  保留空格' });
  equal(state.posted[0].folder_name, '设备');
  equal(state.posted[0].content, '  保留空格');
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV8AAAAASUVORK5CYII=';
  const request = { note: '甲', markdown: '前文![图](照片.png)后文', files: JSON.stringify([{name: '照片.png', base64: bytes}]) };
  const change = await preview('noteAppend', request);
  state.noteBody = '目标已变';
  await rejects(change.submit(), /documentChanged/u);
  await rejects(preview('noteAppend', { ...request, files: JSON.stringify([{ name: '照片.png', base64: 'AQI=' }]) }), /formatUnsupported/u);
  equal(state.posted.length, 1);
  await run('noteAppend', request);
  deepEqual(state.posted.slice(1).map(p => p.content), ['前文', '![图](data:image/png;base64,' + bytes + ')', '后文']);
  await rejects(preview('noteAppend', { note: '甲', markdown: '![图](file:///etc/passwd)' }), /invalidWebUrl/u);
  await rejects(preview('noteAppend', { note: '乙', markdown: '![图](http://127.0.0.1/photo)' }), /invalidWebUrl/u);
});

test('ima 按原生媒体类型添加网页、公众号和会话，上传重名仅在选择保留副本后生成新名称', async () => {
  const { state, run, uploads } = ima();
  for (const ref of ['https://example.com/a', 'https://mp.weixin.qq.com/s/Abc', 'chat_12']) {
    await run('addReference', { folder: '测试', title: '资料', ref, kind: ref === 'chat_12' ? 'session' : 'web' });
  }
  deepEqual(state.posted.map(p => p.media_type), [2,6,12]);
  state.repeated = true;
  await run('batchUpload', { folder: '测试', files, duplicate: 'copy', stamp: '20261218173512' });
  deepEqual(uploads.slice(-2), ['甲_20261218173512.txt','乙_20261218173512.txt']);
});

test('ima 同名笔记显示目标编号，修改时间变化后拒绝沿用原预演追加', async () => {
  const { preview, state } = ima();
  state.sameTitle = true;
  const change = await preview('noteAppend', { note: '乙', markdown: '追加图文' });
  match(change.result.summary, /会议记录 · 乙/u);
  state.modified++;
  await rejects(change.submit(), /documentChanged/u);
  equal(state.posted.length, 0);
});
