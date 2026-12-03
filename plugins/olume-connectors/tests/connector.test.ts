import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { validateGhostManifest } from '../../../packages/plugin-protocol/src/manifest';
import type { InstalledGhost } from '../../../apps/desktop/src/shared/ghost';
import { GhostNodeRuntimeBroker, type NodeWorkerProcess } from '../../../apps/desktop/src/main/cindy-brain/nodeRuntimeBroker';
import { createConnectorService } from '../src/service';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(`${root}ghost.json`, 'utf8'));
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function createHarness() {
  let enabled = true;
  let generation = 1;
  let spawnCount = 0;
  const requests: string[] = [];
  let beforeResponse: (() => Promise<void>) | undefined;
  const server = createServer(async (request, response) => {
    requests.push(request.url!);
    await beforeResponse?.();
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url!.startsWith('/v0/item/')
      ? { id: 42, type: 'story', title: 'Synthetic inspection record', by: 'fixture', score: 3 }
      : [42, 43]));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as { port: number };
  cleanup.push(async () => { server.closeAllConnections(); server.close(); await once(server, 'close'); });
  const ghost = { manifest, dir: root, enabled } as InstalledGhost;
  const call = new AbortController();
  const broker = new GhostNodeRuntimeBroker({
    getGhost: (id) => id === manifest.id ? { ...ghost, enabled } : null,
    getCallSignal: (id, callId) => id === manifest.id && callId === 'approved-call' ? call.signal : null,
    getCallSessionId: (_id, callId) => callId === 'approved-call' ? 'synthetic-session' : null,
    ownerScope: { capture: () => generation, isCurrent: (owner) => owner === generation,
      isStable: (owner) => owner === generation },
    spawnProcess: (entryPath) => {
      spawnCount++;
      return spawn(process.execPath, [`${root}tests/provider-bootstrap.cjs`, entryPath,
        `http://127.0.0.1:${address.port}`], { stdio: ['pipe', 'pipe', 'pipe'] }) as unknown as NodeWorkerProcess;
    },
  });
  cleanup.push(() => broker.destroyAll());
  let handler: (message: unknown) => Promise<void>;
  const output: Array<Record<string, unknown>> = [];
  const rpc: Array<Record<string, unknown>> = [];
  class LocalChannel { onmessage = null; postMessage() {} }
  runInNewContext(readFileSync(`${root}main.js`, 'utf8'), {
    BroadcastChannel: LocalChannel,
    cindy: {
      onHostMessage: (callback: typeof handler) => { handler = callback; },
      send: (message: Record<string, unknown>) => { output.push(message); },
      node: { request: (request: Record<string, unknown>) => {
        rpc.push(request);
        return broker.handleRequest(manifest.id, { type: 'node-request', ...request });
      } },
    },
  });
  return {
    requests, output, rpc, broker, call,
    get spawnCount() { return spawnCount; },
    disable() { enabled = false; },
    switchOwner() { generation++; },
    delayResponse(callback: () => Promise<void>) { beforeResponse = callback; },
    async invoke(tool: string, args: unknown = {}, callId = 'approved-call') {
      await handler!({ type: 'tool-call', tool, args, callId });
      return output.at(-1)!;
    },
  };
}

describe('真实插件入口 × 原宿主 × 实际 Node 子进程 × OpenConnector v1.11 provider', () => {
  it('宿主接受清单，通过插件入口发现原上游平台与操作定义', async () => {
    const parsed = validateGhostManifest(manifest);
    expect(parsed.ok).toBe(true);
    const harness = await createHarness();
    const result = await harness.invoke('list_providers');
    expect(result).toMatchObject({ ok: true, result: [{ id: 'hackernews', authentication: 'none' }] });
    expect((result.result as Array<{ actions: unknown[] }>)[0]!.actions).toHaveLength(14);
    const schema = await harness.invoke('describe_action', { action: 'hackernews.get_item' });
    expect(schema).toMatchObject({ ok: true, result: { id: 'hackernews.get_item', operationType: 'read', inputSchema: { type: 'object' } } });
    expect(harness.requests).toEqual([]);
    expect(harness.rpc.every((request) => request.cancelWithCall === true && request.callId === 'approved-call')).toBe(true);
  });

  it('批准的插件工具调用原上游 handler，经真实 HTTP 得到合成平台记录', async () => {
    const harness = await createHarness();
    const result = await harness.invoke('run_action', { action: 'hackernews.get_item', input: { id: 42 } });
    expect(result).toMatchObject({ ok: true, result: { id: 42, title: 'Synthetic inspection record' } });
    expect(harness.requests).toEqual(['/v0/item/42.json']);
    expect(harness.spawnCount).toBe(1);
  });

  it('未知平台、URL/账号覆写和无效原 schema 均在发网前拒绝', async () => {
    const harness = await createHarness();
    for (const input of [
      { action: 'github.get_current_user', input: {} },
      { action: 'hackernews.get_item', input: { id: 'wrong' } },
      { action: 'hackernews.get_item', input: { id: 42 }, endpoint: 'http://127.0.0.1' },
      { action: 'hackernews.get_item', input: { id: 42 }, ownerId: 'other-owner' },
    ]) expect(await harness.invoke('run_action', input)).toMatchObject({ ok: false });
    expect(harness.requests).toEqual([]);
    expect(await harness.invoke('unknown_tool')).toMatchObject({ ok: false });
  });

  it('伪造或已取消的调用编号、停用插件不启动 Worker', async () => {
    const harness = await createHarness();
    expect(await harness.invoke('list_providers', {}, 'other-call')).toMatchObject({ ok: false });
    harness.call.abort();
    expect(await harness.invoke('list_providers')).toMatchObject({ ok: false });
    harness.disable();
    expect(await harness.invoke('list_providers')).toMatchObject({ ok: false });
    expect(harness.spawnCount).toBe(0);
  });

  it('换号后丢弃旧请求迟到数据，新主人从独立 Worker 继续', async () => {
    const harness = await createHarness();
    let release!: () => void;
    harness.delayResponse(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = harness.invoke('run_action', { action: 'hackernews.get_item', input: { id: 42 } });
    await expect.poll(() => harness.requests.length).toBe(1);
    harness.switchOwner();
    release();
    expect(await pending).toMatchObject({ ok: false });
    expect(JSON.stringify(harness.output)).not.toContain('Synthetic inspection record');
    const fresh = await harness.invoke('list_providers');
    expect(fresh.ok).toBe(true);
    expect(harness.spawnCount).toBe(2);
  });

  it('工具取消后旧 HTTP 响应不能成为成功交卷', async () => {
    const harness = await createHarness();
    let release!: () => void;
    harness.delayResponse(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = harness.invoke('run_action', { action: 'hackernews.get_item', input: { id: 42 } });
    await expect.poll(() => harness.requests.length).toBe(1);
    harness.call.abort(); release();
    expect(await pending).toMatchObject({ ok: false });
  });
});

describe('原 provider 参数和 HTTP 结果处理', () => {
  it('保留服务商路径/参数，未知错误不泄露响应正文', async () => {
    const seen: string[] = [];
    const service = createConnectorService(async (url) => {
      seen.push(String(url));
      return new Response('private-provider-error', { status: 503 });
    });
    await expect(service.handle('connector/run', { action: 'hackernews.get_item', input: { id: 42 } }))
      .rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(seen).toEqual(['https://hacker-news.firebaseio.com/v0/item/42.json']);
  });
});
