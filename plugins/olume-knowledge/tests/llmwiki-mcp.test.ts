import { deepEqual, equal, ok } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import JSZip from 'jszip';
import { test } from 'node:test';
import { newKnowledgeSource } from '../connection-state.js';

test('本机 Wiki 使用密封目录完成上传、取消、重试和文本新增，提交后可被任务引用', async t => {
  const { execute } = await import('../node/operations.js');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'olume-llmwiki-writing-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const wiki = join(directory, '.wiki', 'wiki');
  await mkdir(wiki, { recursive: true });
  const vault_key = randomBytes(32).toString('hex');
  const source = newKnowledgeSource();
  const generation = randomUUID();
  const vault_input = JSON.stringify({ version: 2, source, name: '培训 Wiki', revision: generation, kind: 'llmwiki', url: directory });
  const auth = await execute({ method: 'vault/seal', params: { source, generation, directory },
    cindy: { secrets: { vault_key, vault_input } } });
  ok(auth.ok);
  const { sealed } = auth.value as { sealed: string };
  const request = (operation: string, data: Record<string, unknown>) => execute({
    method: 'vault/' + operation, cindy: { secrets: { vault_key } },
    params: { source, generation, sealed, directory: join(directory, 'other'), ...data },
  }, () => { throw new Error('本机 Wiki 操作不应联网'); });
  const body = '检修时请对照操作手册。';
  const bytes = Buffer.from(body);
  const upload = async (mode: 'text' | 'file', title: string, cancel = false) => {
    const begin = await request('createBegin', { mode, title, targetId: 'wiki', size: bytes.length,
      filename: mode === 'file' ? '资料.txt' : '笔记.md' });
    ok(begin.ok);
    const { uploadId } = begin.value as { uploadId: string };
    ok((await request('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') })).ok);
    if (cancel) ok((await request('createCancel', { uploadId })).ok);
    return request('createFinish', { uploadId });
  };
  equal((await upload('file', '检修资料', true)).ok, false);
  deepEqual(await readdir(wiki), []);
  ok((await upload('file', '检修资料')).ok);
  deepEqual(await upload('file', '检修资料'), { ok: false, error: 'documentExists' });
  ok((await upload('text', '检修笔记')).ok);
  const hits = await request('search', { query: '检修' });
  ok(hits.ok);
  equal((hits.value as unknown[]).length, 2);
  const read = await request('read', { nodeId: '检修资料.md' });
  ok(read.ok);
  const doc = read.value as { content: string; citation: string };
  equal(doc.content, body);
  equal(doc.citation, '[培训 Wiki · 检修资料]');
});

// 发行验收时使用固定版本的微软源码与候选包。正常安装不需要开发机上的上游项目。
const upstream = process.env.OLUME_WIKI_MCP_ROOT;
const plugin = process.env.OLUME_KNOWLEDGE_TEST_PACKAGE;
if (upstream && plugin) test('Microsoft 原版 MCP 和独立安装包双向写入、检索并读取全文', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'olume-microsoft-wiki-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const wikiRoot = join(directory, '.wiki');
  const moduleUrl = (name: string) => pathToFileURL(join(upstream, 'packages/core/src', name)).href;
  const { initWiki } = await import(moduleUrl('init.ts'));
  const { createMcpServer } = await import(moduleUrl('mcp/server.ts'));
  await initWiki(directory);
  const client = new Client({ name: 'olume-knowledge-validation', version: '1' });
  const server: Server = createMcpServer(wikiRoot);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      ok(!result.isError && Array.isArray(result.content) && result.content[0].type === 'text', name);
      return JSON.parse(result.content[0].text);
    };
    const pagePath = 'entities/pump.md';
    const body = '水泵维护需按设备说明书。详见 [操作](procedure.md)。';
    await invoke('wiki_write_page', { pagePath, title: '水泵维护', type: 'entity', tags: ['检修'], body });
    const zip = await JSZip.loadAsync(await readFile(plugin));
    const worker = join(directory, 'worker.cjs');
    await writeFile(worker, await zip.file('node/worker.cjs')!.async('nodebuffer'));
    const child = spawn(process.execPath, [worker], { cwd: directory, env: {}, stdio: ['pipe', 'pipe', 'inherit'], timeout: 15_000 });
    const exited = once(child, 'close');
    try {
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const vault_key = randomBytes(32).toString('hex');
      const source = newKnowledgeSource();
      const generation = randomUUID();
      let id = 0;
      const request = async (method: string, params: Record<string, unknown>, vault_input?: string) => {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'vault/' + method,
          params: { source, generation, ...params }, cindy: { secrets: { vault_key, vault_input } } }) + '\n');
        const line = await lines.next();
        ok(!line.done);
        const reply = JSON.parse(line.value);
        equal(reply.id, id);
        ok(reply.result.ok, reply.result.error);
        return reply.result.value;
      };
      const auth = await request('seal', { directory }, JSON.stringify({
        version: 2, kind: 'llmwiki', url: directory, source, name: '微软建库实测', revision: generation,
      }));
      ok(await request('probe', auth));
      equal((await request('bases', auth))[0].id, 'wiki');
      equal((await request('browse', { ...auth, parentId: 'dir:entities' }))[0].id, pagePath);
      equal((await request('search', { ...auth, query: '水泵' }))[0].nodeId, pagePath);
      equal((await request('read', { ...auth, nodeId: pagePath })).content, body);

      const title = '检修检查表';
      const bytes = Buffer.from('中文检修手册。\n'.repeat(100));
      const { uploadId } = await request('createBegin', { ...auth, expectedKind: 'llmwiki', targetId: 'dir:entities',
        title, filename: '选中文件.txt', mode: 'file', size: bytes.length });
      await request('createChunk', { ...auth, uploadId, offset: 0, chunk: bytes.toString('base64') });
      const { documentId } = await request('createFinish', { ...auth, uploadId });
      equal(documentId, 'entities/检修检查表.md');
      const page = await invoke('wiki_read_page', { path: documentId });
      equal(page.body, bytes.toString().trim());
      const query = await invoke('wiki_query', { query: title });
      equal(query.matches, 1);
      equal(query.results[0].path, documentId);
      equal((await request('read', { ...auth, nodeId: documentId })).content, page.body);
      equal(id, 10);
      const mutate = async (nodeId: string, action: string, options: Record<string, unknown> = {}, content = '', cancel = false) => {
        const state = await request('inspectDocument', { ...auth, nodeId });
        ok(state.actions.includes(action));
        const body = Buffer.from(content);
        const { uploadId } = await request('mutateDocument', { ...auth, nodeId, action, phase: 'begin',
          expectedVersion: state.version, size: body.length, ...options });
        if (body.length) await request('createChunk', { ...auth, uploadId, offset: 0, chunk: body.toString('base64') });
        const review = await request('mutateDocument', { ...auth, phase: 'review', uploadId });
        ok(review.challenge && review.confirmText && review.body.includes(state.title));
        if (cancel) return request('createCancel', { ...auth, uploadId });
        return request('mutateDocument', { ...auth, phase: 'commit', uploadId, challenge: review.challenge });
      };
      await mutate(documentId, 'delete', {}, '', true);
      equal((await invoke('wiki_read_page', { path: documentId })).body, page.body);
      await mutate(documentId, 'edit', {}, '修订内容');
      await mutate(documentId, 'append', {}, '插件追加');
      await invoke('wiki_update_page', { pagePath: documentId, bodyAppend: '微软追加' });
      equal((await request('read', { ...auth, nodeId: documentId })).content, '修订内容\n\n插件追加\n\n微软追加');
      await mutate(documentId, 'replace', { filename: '替换.txt' }, '原件替换');
      await mutate(documentId, 'rename', { title: '新检查表' });
      await mutate(documentId, 'metadata', {}, JSON.stringify({
        pageType: 'concept', category: '验收', summary: '修订摘要', tags: ['checks'],
      }));
      const changed = await invoke('wiki_read_page', { path: documentId });
      equal(changed.body, '原件替换');
      equal(changed.frontmatter.title, '新检查表');
      equal(changed.frontmatter.type, 'concept');
      deepEqual(changed.frontmatter.tags, ['checks']);
      await mutate(pagePath, 'crosslink', { targetId: documentId });
      const moved = await mutate(documentId, 'move', { targetId: 'dir:concepts', title: '归档' });
      equal(moved.documentId, 'concepts/归档.md');
      ok((await invoke('wiki_read_page', { path: pagePath })).body.includes('[新检查表](../concepts/归档.md)'));
      const updatedIndex = await invoke('wiki_read_index', {});
      deepEqual(updatedIndex.find((item: { path: string }) => item.path === moved.documentId), {
        title: '新检查表', path: moved.documentId, summary: '修订摘要', category: '验收', tags: ['checks'],
      });
      const removed = await mutate(moved.documentId, 'delete');
      ok(removed.warning.includes(pagePath));
      equal((await invoke('wiki_query', { query: '新检查表' })).matches, 0);
      equal(id, 51);

    } finally {
      child.stdin.end();
      await exited;
    }
  } finally {
    await client.close();
    await server.close();
  }
});
