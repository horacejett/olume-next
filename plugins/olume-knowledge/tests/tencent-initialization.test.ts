import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createTencentAdapter } from '../node/tencent.js';
import { manageLibrary, stageLibrary } from '../node/library-management.js';
import type { KnowledgeSource, LibraryInput } from '../node/types.js';
import type { Row } from '../node/provider-read.js';
import { recordManagement } from './library-coverage.js';

const run = { llmSource: 'reuse', llmName: 'qwen:7b', embeddingSource: 'local', embeddingName: 'embed',
  chunkSize: '1000', chunkOverlap: '0', separators: '["。","\\n"]', vision: 'reset' };
function fixture() {
  const secret = randomUUID();
  const baseId = Buffer.from(JSON.stringify(['knowledge', 'kb'])).toString('base64url');
  const source: KnowledgeSource = { id: 'demo', name: '验收', type: 'weknora', baseUrl: 'https://example.org/mcp/scope',
    authMode: 'bearer', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '', uploadKey: secret };
  const state = { info: { id: 'kb', name: '知识', type: 'document', my_permission: 'admin', updated_at: 1,
      summary_model_id: 'llm', embedding_model_id: 'em', storage_backend_id: 'storage', asr_config: { enabled: true } },
    config: { hasFiles: true, llm: { source: 'remote', modelName: '问答', apiKey: secret, baseUrl: 'https://private.example' },
      embedding: { source: 'local', modelName: '旧向量', dimension: 1024 },
      documentSplitting: { chunkSize: 500, chunkOverlap: 80, tableMetadataInstructions: secret },
      multimodal: { enabled: true, cos: { bucketName: secret, secretKey: secret, secretId: secret } },
      questionGeneration: { enabled: true, customInstructions: secret } },
    denied: false, foreign: false, writes: [] as { path: string; method: string; data: Row }[] };
  const fetcher: typeof fetch = async (target, init) => {
    const url = new URL(String(target));
    equal(url.origin, 'https://example.org');
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    if (url.pathname === '/mcp/scope') {
      equal(headers.get('authorization'), 'Bearer mcp-token');
      ok(!headers.has('X-API-Key'));
      if (method !== 'POST') return new Response(null, { status: 405 });
      const req = JSON.parse(String(init?.body));
      const send = (result: unknown) => Response.json({ jsonrpc: '2.0', id: req.id, result });
      if (req.method === 'initialize') return send({ protocolVersion: req.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'weknora', version: '0.9.1' } });
      if (req.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (req.method === 'tools/list') return send({ tools: ['list_knowledge_bases', 'list_documents', 'read_document']
        .map(name => ({ name, inputSchema: { type: 'object' } })) });
      equal(req.params.name, 'list_knowledge_bases');
      return send({ structuredContent: { knowledge_bases: [{ id: 'kb', name: '知识' }] }, content: [] });
    }
    equal(init?.redirect, 'error');
    equal(headers.get('X-API-Key'), secret);
    ok(!headers.has('authorization'));
    const path = url.pathname;
    const success = (data?: Row) => Response.json({ success: true, data });
    if (path === '/api/v1/knowledge-bases/kb') return success(state.info);
    if (method === 'GET') {
      equal(path, '/api/v1/initialization/config/kb');
      return success(state.config);
    }
    state.writes.push({ method, path, data: JSON.parse(String(init?.body)) });
    if (state.denied) return new Response(null, { status: 403 });
    if (method === 'PUT') return success();
    return success({ knowledge_base: { id: state.foreign ? 'other' : 'kb', secret }, models: [{ secret }, { secret }] });
  };
  const adapter = createTencentAdapter('weknora', fetcher, 'mcp-token', undefined, () => fetcher);
  const clean = (result: unknown) => {
    const value = JSON.stringify(result);
    ok(!value.includes(secret) && !value.includes('private.example'));
  };
  async function preview(action: string, values: LibraryInput['values'] = {}) {
    const stage = stageLibrary({ action, baseId });
    const data = Buffer.from(JSON.stringify(values));
    const before = state.writes.length;
    const result = await manageLibrary(adapter, source, stage, data, 'preview', false);
    ok('readOnly' in result);
    equal(state.writes.length, before);
    clean(result);
    clean(stage);
    if (result.readOnly) recordManagement('weknora', action);
    const submit = async () => {
      const result = await manageLibrary(adapter, source, stage, data, 'commit', false);
      ok('status' in result && result.status === 'completed');
      clean(result);
      recordManagement('weknora', action);
    };
    return { result, submit };
  }
  return { state, preview };
}

test('查看当前配置，只投影模型与分块等公开字段，拒绝修改只读预演', async () => {
  const { state, preview } = fixture();
  state.info.my_permission = 'viewer';
  const info = await preview('initializationInfo');
  match(String(info.result.details), /旧向量/);
  await rejects(info.submit(), /invalidRequest/);
  await rejects(preview('initializationRun', run), /writeDenied/);
  equal(state.writes.length, 0);
});

test('按 TestUpdateKBConfigPartial 保留缺省字段，精确提交嵌套修改与显式零值', async () => {
  const { state, preview } = fixture();
  for (const [values, data] of [
    [{ llmModelId: 'new' }, { llmModelId: 'new' }],
    [{ chunkSize: '1024' }, { llmModelId: 'llm', documentSplitting: { chunkSize: 1024 } }],
  ] as const) {
    await (await preview('initializationUpdate', values)).submit();
    deepEqual(state.writes.at(-1), { path: '/api/v1/initialization/config/kb', method: 'PUT', data });
  }
  const patch = { documentSplitting: { chunkOverlap: 0, parserEngineRules: [], enableParentChild: false, strategy: '' },
    asr_config: { enabled: false }, questionGeneration: { enabled: false, questionCount: 0, customInstructions: '' } };
  await (await preview('initializationUpdate', { settings: JSON.stringify(patch) })).submit();
  deepEqual(state.writes.at(-1)?.data, { llmModelId: 'llm', ...patch });
});

test('已有资料时拒绝替换向量绑定，拒绝跨层密钥、地址和无修改请求', async () => {
  const { state, preview } = fixture();
  for (const body of [{}, { vlm_config: { api_key: 'x' } }, { vlm_config: { base_url: 'https://example.org' } },
    { documentSplitting: { parserEngineRules: [{ apiKey: 'x' }] } }, { multimodal: { cos: { secretId: 's' } } },
    { questionGeneration: { enabled: 'false' } }]) {
    await rejects(preview('initializationUpdate', { settings: JSON.stringify(body) }), /invalidRequest/);
  }
  await rejects(preview('initializationUpdate', { embeddingModelId: 'other' }), /writeDenied/);
  await rejects(preview('initializationUpdate', { storageBackendId: 'other' }), /writeDenied/);
  await rejects(preview('initializationRun', { ...run, vision: '' }), /invalidRequest/);
  await rejects(preview('initializationRun', { ...run, llmSource: 'local' }), /writeDenied/);
  equal(state.writes.length, 0);
});

test('重新初始化必须明示共享模型和存储影响，完整回执才报完成', async () => {
  const { state, preview } = fixture();
  const change = await preview('initializationRun', run);
  match(String(change.result.summary), /共享模型.*清空多模态存储/);
  await change.submit();
  deepEqual(state.writes[0], { method: 'POST', path: '/api/v1/initialization/initialize/kb', data: {
    llm: { source: 'remote', modelName: 'qwen:7b' }, embedding: { source: 'local', modelName: 'embed' },
    documentSplitting: { chunkSize: 1000, chunkOverlap: 0, separators: ['。', '\n'] }, multimodal: { enabled: false },
  } });
  state.foreign = true;
  await rejects((await preview('initializationRun', { ...run, vision: 'ollama', visionName: '视觉' })).submit(), /writeUncertain/);
  equal(state.writes.length, 2);
});

test('预演后版本变化、撤权、服务端拒绝均不得重复提交', async () => {
  const { state, preview } = fixture();
  const changed = await preview('initializationRun', run);
  state.config.documentSplitting.chunkOverlap++;
  await rejects(changed.submit(), /documentChanged/);
  const revoked = await preview('initializationUpdate', { chunkSize: '900' });
  state.info.my_permission = 'viewer';
  await rejects(revoked.submit(), /writeDenied/);
  equal(state.writes.length, 0);
  state.info.my_permission = 'admin';
  state.denied = true;
  await rejects((await preview('initializationRun', run)).submit(), /writeDenied/);
  equal(state.writes.length, 1);
});
