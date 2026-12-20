import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateGhostManifest } from '../../../packages/plugin-protocol/src/manifest';
import type { InstalledGhost } from '../../../apps/desktop/src/shared/ghost';
import { GhostNodeRuntimeBroker, type NodeWorkerProcess } from '../../../apps/desktop/src/main/cindy-brain/nodeRuntimeBroker';
import { createConnectorService } from '../src/service';
import * as connectionStateModule from '../connection-state.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(`${root}ghost.json`, 'utf8'));
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function createHarness() {
  let enabled = true;
  let generation = 1;
  let spawnCount = 0;
  let kvAvailable = true;
  const requests: string[] = [];
  const keys = new Map<number, string>();
  const states = new Map<number, Record<string, unknown>>();
  let queued: Promise<unknown> = Promise.resolve();
  const locks = { request: (_name: string, _mode: unknown, callback: () => Promise<unknown>) => {
    const result = queued.then(callback); queued = result.catch(() => {}); return result;
  } };
  const fetcher = async (_path: string, options?: RequestInit) => {
    if (_path !== '/kv') throw new Error('unexpected host path');
    if (options?.method === 'PUT') {
      states.set(generation, JSON.parse(String(options.body))); return new Response(null, { status: 204 });
    }
    if (!kvAvailable) return new Response(null, { status: 503 });
    return Response.json(states.get(generation) ?? {});
  };
  const secretReads: Array<{ owner: number; key: string }> = [];
  let echoSecret = false;
  let beforeResponse: (() => Promise<void>) | undefined;
  const server = createServer(async (request, response) => {
    requests.push(request.url!);
    await beforeResponse?.();
    response.setHeader('Content-Type', 'application/json');
    if (request.url!.startsWith('/v1/')) {
      const parsed = new URL(request.url!, 'http://127.0.0.1');
      response.end(JSON.stringify({ email: 'worker@example.test', deliverability: 'DELIVERABLE', quality_score: 0.99,
        ...Object.fromEntries(['is_valid_format', 'is_free_email', 'is_disposable_email', 'is_role_email',
          'is_catchall_email', 'is_mx_found', 'is_smtp_valid'].map((key) => [key, { value: true, text: 'TRUE' }])),
        ...(echoSecret ? { leaked: parsed.searchParams.get('api_key') } : {}),
      })); return;
    }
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
    readSecret: (id, key) => {
      secretReads.push({ owner: generation, key });
      return id === manifest.id && key === 'abstract_api_key' ? keys.get(generation) ?? null : null;
    },
    spawnProcess: (entryPath) => {
      spawnCount++;
      return spawn(process.execPath, [`${root}tests/provider-bootstrap.cjs`, entryPath.replace(/worker\.cjs$/, 'runtime.cjs'),
        `http://127.0.0.1:${address.port}`], { stdio: ['pipe', 'pipe', 'pipe'] }) as unknown as NodeWorkerProcess;
    },
  });
  cleanup.push(() => broker.destroyAll());
  let handler: (message: unknown) => Promise<void>;
  const output: Array<Record<string, unknown>> = [];
  const rpc: Array<Record<string, unknown>> = [];
  let connectionList: object[] | null | undefined;
  class LocalChannel { onmessage = null; postMessage() {} }
  runInNewContext(readFileSync(`${root}main.js`, 'utf8').replace("import('./connection-state.js')", 'connectionStateModule'), {
    BroadcastChannel: LocalChannel,
    connectionStateModule, fetch: fetcher, navigator: { locks },
    cindy: {
      onHostMessage: (callback: typeof handler) => { handler = callback; },
      send: (message: Record<string, unknown>) => { output.push(message); },
      node: { request: (request: Record<string, unknown>) => {
        rpc.push(request);
        if (request.method === 'workspace/connections' && connectionList !== undefined) {
          return Promise.resolve(connectionList ? { ok: true, result: connectionList } : { ok: false });
        }
        return broker.handleRequest(manifest.id, { type: 'node-request', ...request });
      } },
    },
  });
  return {
    requests, output, rpc, broker, call, secretReads,
    get spawnCount() { return spawnCount; },
    disable() { enabled = false; },
    switchOwner() { generation++; },
    setKey(key?: string) {
      const credentialGeneration = crypto.randomUUID();
      if (key) keys.set(generation, JSON.stringify({ generation: credentialGeneration, apiKey: key })); else keys.delete(generation);
      states.set(generation, { connections: { abstract: { generation: credentialGeneration, state: key ? 'ready' : 'disconnected' } } });
    },
    setKvAvailable(available: boolean) { kvAvailable = available; },
    enablePlatform(rows: object[] | null) {
      connectionList = rows;
      states.set(generation, { ...states.get(generation), connectorPlatformEnabled: true, connectorSourcesV1: [] });
    },
    credentialGeneration() { return connectionStateModule.readyGeneration(states.get(generation) ?? {}, 'abstract'); },
    async replaceKey(key?: string, duringCommit?: () => Promise<void>) {
      const credentialGeneration = crypto.randomUUID();
      await connectionStateModule.changeConnection({ fetcher, locks, source: 'abstract', generation: credentialGeneration, enabled: Boolean(key),
        commit: async () => {
          await duringCommit?.();
          if (key) keys.set(generation, JSON.stringify({ generation: credentialGeneration, apiKey: key })); else keys.delete(generation);
        } });
    },
    echoSecret() { echoSecret = true; },
    delayResponse(callback: () => Promise<void>) { beforeResponse = callback; },
    async invoke(tool: string, args: unknown = {}, callId = 'approved-call') {
      await handler!({ type: 'tool-call', tool, args, callId });
      return output.at(-1)!;
    },
  };
}

describe('真实插件入口 × 原宿主 × 实际 Node 子进程 × OpenConnector v1.11 provider', () => {
  // integration：原测试只覆盖 RPC 在途。OAuth 链接返回后，回调仍依赖同一进程中的状态和监听器。
  it('停止面板轮询后宿主仍保留五分钟授权窗口，随后按需回收进程', async () => {
    const harness = await createHarness();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(await harness.invoke('list_providers')).toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(300_000);
      expect(harness.broker.stateOf(manifest.id)).toBe('running');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.broker.stateOf(manifest.id)).toBe('off');
    } finally {
      vi.useRealTimers();
    }
  });

  it('宿主接受清单，通过插件入口发现原上游平台与操作定义', async () => {
    const parsed = validateGhostManifest(manifest);
    expect(parsed.ok).toBe(true);
    const harness = await createHarness();
    const result = await harness.invoke('list_providers');
    expect(result).toMatchObject({ ok: true, result: [{ id: 'hackernews', authentication: 'none' }, { id: 'abstract', authentication: 'api_key' }] });
    expect((result.result as Array<{ actions: unknown[] }>)[0]!.actions).toHaveLength(14);
    const schema = await harness.invoke('describe_action', { action: 'hackernews.get_item' });
    expect(schema).toMatchObject({ ok: true, result: { id: 'hackernews.get_item', operationType: 'read', inputSchema: { type: 'object' } } });
    expect(harness.requests).toEqual([]);
    expect(harness.secretReads).toEqual([]);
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

  // integration：空的任务列表不能证明没有完整授权。旧用例只覆盖单独配置的简版密钥。
  it('列表未同步时，完整授权过期、查询失败或选中其他账号都不能自动使用简版密钥', async () => {
    const harness = await createHarness();
    harness.setKey('synthetic-legacy');
    const args = { action: 'abstract.validate_email', input: { email: 'worker@example.test' } };
    const account = { id: 'later-account', service: 'abstract', configured: true, virtual: false };
    harness.enablePlatform([{ ...account, status: 'reauth_required' }]);
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    harness.enablePlatform(null);
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    harness.enablePlatform([{ ...account, status: 'active' }]);
    await harness.invoke('run_action', args);
    expect(harness.rpc.at(-1)?.method).toBe('workspace/run');
    harness.enablePlatform([]);
    await harness.invoke('run_action', { ...args, session_context: { connector_connection_id: account.id } });
    expect(harness.rpc.at(-1)).toMatchObject({ method: 'workspace/run', params: { connection: account.id } });
    expect(harness.requests).toEqual([]);
    const runtimeReads = Array.from({ length: 2 }, () => ({ owner: 1, key: 'connector_runtime_key' }));
    expect(harness.secretReads).toEqual(runtimeReads);
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: true });
    expect(harness.requests).toHaveLength(1);
    expect(harness.secretReads).toEqual([...runtimeReads, { owner: 1, key: 'abstract_api_key' }]);
  });

  // integration：配置读取暂时失败或任务已取消时，禁止继续用简版授权发起请求。
  it('读取失败后可以重试，检查完整授权和执行操作均跟随原任务取消', async () => {
    const harness = await createHarness();
    harness.setKey('synthetic-legacy');
    harness.enablePlatform([]);
    const args = { action: 'abstract.validate_email', input: { email: 'worker@example.test' } };
    harness.setKvAvailable(false);
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false, message: expect.stringContaining('检查授权') });
    expect(harness.rpc).toEqual([]);
    harness.setKvAvailable(true);
    harness.call.abort();
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    expect(harness.rpc).toMatchObject([
      { method: 'workspace/connections', callId: 'approved-call', cancelWithCall: true },
      { method: 'connector/run-abstract', callId: 'approved-call', cancelWithCall: true },
    ]);
    expect(harness.requests).toEqual([]);
    expect(harness.secretReads).toEqual([]);
  });

  it('API Key 只由当前宿主按绑定方法注入，原平台 handler 确实使用该密钥执行', async () => {
    const harness = await createHarness();
    harness.setKey('synthetic-abstract-key-owner-A');
    const result = await harness.invoke('run_action', { action: 'abstract.validate_email', input: { email: 'worker@example.test' } });
    expect(result).toMatchObject({ ok: true, result: { email: 'worker@example.test', deliverability: 'DELIVERABLE', qualityScore: 0.99 } });
    const target = new URL(harness.requests[0]!, 'http://127.0.0.1');
    expect(target.pathname).toBe('/v1/');
    expect(target.searchParams.get('api_key')).toBe('synthetic-abstract-key-owner-A');
    expect(harness.secretReads).toEqual([{ owner: 1, key: 'abstract_api_key' }]);
    expect(JSON.stringify(harness.rpc)).not.toContain('synthetic-abstract-key-owner-A');
    expect(JSON.stringify(harness.output)).not.toContain('synthetic-abstract-key-owner-A');
  });

  it('未保存、已移除或另一账号的 Key 不会复用 Worker 中的旧值', async () => {
    const harness = await createHarness();
    const args = { action: 'abstract.validate_email', input: { email: 'worker@example.test' } };
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    expect(harness.spawnCount).toBe(0);
    harness.setKey('synthetic-key-A');
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: true });
    harness.setKey();
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    harness.switchOwner();
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    expect(harness.requests).toHaveLength(1);
    harness.setKey('synthetic-key-B');
    // 原宿主先拒绝并回收另一账号的旧 Worker；显式新请求才重新启动，不自动重放。
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: false });
    expect(await harness.invoke('run_action', args)).toMatchObject({ ok: true });
    expect(new URL(harness.requests[1]!, 'http://127.0.0.1').searchParams.get('api_key')).toBe('synthetic-key-B');
  });

  it('业务参数和伪造的 cindy 保留字段不能替换保险库值', async () => {
    const harness = await createHarness();
    harness.setKey('synthetic-key-from-vault');
    const params = { action: 'abstract.validate_email', input: { email: 'worker@example.test' } };
    expect(await harness.invoke('run_action', { ...params, apiKey: 'forged' })).toMatchObject({ ok: false });
    expect(await harness.invoke('run_action', { ...params, input: { ...params.input, api_key: 'forged' } })).toMatchObject({ ok: false });
    expect(harness.requests).toEqual([]);
    const result = await harness.broker.handleRequest(manifest.id, {
      type: 'node-request', method: 'connector/run-abstract', params: { ...params, generation: harness.credentialGeneration() }, callId: 'approved-call', cancelWithCall: true,
      cindy: { secrets: { abstract_api_key: 'forged-reserved-field' } },
    });
    expect(result).toMatchObject({ ok: true });
    expect(new URL(harness.requests[0]!, 'http://127.0.0.1').searchParams.get('api_key')).toBe('synthetic-key-from-vault');
  });

  it('外部平台即使回显 API Key，也不交给页面和模型', async () => {
    const harness = await createHarness();
    harness.setKey('synthetic-"do-not-return'); harness.echoSecret();
    expect(await harness.invoke('run_action', { action: 'abstract.validate_email', input: { email: 'worker@example.test' } })).toMatchObject({ ok: false });
    expect(JSON.stringify(harness.output)).not.toContain('do-not-return');
    expect(JSON.stringify(harness.rpc)).not.toContain('do-not-return');
  });

  for (const next of ['new-key-same-tail-1234', undefined]) {
    it(`${next ? '同尾号替换' : '删除'}期间旧请求不能经新连接交付`, async () => {
      const harness = await createHarness(); harness.setKey('old-key-same-tail-1234');
      let finishQuery!: () => void;
      harness.delayResponse(() => new Promise<void>((resolve) => { finishQuery = resolve; }));
      const running = harness.invoke('run_action', { action: 'abstract.validate_email', input: { email: 'worker@example.test' } });
      await expect.poll(() => harness.requests.length).toBe(1);
      let finishVault!: () => void;
      let vaultStarted = false;
      const mutation = harness.replaceKey(next, () => new Promise<void>((resolve) => { vaultStarted = true; finishVault = resolve; }));
      await expect.poll(() => vaultStarted).toBe(true);
      finishQuery();
      expect(harness.output).toEqual([]);
      finishVault(); await mutation;
      expect(await running).toMatchObject({ ok: false });
      expect(JSON.stringify(harness.output)).not.toContain('worker@example.test');
    });
  }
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

  it('只有专用绑定方法可执行 API Key 平台，错误正文和超限流不会泄露', async () => {
    let count = 0;
    const service = createConnectorService(async () => {
      count++;
      return new Response('provider echoes synthetic-secret', { status: 401 });
    });
    const params = { action: 'abstract.validate_email', input: { email: 'worker@example.test' } };
    await expect(service.handle('connector/run', params, 'synthetic-secret')).rejects.toMatchObject({ code: 'ACTION_UNAVAILABLE' });
    expect(count).toBe(0);
    const authenticated = { ...params, generation: '11111111-1111-4111-8111-111111111111' };
    const secret = JSON.stringify({ generation: authenticated.generation, apiKey: 'synthetic-secret' });
    await expect(service.handle('connector/run-abstract', { ...authenticated, generation: 'replaced-generation' }, secret))
      .rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
    expect(count).toBe(0);
    await expect(service.handle('connector/run-abstract', authenticated, secret)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    const large = createConnectorService(async () => new Response('x'.repeat(1024 * 1024 + 1)));
    await expect(large.handle('connector/run-abstract', authenticated, secret)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });
});
