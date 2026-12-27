import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { prepareCatalogs, prepareV206Catalog } from './catalog.ts';
import { PUBLIC_CATALOG_PATH } from './index.ts';

const builder = fileURLToPath(new URL('../../scripts/build-public-catalog.mjs', import.meta.url));
const previous = '?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1';
const current = previous + '&registryRecommendedAgents=1&registryClaude56=1&registryModelIdentity=1';
const variants = prepareCatalogs();
const old = variants.get('6:true')!;
let temporary: string;
let release: string;

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'olume-public-catalog-'));
  release = join(temporary, 'release');
  execFileSync(process.execPath, [builder, release]);
});
afterAll(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true });
});

it.each(['1', '0', 'rollback'])('独立产物仅按能力交付公共目录，模式 %s', async mode => {
  const files = await readdir(release);
  const child = spawn(process.execPath, ['public-catalog.mjs'], {
    cwd: release,
    env: { OLUME_PUBLIC_CATALOG_PORT: '0', OLUME_PUBLIC_CATALOG_V206: mode },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  try {
    const [message] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(3000) });
    const base = String(message).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    expect(base).toBeTruthy();
    const get = (path: string, options?: RequestInit) =>
      fetch(base + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(2000) });
    const expected = mode === '0' ? old : prepareV206Catalog(old, mode)!;
    const url = PUBLIC_CATALOG_PATH + current;
    const headers = { 'If-None-Match': old.etag };
    const response = await get(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe(expected.etag);
    expect(await response.text()).toBe(expected.body);
    const head = await get(url, { method: 'HEAD', headers });
    expect(head.status).toBe(mode === '0' ? 304 : 200);
    expect(head.headers.get('etag')).toBe(expected.etag);
    expect((await get(url, { headers: { 'If-None-Match': expected.etag } })).status).toBe(304);
    // 原 V4，加上 V5 / V6 各两种本地运行时能力，需保留所有旧正文和 ETag。
    for (const [variant, frozen] of variants) {
      const [schema, local] = variant.split(':');
      const query = schema === 'legacy' ? '?registrySchemaVersion=4'
        : `?registrySchemaVersion=${schema}&registryMedia=1&registryLocalRuntimes=${local === 'true' ? 1 : 0}`;
      const legacy = await get(PUBLIC_CATALOG_PATH + query);
      expect(legacy.status).toBe(200);
      expect(legacy.headers.get('etag')).toBe(frozen.etag);
      expect(await legacy.text()).toBe(frozen.body);
    }
    expect((await get(PUBLIC_CATALOG_PATH + previous, { headers })).status).toBe(304);
    expect((await get(url + '&registryModelIdentity=1', { headers })).status).toBe(304);
    expect((await get(url + '&registrySchemaVersion=6')).status).toBe(400);
    expect((await get(url, { method: 'POST' })).status).toBe(405);
    for (const path of ['/api/model-access/models?schemaVersion=5', '/gateway/v1/responses', '/login']) {
      expect((await get(path)).status).toBe(404);
    }
  } finally {
    child.kill('SIGTERM');
    expect(await exit).toEqual([0, null]);
  }
  expect(await readdir(release)).toEqual(files);
});

it('拒绝未知发布模式，禁止静默切换目录', () => {
  expect(() => execFileSync(process.execPath, ['public-catalog.mjs'], {
    cwd: release, env: { OLUME_PUBLIC_CATALOG_PORT: '0', OLUME_PUBLIC_CATALOG_V206: 'invalid' },
    stdio: 'pipe', timeout: 3000,
  })).toThrow(/公共模型目录端口或发布模式无效/);
});
