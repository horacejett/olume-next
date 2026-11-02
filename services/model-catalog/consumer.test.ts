import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccountHttpServer } from '../../apps/account-service/src/http-server.ts';
import { parseCatalog } from '../../packages/model-providers/src/catalog.ts';
import { loadCatalogWithSource, resolveCatalogUrl, type CatalogIO } from '../../packages/model-providers/src/source.ts';
import type { Catalog } from '../../packages/model-providers/src/types.ts';
import { PUBLIC_CATALOG, prepareCatalogs } from './catalog.ts';
import { createPublicModelCatalog } from './index.ts';

interface Harness {
  baseUrl: string;
  directory: string;
  requests: string[];
  handle: (request: IncomingMessage, response: ServerResponse) => boolean;
}
const servers: Server[] = [];
const directories: string[] = [];
async function start(): Promise<Harness> {
  const module = createPublicModelCatalog();
  const directory = await mkdtemp(path.join(tmpdir(), 'olume-catalog-cache-'));
  directories.push(directory);
  const harness: Harness = { baseUrl: '', directory, requests: [], handle: module.handleHttp };
  const server = createAccountHttpServer({ publicUrl: 'http://localhost',
    beforeHandle: async (request, response) => {
      harness.requests.push(request.url ?? '');
      return harness.handle(request, response);
    },
    handle: async () => new Response(null, { status: 404 }),
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('回环服务没有端口');
  harness.baseUrl = `http://127.0.0.1:${address.port}`;
  return harness;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })));
});

function fileIO(harness: Harness): CatalogIO {
  const filename = (scope: string) => path.join(harness.directory, `${createHash('sha256').update(scope).digest('hex')}.json`);
  return {
    async fetchText(url, timeoutMs) {
      if (new URL(url).origin !== harness.baseUrl) throw new Error('夹具禁止非回环目录请求');
      const response = await fetch(url, { signal: AbortSignal.timeout(Math.ceil(timeoutMs)) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
    async readCache(scope) {
      try { return await readFile(filename(scope), 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async writeCache(scope, text) { await writeFile(filename(scope), text); },
  };
}

function reply(harness: Harness, status: number, body: string) {
  harness.handle = (_request, response) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(body);
    return true;
  };
}

describe('原 source 消费者与真实 HTTP/文件缓存互操作', () => {
  it('从实际 V6 URL 加载并写文件，重建 IO 后服务失败仍恢复完整 LKG', async () => {
    const app = await start();
    const first = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(first).toMatchObject({ source: 'remote', capabilityEvidence: 'current' });
    expect(first.authorityCatalog?.modelRegistry).toEqual(PUBLIC_CATALOG.modelRegistry);
    expect(first.unverifiedXdMediaKinds).toEqual(['image', 'video', 'embedding']);
    expect(app.requests).toEqual(['/api/model-catalog/catalog?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1']);
    reply(app, 503, '{"error":{"code":"SERVICE_UNAVAILABLE"}}');
    const restored = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(restored).toMatchObject({ source: 'cache', capabilityEvidence: 'fallback' });
    expect(restored.catalog.modelRegistry).toEqual(first.catalog.modelRegistry);
  });

  it.each([[400, '{}'], [404, '{}'], [200, '{broken'], [200, '{"version":"bad","providers":[]}']] as const)(
    'HTTP %s / 非法响应不触发 V5 协商，也不覆写文件中的 LKG', async (status, body) => {
      const app = await start();
      const io = fileIO(app);
      const initial = await loadCatalogWithSource({ baseUrl: app.baseUrl }, io);
      const scope = resolveCatalogUrl({ baseUrl: app.baseUrl })!;
      const stored = await io.readCache!(scope);
      reply(app, status, body);
      app.requests.length = 0;
      const result = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
      expect(result.source).toBe('cache');
      expect(result.catalog.modelRegistry).toEqual(initial.catalog.modelRegistry);
      expect(await io.readCache!(scope)).toBe(stored);
      expect(app.requests).toHaveLength(1);
      expect(app.requests[0]).toContain('registrySchemaVersion=6');
    },
  );

  it('有效旧响应才协商一次 V5；共享预算与实际 URL 缓存不变', async () => {
    const app = await start();
    const variants = prepareCatalogs();
    app.handle = (request, response) => {
      const version = new URL(request.url!, app.baseUrl).searchParams.get('registrySchemaVersion');
      response.end(variants.get(version === '6' ? 'legacy' : '5:true')!.body);
      return true;
    };
    let clock = 0;
    const io = fileIO(app);
    const originalFetch = io.fetchText!;
    io.fetchText = vi.fn(async (url, timeout) => {
      const text = await originalFetch(url, timeout);
      clock += 7;
      return text;
    });
    const write = io.writeCache!;
    io.writeCache = vi.fn(write);
    const result = await loadCatalogWithSource({ baseUrl: app.baseUrl, now: () => clock, remoteBudgetMs: 1000 }, io);
    expect(result.authorityCatalog?.modelRegistry?.schemaVersion).toBe(5);
    expect(app.requests).toHaveLength(2);
    expect(io.fetchText).toHaveBeenNthCalledWith(2, expect.stringContaining('registrySchemaVersion=5'), 993);
    expect(io.writeCache).toHaveBeenCalledWith(expect.stringContaining('registrySchemaVersion=5'), expect.any(String));
  });

  it('同 revision 的 V5 响应不能降级已接受的完整 V6 文件缓存', async () => {
    const app = await start();
    const initial = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    reply(app, 200, prepareCatalogs().get('5:true')!.body);
    app.requests.length = 0;
    const result = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(app.requests).toHaveLength(2);
    expect(result.catalog.modelRegistry).toEqual(initial.catalog.modelRegistry);
    expect(result.capabilityEvidence).toBe('fallback');
    expect(parseCatalog((await fileIO(app).readCache!(resolveCatalogUrl({ baseUrl: app.baseUrl })!))!).modelRegistry?.schemaVersion).toBe(6);
  });

  it('较新完整 revision 的 profile 撤回穿过 HTTP 和 LKG，不从 bundled 复活', async () => {
    const app = await start();
    await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    const next = structuredClone(PUBLIC_CATALOG) as unknown as Catalog;
    next.modelRegistry!.updatedAt = '2026-11-03T00:00:00.000Z';
    next.modelRegistry!.interfaceProfiles![0]!.retired = true;
    app.handle = createPublicModelCatalog(next).handleHttp;
    const updated = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(updated.catalog.modelRegistry?.interfaceProfiles?.[0]?.retired).toBe(true);
    reply(app, 200, prepareCatalogs().get('6:true')!.body);
    const rolledBack = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(rolledBack.catalog.modelRegistry).toEqual(updated.catalog.modelRegistry);
    expect(rolledBack.capabilityEvidence).toBe('fallback');
  });

  it('同 revision 异内容拒绝覆盖缓存，新的有效 revision 可恢复', async () => {
    const app = await start();
    const initial = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    const changed = structuredClone(PUBLIC_CATALOG);
    changed.modelRegistry.models[0]!.name = '合成同 revision 冲突';
    app.handle = createPublicModelCatalog(changed).handleHttp;
    const conflict = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(conflict.catalog.modelRegistry).toEqual(initial.catalog.modelRegistry);
    expect(conflict.capabilityEvidence).toBe('fallback');
    changed.modelRegistry.updatedAt = '2026-11-03T00:00:00.000Z';
    app.handle = createPublicModelCatalog(changed).handleHttp;
    const recovered = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(recovered.capabilityEvidence).toBe('current');
    expect(recovered.catalog.modelRegistry?.models[0]?.name).toBe('合成同 revision 冲突');
  });

  it('实际 HTTP 超时取消连接后使用 LKG；零预算不启动请求', async () => {
    const app = await start();
    const initial = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    app.handle = () => true; // 故意不回包，fetch 的剩余预算必须真正取消请求。
    app.requests.length = 0;
    const io = fileIO(app);
    io.fetchText = vi.fn(io.fetchText!);
    const timedOut = await loadCatalogWithSource({ baseUrl: app.baseUrl, remoteBudgetMs: 50 }, io);
    expect(timedOut.source).toBe('cache');
    expect(timedOut.catalog.modelRegistry).toEqual(initial.catalog.modelRegistry);
    expect(io.fetchText).toHaveBeenCalledTimes(1);
    const offlineIO = fileIO(app);
    offlineIO.fetchText = vi.fn(offlineIO.fetchText!);
    const offline = await loadCatalogWithSource({ baseUrl: app.baseUrl, remoteBudgetMs: 0 }, offlineIO);
    expect(offline.source).toBe('cache');
    expect(offlineIO.fetchText).not.toHaveBeenCalled();
  });

  it('没有有效 LKG 时仍走原 bundled 兜底，恢复服务后重新采纳 remote', async () => {
    const app = await start();
    const module = app.handle;
    reply(app, 200, '{broken');
    const io = fileIO(app);
    await io.writeCache!(resolveCatalogUrl({ baseUrl: app.baseUrl })!, '{corrupt-cache');
    const unavailable = await loadCatalogWithSource({ baseUrl: app.baseUrl }, io);
    expect(unavailable).toMatchObject({ source: 'bundled', capabilityEvidence: 'fallback', authorityCatalog: null });
    app.handle = module;
    const recovered = await loadCatalogWithSource({ baseUrl: app.baseUrl }, fileIO(app));
    expect(recovered).toMatchObject({ source: 'remote', capabilityEvidence: 'current' });
  });
});
