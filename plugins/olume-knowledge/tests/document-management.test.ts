import { deepEqual, doesNotMatch, equal, match, ok, throws } from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { newKnowledgeSource } from '../connection-state.js';
import { execute, MAX_UPLOAD_CHUNK } from '../node/operations.js';
import { libraryPage } from '../node/library-management.js';
import type { DocumentState, LibraryState } from '../node/types.js';

type Params = Record<string, unknown>;
type Reply = Awaited<ReturnType<typeof execute>>;
interface Review { body: string; challenge: string; confirmText: string }
interface InspectedPage extends DocumentState { content: string; nextCursor?: string; continuesPage?: boolean }

function value<T>(reply: Reply): T {
  ok(reply.ok, reply.ok ? undefined : reply.error);
  return reply.value as T;
}

const invalid = { ok: false, error: 'invalidRequest' };
const changed = { ok: false, error: 'documentChanged' };

// 通过真实 Worker 入口与临时 Wiki 测共享协议。每次创建独立密钥，禁止联网和访问开发机资料。
async function fixture(t: TestContext, content = '确认前保留原文') {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'olume-document-management-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const wiki = join(directory, '.wiki', 'wiki');
  await mkdir(wiki, { recursive: true });
  const nodeId = '检修.md';
  const header = '---\ntitle: 真实检修单\n---\n';
  const write = (body: string) => writeFile(join(wiki, nodeId), header + body + '\n');
  const read = () => readFile(join(wiki, nodeId), 'utf8');
  await write(content);
  const original = await read();
  const vault_key = randomBytes(32).toString('hex');
  const source = newKnowledgeSource();
  const epoch = randomUUID();
  async function seal(id = source) {
    const generation = randomUUID();
    const vault_input = JSON.stringify({ version: 2, source: id, revision: generation, name: '资料库', kind: 'llmwiki', url: directory });
    const sealed = value<{ sealed: string }>(await execute({
      method: 'vault/seal', params: { source: id, generation, directory }, cindy: { secrets: { vault_key, vault_input } },
    }));
    return { source: id, generation, ...sealed };
  }
  const auth = await seal();
  const request = (operation: string, params: Params) => execute({
    method: 'vault/' + operation, params: { ...auth, epoch, ...params }, cindy: { secrets: { vault_key } },
  }, () => { throw new Error('不得联网'); });
  const inspect = async (params: Params = {}) => value<InspectedPage>(await request('inspectDocument', { nodeId, ...params }));
  const mutate = (phase: string, params: Params) => request('mutateDocument', { phase, ...params });
  const begin = async (action: string, size = 0, params: Params = {}) => {
    const { version } = await inspect();
    const { uploadId } = value<{ uploadId: string }>(await mutate('begin', { action, nodeId, expectedVersion: version, size, ...params }));
    t.after(async () => { await request('createCancel', { uploadId }); });
    return uploadId;
  };
  const review = async (uploadId: string) => value<Review>(await mutate('review', { uploadId }));
  const push = (uploadId: string, offset: number, bytes: Buffer) =>
    request('createChunk', { uploadId, offset, chunk: bytes.toString('base64') });
  const stage = async (action: string, values: Params) => {
    const bytes = Buffer.from(JSON.stringify(values));
    const { uploadId } = value<{ uploadId: string }>(await mutate('libraryBegin', { action, baseId: 'wiki', size: bytes.length }));
    t.after(async () => { await request('createCancel', { uploadId }); });
    value(await push(uploadId, 0, bytes));
    return uploadId;
  };
  return { directory, nodeId, read, write, original, request, seal, inspect, mutate, begin, review, push, stage };
}

test('正文跨帧读取时保留完整 Unicode 字符，版本变化后拒绝拼接新旧内容', async t => {
  const boundary = 128 * 1024;
  const body = '甲'.repeat(boundary - 1) + '🧰' + '乙'.repeat(boundary - 3) + '𠮷' + '结尾';
  const { nodeId, inspect, request, write } = await fixture(t, body);
  const first = await inspect();
  equal(first.content.length, boundary - 1);
  ok(first.nextCursor);
  const expectedVersion = first.version;
  const second = await inspect({ cursor: first.nextCursor, expectedVersion });
  ok(second.continuesPage && second.nextCursor);
  const third = await inspect({ cursor: second.nextCursor, expectedVersion });
  for (const item of [first, second, third]) equal(Buffer.from(item.content).toString(), item.content);
  equal(third.nextCursor, undefined);
  equal(first.content + second.content + third.content, body);
  deepEqual(await request('inspectDocument', { nodeId, cursor: first.nextCursor }), changed);
  await write('另一个编辑器保存的新版本');
  deepEqual(await request('inspectDocument', { nodeId, cursor: first.nextCursor, expectedVersion }), changed);
});

test('来源、连接代次和会话不匹配时不能提交，失效的确认不可恢复', async t => {
  const { begin, review, seal, mutate, read, original } = await fixture(t);
  const uploadId = await begin('delete');
  const { challenge } = await review(uploadId);
  const commit = { uploadId, challenge };
  deepEqual(await mutate('commit', { ...commit, ...await seal(newKnowledgeSource()) }), invalid);
  deepEqual(await mutate('commit', { ...commit, ...await seal() }), invalid);
  deepEqual(await mutate('commit', commit), invalid);
  const next = await begin('delete');
  const token = (await review(next)).challenge;
  deepEqual(await mutate('commit', { uploadId: next, challenge: token, epoch: randomUUID() }), invalid);
  deepEqual(await mutate('commit', { uploadId: next, challenge: token }), invalid);
  equal(await read(), original);
});

test('不完整的上传、越序分片和 createFinish 均无法代替确认，取消后不会写入', async t => {
  const { begin, review, mutate, request, read, original, push } = await fixture(t);
  const bytes = Buffer.from('中文覆盖');
  const uploadId = await begin('edit', bytes.length);
  deepEqual(await push(uploadId, 1, bytes), invalid);
  ok((await push(uploadId, 0, bytes.subarray(0, 2))).ok);
  deepEqual(await mutate('review', { uploadId }), invalid);
  deepEqual(await mutate('commit', { uploadId, challenge: '无效挑战' }), invalid);
  ok((await push(uploadId, 2, bytes.subarray(2))).ok);
  deepEqual(await request('createFinish', { uploadId }), invalid);
  deepEqual(await mutate('commit', { uploadId }), invalid);
  const { challenge } = await review(uploadId);
  deepEqual(await request('createFinish', { uploadId }), invalid);
  deepEqual(await mutate('review', { uploadId }), invalid);
  deepEqual(await mutate('commit', { uploadId, challenge: randomUUID() }), invalid);
  equal(await read(), original);
  ok((await request('createCancel', { uploadId })).ok);
  deepEqual(await mutate('commit', { uploadId, challenge }), invalid);
  equal(await read(), original);
});

test('确认文案取上游真实标题，确认后外部改写使原挑战失效，重放不删除资料', async t => {
  const { begin, review, mutate, read, write } = await fixture(t);
  const uploadId = await begin('delete', 0, { title: '伪造资料', sourceName: '伪造库' });
  const { challenge, body, confirmText } = await review(uploadId);
  match(body, /资料库/u);
  match(body, /真实检修单/u);
  match(body, /检修\.md/u);
  match(confirmText, /删除/u);
  doesNotMatch(body, /伪造/u);
  await write('确认后已有外部编辑');
  deepEqual(await mutate('commit', { uploadId, challenge }), changed);
  deepEqual(await mutate('commit', { uploadId, challenge }), invalid);
  match(await read(), /确认后已有外部编辑/u);
});

test('分块覆盖只执行确认过的内容与动作，提交成功后挑战码不可再次使用', async t => {
  const { begin, review, mutate, push, read, original, inspect } = await fixture(t);
  const body = '甲'.repeat(MAX_UPLOAD_CHUNK / 2) + '𠮷🧰末尾';
  const bytes = Buffer.from(body);
  const uploadId = await begin('edit', bytes.length);
  for (let offset = 0; offset < bytes.length; offset += MAX_UPLOAD_CHUNK) {
    ok((await push(uploadId, offset, bytes.subarray(offset, offset + MAX_UPLOAD_CHUNK))).ok);
  }
  const { challenge } = await review(uploadId);
  deepEqual(await push(uploadId, 0, Buffer.from('替换')), invalid);
  equal(await read(), original);
  const result = value<{ status: string }>(await mutate('commit', {
    uploadId, challenge, action: 'delete', nodeId: '其他页面.md', content: '替换',
  }));
  equal(result.status, 'completed');
  deepEqual(await mutate('commit', { uploadId, challenge }), invalid);
  equal((await inspect()).content, body);
});

test('整库预演可取消，不占用上传。改变目标后拒绝执行，回执无法重放', async t => {
  const { nodeId, request, read, write, original, mutate, stage, review } = await fixture(t);
  const actions = value<LibraryState>(await request('inspectDocument', { library: 'actions', baseId: 'wiki' }));
  ok(actions.actions.some(item => item.id === 'wikiDelete'));
  const prepare = () => stage('wikiDelete', { documents: [nodeId] });
  const first = await prepare();
  deepEqual(await mutate('review', { uploadId: first }), invalid);
  const cancelled = await prepare();
  value(await mutate('libraryPreview', { uploadId: cancelled }));
  deepEqual(await request('createFinish', { uploadId: cancelled }), invalid);
  const parallel = value<{ uploadId: string }>(await request('createBegin',
    { targetId: 'wiki', title: '新稿', filename: '新稿.md', size: 3 }));
  value(await request('createCancel', parallel));
  value(await request('createCancel', { uploadId: cancelled }));
  deepEqual(await mutate('review', { uploadId: cancelled }), invalid);
  equal(await read(), original);
  const uploadId = await prepare();
  value(await mutate('libraryPreview', { uploadId }));
  const { body, challenge } = await review(uploadId);
  match(body, /批量删除页面/u);
  equal(await read(), original);
  await write('外部修改');
  deepEqual(await mutate('commit', { uploadId, challenge }), changed);
  deepEqual(await mutate('commit', { uploadId, challenge }), invalid);
  match(await read(), /外部修改/u);
});

test('来源预演先请求授权，读取后不能用只读预览发起修改', async t => {
  const { directory, request, stage, mutate } = await fixture(t);
  const uploadId = await stage('wikiSources', { path: '测试.txt' });
  deepEqual(value(await mutate('libraryPreview', { uploadId })), { needsSourceFiles: true, name: '资料库' });
  const raw = join(directory, '.wiki', 'raw');
  await mkdir(raw);
  await writeFile(join(raw, '测试.txt'), '原始资料');
  const other = value<{ uploadId: string }>(await request('createBegin',
    { targetId: 'wiki', title: '同时上传', filename: '同时上传.md', size: 3 }));
  const reply = value<{ exportText: string; readOnly: boolean }>(await mutate('libraryPreview', { uploadId, allowSourceFiles: true }));
  equal(reply.readOnly, true);
  equal(reply.exportText, '原始资料');
  value(await request('createCancel', other));
  deepEqual(await mutate('review', { uploadId }), invalid);
});

test('跨帧报告完整还原中文，不可跨来源、代次或重复读取', () => {
  const original = { details: ['整库🧰'.repeat(120_000)] };
  interface Page { fragment: string; next?: string }
  let page = libraryPage('来源一', original) as Page;
  ok(page.next);
  let text = page.fragment;
  while (page.next) {
    const cursor = page.next;
    throws(() => libraryPage('另一代次', null, cursor), /directoryChanged/);
    page = libraryPage('来源一', null, cursor) as Page;
    text += page.fragment;
    throws(() => libraryPage('来源一', null, cursor), /directoryChanged/);
  }
  deepEqual(JSON.parse(text), original);
});

test('整库原件不再统一截到 100 MiB，超出运行时编码能力的请求仍在分配内存前拒绝', async t => {
  const { request, mutate } = await fixture(t);
  const begin = (size: number) => mutate('libraryBegin', { action: 'wikiImport', baseId: 'wiki', size });
  const pending = value<{ uploadId: string }>(await begin(150 * 1024 * 1024));
  value(await request('createCancel', pending));
  deepEqual(await begin(Number.MAX_SAFE_INTEGER), { ok: false, error: 'uploadTooLarge' });
});
