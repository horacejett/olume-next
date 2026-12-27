// pnpm exec tsx scripts/model-catalog-loopback-smoke.mts ../OLume-cloud [--legacy]
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCatalog } from '../packages/model-providers/src/catalog.js';
import { catalogModelIdentity } from '../packages/model-providers/src/catalogModelIdentity.js';
import { resolveRecommendedAgent } from '../packages/model-providers/src/modelRegistry.js';
import { loadCatalogWithSource, type CatalogIO } from '../packages/model-providers/src/source.js';

const cloudRoot = process.argv[2];
if (!cloudRoot || cloudRoot.startsWith('-')) throw new Error('请指定 OLUME 云服务源码目录');
const legacy = process.argv.includes('--legacy');
const source = pathToFileURL(resolve(cloudRoot, 'services/model-catalog/index.ts'));
const { createPublicModelCatalog } = await import(source.href);
let service: { handleHttp(req: IncomingMessage, res: ServerResponse): boolean } = createPublicModelCatalog();
const server = createServer((req, res) => {
  if (!service.handleHttp(req, res)) res.writeHead(404).end();
});
server.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = 'http://127.0.0.1:' + addr.port;
  const cache = new Map<string, string>();
  const statuses: number[] = [];
  let writes = 0;
  let reads = 0;
  const io: CatalogIO = {
    async fetchConditionalText(url, timeout, options) {
      assert.equal(new URL(url).origin, baseUrl);
      const res = await fetch(url, {
        redirect: 'error',
        headers: options?.ifNoneMatch ? { 'If-None-Match': options.ifNoneMatch } : {},
        signal: AbortSignal.timeout(Math.ceil(timeout)),
      });
      statuses.push(res.status);
      const etag = res.headers.get('etag');
      if (res.status === 304) return { status: 'not-modified', etag };
      assert.equal(res.status, 200);
      return { status: 'ok', text: await res.text(), etag };
    },
    async readCache(key) { reads++; return cache.get(key) ?? null; },
    async writeCache(key, text) { writes++; cache.set(key, text); },
    log(level, msg, meta) { if (level === 'warn') console.warn(msg, meta); },
  };
  const initial = await loadCatalogWithSource({ baseUrl }, io);
  assert.equal(initial.source, 'remote');
  assert.equal(initial.capabilityEvidence, 'current');
  const tag = initial.remoteEtag;
  assert(tag);
  const registry = initial.catalog.modelRegistry;
  assert.equal(registry?.schemaVersion, 6);
  const oldUrl = new URL(tag.url);
  for (const flag of ['registryRecommendedAgents', 'registryClaude56', 'registryModelIdentity']) {
    assert.equal(oldUrl.searchParams.get(flag), '1');
    oldUrl.searchParams.delete(flag);
  }
  const before = { reads, writes };
  const refresh = await loadCatalogWithSource({ baseUrl, conditionalEtag: tag }, io);
  assert.equal(refresh.notModified, true);
  assert.deepEqual({ reads, writes }, before);
  assert.deepEqual(statuses, [200, 304]);
  const old = await fetch(oldUrl, { redirect: 'error', headers: { 'If-None-Match': tag.etag } });
  const previous = old.status === 200 ? parseCatalog(await old.json()).modelRegistry : undefined;
  if (legacy) {
    assert.equal(old.status, 304);
  } else {
    assert.equal(old.status, 200);
    assert(previous && !previous.recommendedAgents && !previous.modelIdentity);
    assert(Date.parse(registry.updatedAt) > Date.parse(previous.updatedAt));
    assert(registry.modelIdentity && registry.recommendedAgents?.length);
    const identity = catalogModelIdentity(initial.catalog);
    for (const tool of ['auto-review', 'web-search']) {
      const branded = identity.resolver.resolve('olume/' + tool);
      assert.match(branded.name ?? '', /^OLUME /);
    }
    for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
      assert.equal(identity.recognizedFamily(model), 'anthropic');
      assert(registry.models.some(entry => entry.id === 'anthropic/' + model));
    }
    for (const rule of registry.recommendedAgents) {
      const id = rule.modelId ?? rule.modelIdPrefix + '-example';
      assert.equal(resolveRecommendedAgent(registry, rule.providerId, id), rule.agent);
    }
  }
  const offline = await loadCatalogWithSource({ baseUrl }, { ...io, fetchConditionalText: async () => {
    throw new Error('offline test');
  }, log: undefined });
  assert.equal(offline.source, 'cache');
  assert.equal(offline.capabilityEvidence, 'fallback');
  assert.deepEqual(offline.catalog.modelRegistry, registry);
  if (!legacy) {
    const saved = process.env.OLUME_PUBLIC_CATALOG_V206;
    try {
      process.env.OLUME_PUBLIC_CATALOG_V206 = 'rollback';
      service = createPublicModelCatalog();
    } finally {
      if (saved === undefined) delete process.env.OLUME_PUBLIC_CATALOG_V206;
      else process.env.OLUME_PUBLIC_CATALOG_V206 = saved;
    }
    const previousTag = old.headers.get('etag');
    assert(previousTag);
    const unchanged = await fetch(oldUrl, { redirect: 'error', headers: { 'If-None-Match': previousTag } });
    assert.equal(unchanged.status, 304);
    const restored = await loadCatalogWithSource({ baseUrl, conditionalEtag: tag }, io);
    const reverted = restored.catalog.modelRegistry;
    assert.equal(restored.source, 'remote');
    assert(reverted && Date.parse(reverted.updatedAt) > Date.parse(registry.updatedAt));
    assert.deepEqual(reverted, { ...previous, updatedAt: reverted.updatedAt });
    const cold = await loadCatalogWithSource({ baseUrl }, {
      ...io, fetchConditionalText: async () => { throw new Error('offline test'); }, log: undefined,
    });
    assert.equal(cold.source, 'cache');
    assert.deepEqual(cold.catalog.modelRegistry, reverted);
    assert.deepEqual(statuses, [200, 304, 200]);
  }
  console.log({ legacy, statuses, models: registry.models.length, rules: registry.recommendedAgents?.length ?? 0,
    cache: offline.source, previousClient: old.status });
} finally {
  server.close();
  server.closeAllConnections();
}
