import { once } from 'node:events';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createAccountHttpServer } from '../../apps/account-service/src/http-server.ts';
import { parseCatalog } from '../../packages/model-providers/src/catalog.ts';
import { parseListModelsResponse, parseModelRegistry } from '../../packages/model-providers/src/modelAccessValidator.ts';
import { projectRegistryV5 } from '../../packages/model-providers/src/modelInterfaceContract.ts';
import type { Catalog } from '../../packages/model-providers/src/types.ts';
import { PUBLIC_CATALOG, prepareCatalogs } from './catalog.ts';
import { createPublicModelCatalog, PUBLIC_CATALOG_PATH } from './index.ts';

const servers: Server[] = [];
async function start(input?: unknown) {
  const module = createPublicModelCatalog(input);
  const server = createAccountHttpServer({ publicUrl: 'http://localhost',
    beforeHandle: async (request, response) => module.handleHttp(request, response),
    handle: async () => new Response('{"error":{"code":"ACCOUNT_AUTH_REQUIRED"}}', { status: 401 }),
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('回环服务没有端口');
  return (query = '', init?: RequestInit) => fetch(`http://127.0.0.1:${address.port}${PUBLIC_CATALOG_PATH}${query}`, init);
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
});
const query = (version: number, local = '1') => `?registrySchemaVersion=${version}&registryMedia=1&registryLocalRuntimes=${local}`;

describe('公共目录真实 HTTP 合同', () => {
  it('匿名 GET 返回完整固定 V6，经过原消费者严格校验，公共描述不变成账户成员', async () => {
    const request = await start();
    const response = await request(query(6));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const text = await response.text();
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(text)));
    const catalog = parseCatalog(text);
    expect(catalog.modelRegistry).toEqual(PUBLIC_CATALOG.modelRegistry);
    expect(catalog.modelRegistry?.models).toHaveLength(143);
    for (const id of ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']) {
      expect(catalog.modelRegistry?.models.find(model => model.id === 'openai/' + id)?.routes)
        .toEqual(expect.arrayContaining([expect.objectContaining({ providerId: 'openai', modelId: id, agents: expect.arrayContaining(['codex']) })]));
      expect(catalog.modelRegistry?.baseModels?.some(model => model.id === 'openai/' + id)).toBe(true);
    }

    expect(catalog.modelRegistry?.interfaceProfiles).toHaveLength(67);
    expect(catalog.modelRegistry?.baseModels).toHaveLength(160);
    expect(catalog.providers.map(provider => provider.id)).toEqual(['xai']);
    expect(catalog.providers.some(provider => provider.auth.method === 'managed')).toBe(false);
    expect(parseListModelsResponse(catalog).ok).toBe(false);
    expect(parseListModelsResponse({ schemaVersion: 5, accountTier: 'not_applicable', models: [] }).ok).toBe(true);
    expect(parseListModelsResponse({ schemaVersion: 6, accountTier: 'not_applicable', models: [] }).ok).toBe(false);
  });

  it('V5 精确沿用官方投影，保留所有旧默认值和媒体，不泄漏接口字段', async () => {
    const request = await start();
    const full = parseCatalog(await (await request(query(6))).text());
    const legacy = parseCatalog(await (await request(query(5))).text());
    expect(legacy.modelRegistry).toEqual(projectRegistryV5(full.modelRegistry!));
    expect(legacy.modelRegistry?.schemaVersion).toBe(5);
    expect(legacy.modelRegistry).not.toHaveProperty('interfaceProfiles');
    for (const entry of legacy.modelRegistry!.models) {
      expect(entry).not.toHaveProperty('nativeApis');
      for (const route of entry.routes) {
        expect(route).not.toHaveProperty('interfaces');
        expect(route).not.toHaveProperty('preferredInterfaces');
      }
    }
    expect(legacy.providers).toEqual(full.providers);
  });

  it.each([5, 6])('V%s 仅在单一 local=1 声明时下发 GGUF；Ollama 与推荐不变', async version => {
    const request = await start();
    const full = parseCatalog(await (await request(query(version))).text());
    expect(full.modelRegistry!.localModels!.models.some(model => model.llamacpp?.length)).toBe(true);
    for (const local of ['', '0', 'future', '1&registryLocalRuntimes=1']) {
      const response = await request(query(version, local));
      expect(response.status).toBe(200);
      const reduced = parseCatalog(await response.text());
      expect(reduced.modelRegistry!.localModels!.models.every(model => model.llamacpp === undefined)).toBe(true);
      expect(reduced.modelRegistry!.localModels!.models).toEqual(full.modelRegistry!.localModels!.models.map(({ llamacpp: _value, ...model }) => model));
      expect(reduced.modelRegistry!.localModels!.featuredIds).toEqual(full.modelRegistry!.localModels!.featuredIds);
      expect(reduced.modelRegistry!.updatedAt).toBe(full.modelRegistry!.updatedAt);
    }
  });

  it('缺省、未知或重复 media 声明保持历史原始快照，不能用当前 revision 冒充冻结响应', async () => {
    const request = await start();
    const response = await request();
    const frozen = await response.text();
    const catalog = parseCatalog(frozen);
    expect(catalog.modelRegistry).toMatchObject({ schemaVersion: 4, updatedAt: '2026-09-08T07:58:08.918Z' });
    expect(catalog.modelRegistry!.models).toHaveLength(88);
    for (const suffix of ['?registrySchemaVersion=5', '?registrySchemaVersion=6&registryMedia=0', '?registrySchemaVersion=6&registryMedia=future',
      '?registrySchemaVersion=6&registryMedia=1&registryMedia=1', '?registrySchemaVersion=6&registryLocalRuntimes=1',
      '?registrySchemaVersion=4&registryMedia=1&registryLocalRuntimes=1']) {
      const item = await request(suffix);
      expect(item.status).toBe(200);
      expect(item.headers.get('etag')).toBe(response.headers.get('etag'));
      expect(await item.text()).toBe(frozen);
    }
    const newer = structuredClone(PUBLIC_CATALOG);
    newer.modelRegistry.updatedAt = '2026-11-03T00:00:00.000Z';
    const next = await start(newer);
    expect(await (await next()).text()).toBe(frozen);
  });

  it('ETag 按实际表示生成，条件 GET/HEAD 不串版本与能力缓存', async () => {
    const request = await start();
    const urls = [query(5), query(6), query(5, '0'), query(6, '0'), ''];
    const tags = new Set<string>();
    for (const url of urls) {
      const response = await request(url);
      const etag = response.headers.get('etag')!;
      tags.add(etag);
      await response.text();
      const head = await request(url, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers.get('etag')).toBe(etag);
      expect(head.headers.get('content-length')).toBe(response.headers.get('content-length'));
      expect(await head.text()).toBe('');
      for (const value of [etag, `"other", W/${etag}`, '*']) {
        const cached = await request(url, { headers: { 'If-None-Match': value } });
        expect(cached.status).toBe(304);
        expect(cached.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
        expect(await cached.text()).toBe('');
      }
    }
    expect(tags.size).toBe(5);
    const wrongVersion = await request(query(6), { headers: { 'If-None-Match': [...tags][0]! } });
    expect(wrongVersion.status).toBe(200);
    await wrongVersion.text();
  });

  it('相同静态数据跨实例 ETag 稳定，不依赖 Cookie、Authorization 或无关 region', async () => {
    const first = await start();
    const second = await start();
    const a = await first(query(6));
    const b = await second(query(6) + '&region=global', { headers: { Authorization: 'Bearer synthetic-unused', Cookie: 'session=synthetic-unused' } });
    expect(a.headers.get('etag')).toBe(b.headers.get('etag'));
    expect(await a.text()).toBe(await b.text());
    expect(b.headers.has('set-cookie')).toBe(false);
  });

  it.each(['1', '2', '3', '7', '', '6&registrySchemaVersion=5'])('不支持或含混的 schema=%s 显式失败且不缓存', async version => {
    const request = await start();
    const response = await request(`?registrySchemaVersion=${version}&registryMedia=1`);
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: { code: 'UNSUPPORTED_REGISTRY_SCHEMA' } });
  });

  it('写方法返回 405，账户路由仍由宿主处理', async () => {
    const request = await start();
    const response = await request(query(6), { method: 'POST' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
    expect(await response.json()).toEqual({ error: { code: 'METHOD_NOT_ALLOWED' } });
    const account = await fetch(response.url.replace(PUBLIC_CATALOG_PATH, '/api/model-access/models').replace('registrySchemaVersion=6', 'schemaVersion=5'));
    expect(account.status).toBe(401);
    expect(await account.json()).toEqual({ error: { code: 'ACCOUNT_AUTH_REQUIRED' } });
  });
});

describe('目录发布前校验', () => {
  it('跨域 profile 与悬空引用拒绝整个候选，不影响已构建的快照', () => {
    const good = prepareCatalogs();
    const before = good.get('6:true')!.body;
    const input = structuredClone(PUBLIC_CATALOG) as unknown as Catalog;
    input.modelRegistry!.interfaceProfiles![0]!.inputBaseUrls = ['https://different-origin.invalid'];
    expect(() => prepareCatalogs(input)).toThrow(/origin/);
    const broken = structuredClone(PUBLIC_CATALOG) as unknown as Catalog;
    broken.modelRegistry!.models[0]!.routes[0]!.interfaces = [{ profileId: 'missing-profile' }];
    expect(() => prepareCatalogs(broken)).toThrow(/reference/);
    expect(good.get('6:true')!.body).toBe(before);
  });

  it('V5 不能作为 V6 正本，所有交付变体都能通过原 registry 校验', () => {
    const wrong = structuredClone(PUBLIC_CATALOG);
    const parsed = parseCatalog(wrong);
    parsed.modelRegistry = projectRegistryV5(parsed.modelRegistry!);
    expect(() => prepareCatalogs(parsed)).toThrow(/V6/);
    for (const variant of prepareCatalogs().values()) {
      expect(parseModelRegistry(JSON.parse(variant.body).modelRegistry).ok).toBe(true);
    }
  });
});
