import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configuredConnection, IMA_ORIGIN, newKnowledgeSource } from '../connection-state.js';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { providerFetch } from '../node/transport.js';
import { execute } from '../node/operations.js';
import type { KnowledgeSourceType } from '../node/types.js';

const vault_key = randomBytes(32).toString('hex');
const source = newKnowledgeSource();
const generation = randomUUID();
const cindy = { secrets: { vault_key } };

async function seal(kind: KnowledgeSourceType, url: string, fields = {}, directory?: string) {
  const value = { source, name: '车间资料', revision: generation, version: 2, kind, url,
    credential: kind === 'llmwiki' ? undefined : 'demo-key',
    username: kind === 'ima' ? 'demo-id' : undefined, ...fields };
  return execute({ method: 'vault/seal', params: { source, generation, directory },
    cindy: { secrets: { vault_key, vault_input: JSON.stringify(value) } } });
}

async function save(kind: KnowledgeSourceType, url: string, fields = {}) {
  const reply = await seal(kind, url, fields, kind === 'llmwiki' ? url : undefined);
  ok(reply.ok);
  for (const secret of [url, 'demo-id', 'demo-key']) ok(!JSON.stringify(reply).includes(secret));
  const { sealed } = reply.value as { sealed: string };
  return { source, generation, sealed };
}

test('五个来源可以开始和取消写入，停用后仍能显示类型，旧槽位和直接方法不能授权新平台', async () => {
  const sources = { weknora: 'https://example.com/mcp/d1', ima: IMA_ORIGIN,
    dify: 'https://example.com/v1', ragflow: 'https://example.com/api/v1', llmwiki: tmpdir() };
  for (const [kind, url] of Object.entries(sources)) {
    const params = await save(kind as KnowledgeSourceType, url);
    const config = configuredConnection({ connections: { [source]: { ...params, kind, state: 'disabled' } } }, source);
    equal(config?.kind, kind);
    equal(config?.state, 'disabled');
    ok(!Object.hasOwn(config, 'sealed'));
    const create = { ...params, targetId: '7', title: '示例', filename: 'sample.md', size: 1 };
    const started = await execute({ method: 'vault/createBegin', params: create, cindy });
    ok(started.ok);
    const { uploadId } = started.value as { uploadId: string };
    const command = { params: { ...params, uploadId }, cindy };
    deepEqual(await execute({ method: 'vault/createCancel', ...command }), { ok: true, value: null });
    deepEqual(await execute({ method: 'vault/createFinish', ...command }), { ok: false, error: 'invalidRequest' });
    deepEqual(await execute({ method: kind + '/probe', params, cindy }), { ok: false, error: 'invalidRequest' });
    deepEqual(await execute({ method: 'vault/probe', params: { ...params, generation: randomUUID() }, cindy }),
      { ok: false, error: 'credentialUnavailable' });
  }
});

test('腾讯 ima 仅允许官方地址，其他服务不能继承 bisheng 的公网 HTTP 授权', async () => {
  for (const url of ['https://ima.qq.com.other.example', IMA_ORIGIN + '/api', 'https://127.0.0.1']) {
    equal((await seal('ima', url)).ok, false);
  }
  equal((await seal('ima', IMA_ORIGIN, { privateOrigin: IMA_ORIGIN })).ok, false);
  equal((await seal('ima', IMA_ORIGIN, { username: '' })).ok, false);
  const publicOrigin = 'http://example.com:3001';
  for (const kind of ['weknora','ragflow','dify'] as const) {
    equal((await seal(kind, publicOrigin, { publicOrigin })).ok, false);
    const approved = 'https://kb.example.com:8443';
    await save(kind, approved, { publicOrigin: approved });
    equal((await seal(kind, approved, { publicOrigin: 'https://kb.example.com:8444' })).ok, false);
  }
});

test('受限官网请求通过密封连接交接，普通参数不能替换 ima 地址或密钥', async () => {
  const params = await save('ima', IMA_ORIGIN);
  const requests: string[] = [];
  const response = await execute({ method: 'vault/bases', cindy, params: {
    ...params, paged: true, url: 'https://other.example', username: 'ignored', credential: 'ignored',
  } }, origin => async (input, init) => {
    equal(origin, IMA_ORIGIN);
    const headers = new Headers(init?.headers);
    equal(headers.get('ima-openapi-clientid'), 'demo-id');
    equal(headers.get('ima-openapi-apikey'), 'demo-key');
    requests.push(String(input));
    return Response.json({ code: 0, data: { info_list: [{ id: 'k1', name: '操作规程' }], is_end: true } });
  });
  ok(response.ok);
  deepEqual(requests, [IMA_ORIGIN + '/openapi/wiki/v1/search_knowledge_base']);
  ok(JSON.stringify(response).includes('操作规程'));
  ok(!JSON.stringify(response).includes('demo-'));
});

test('本地授权的 Wiki 从索引检索到引用回读，不接受另一个目录或外部请求', async t => {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'knowledge-project-')));
  t.after(() => rm(project, { recursive: true, force: true }));
  const wiki = join(project, '.wiki', 'wiki');
  await mkdir(join(wiki,'entities'), { recursive: true });
  await writeFile(join(wiki, 'index.md'), '# Wiki Index\n\n## Entities\n\n- [水泵](entities/pump.md) — 水泵检修\n');
  await writeFile(join(wiki, 'entities', 'pump.md'), '---\ntype: entity\ntitle: 水泵\n---\n\n检修前先断电。');
  equal((await seal('llmwiki', project)).ok, false);
  equal((await seal('llmwiki', project, {}, join(project, 'other'))).ok, false);
  equal((await seal('llmwiki', '../other', {}, '../other')).ok, false);
  const params = await save('llmwiki', project);
  const request = (method: string, data = {}) => execute({ method: 'vault/' + method, cindy,
    params: { ...params, ...data, directory: '/tmp/unapproved', url: 'https://ignored.example' } },
    () => { throw new Error('本地目录不得联网'); });
  const hits = await request('search', { query: '水泵' });
  ok(hits.ok);
  const [{ nodeId }] = hits.value as { nodeId: string }[];
  equal(nodeId, 'entities/pump.md');
  const read = await request('read', { nodeId });
  ok(read.ok);
  const doc = read.value as { citation: string; content: string };
  equal(doc.citation, '[车间资料 · 水泵]');
  equal(doc.content, '检修前先断电。');
  equal((await request('read', { nodeId: '../raw/file.md' })).ok, false);
});

test('超过 2 MiB 的附件只在受控无凭据 GET 中可读，普通接口不扩大响应范围', async t => {
  const fixture = Buffer.alloc(2 * 1024 * 1024 + 1, 97);
  const server = createServer((_req, response) => response.end(fixture));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const address = server.address();
  ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const download = providerFetch(url, { local: true, readAttachment: true });
  const response = await download(url, { method: 'GET', redirect: 'error' });
  equal((await response.arrayBuffer()).byteLength, fixture.byteLength);
  await rejects(providerFetch(url, { local: true })(url, { method: 'GET' }), /responseTooLarge/);
  await rejects(download(url, { method: 'POST' }), /responseTooLarge/);
  await rejects(download(url, { method: 'GET', headers: { 'X-Example': 'fixture' } }), /responseTooLarge/);
});

test('导入网页拒绝本地和带凭据的网址，不能将可选上传密钥绑定到其他平台', async () => {
  const { webImportUrl } = await import('../node/transport.js');
  for (const url of ['file:///tmp/abc', 'http://localhost/a', 'https://user:pass@example.com/foo',
    'http://127.0.0.1', 'http://169.254.169.254', 'https://192.168.1.22/', 'https://example.com:9999']) {
    await rejects(async () => webImportUrl(url), /invalidWebUrl/u);
  }
  equal(webImportUrl('https://example.com/docs?q=a'), 'https://example.com/docs?q=a');
  const uploadKey = 'example-only';
  equal((await seal('ima', IMA_ORIGIN, { uploadKey })).ok, false);
  equal((await seal('dify', 'https://example.com', { uploadKey })).ok, false);
  const params = await save('weknora', 'https://example.com/mcp/endpoint', { uploadKey });
  ok(!JSON.stringify(params).includes(uploadKey));
  const create = { ...params, expectedKind: 'llmwiki', targetId: 'wiki', title: '测试', filename: 'test.md', size: 1 };
  deepEqual(await execute({ method: 'vault/createBegin', params: create, cindy }), { ok: false, error: 'invalidRequest' });
});

test('停用再启用后，旧确认的文件不能继续写入，也不会阻塞下一次上传', async () => {
  const params = await save('dify', 'https://example.com/v1');
  const create = { ...params, epoch: randomUUID(), targetId: '7', title: '资料', filename: 'sample.md', size: 1 };
  const begin = async () => {
    const result = await execute({ method: 'vault/createBegin', params: create, cindy });
    ok(result.ok);
    return (result.value as { uploadId: string }).uploadId;
  };
  const request = { ...params, epoch: create.epoch, uploadId: await begin() };
  ok((await execute({ method: 'vault/createChunk', params: { ...request, offset: 0, chunk: 'YQ==' }, cindy })).ok);
  for (const epoch of [randomUUID(), request.epoch]) {
    const reply = await execute({ method: 'vault/createFinish', params: { ...request, epoch }, cindy },
      () => { throw new Error('失效的上传不应联网'); });
    deepEqual(reply, { ok: false, error: 'invalidRequest' });
  }
  const uploadId = await begin();
  ok((await execute({ method: 'vault/createCancel', params: { ...request, uploadId }, cindy })).ok);
});

test('一次性凭据只用于密封，文档操作不扩大凭据范围，也不注册任务写入工具', async () => {
  const manifest = JSON.parse(await readFile(new URL('../ghost.json', import.meta.url), 'utf8')) as {
    node: { secretBindings: { key: string; methods: string[] }[] }; tools: { name: string }[]
  };
  const bindings = manifest.node.secretBindings;
  deepEqual(bindings.find(entry => entry.key === 'vault_input')?.methods, ['vault/seal']);
  for (const method of ['vault/inspectDocument', 'vault/mutateDocument']) {
    deepEqual(bindings.filter(entry => entry.methods.includes(method)).map(entry => entry.key), ['vault_key']);
  }
  deepEqual(manifest.tools.map(tool => tool.name), ['list_knowledge_sources', 'search_knowledge', 'read_knowledge',
    'search_knowledge_resources', 'resolve_knowledge_resource']);
});
