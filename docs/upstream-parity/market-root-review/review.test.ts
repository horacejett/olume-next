import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readConfig } from '../../../apps/account-service/src/config.ts';
import { createNewApiAdapter } from '../../../apps/account-service/src/new-api.ts';
import { runBootstrapOperation } from '../../../apps/account-service/src/account-bootstrap.ts';
import { createCloudRuntime } from '../../../services/runtime.ts';
import { createMarketModel } from '../../../services/plugin-market/model.ts';
import { runFullBackup } from '../../../scripts/full-backup.mjs';
const execute = promisify(execFile);
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const cleanup: Array<() => Promise<unknown>> = [];
let output: string;
let release: string;
beforeAll(async () => {
  output = await fs.realpath(await fs.mkdtemp('/tmp/olume-a-review-'));
  release = path.join(output, 'release');
  await execute(process.execPath, ['scripts/build-release.mjs', release], { cwd: repository, timeout: 30000 });
}, 35000);
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
afterAll(async () => { if (output) await fs.rm(output, { recursive: true, force: true }); });
async function fixture(publicUrl: string) {
  const root = await fs.realpath(await fs.mkdtemp('/tmp/olume-a-config-'));
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  const configFile = path.join(root, 'account.env');
  const key = path.join(root, 'backup.key');
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: publicUrl, OLUME_ACCOUNT_DATA_DIR: data,
    OLUME_ACCOUNT_REGION: 'cn', OLUME_GATEWAY_MODE: 'disabled',
    OLUME_ACCOUNT_SIGNING_KEY: '11'.repeat(32), OLUME_ACCOUNT_STORAGE_KEY: '22'.repeat(32),
  };
  await fs.writeFile(configFile, Object.entries(env).map(([k,v]) => k + '=' + JSON.stringify(v)).join('\n'), { mode: 0o600 });
  await fs.writeFile(key, '33'.repeat(32), { mode: 0o600 });
  await runBootstrapOperation(['bootstrap-account', configFile], Readable.from([JSON.stringify({
    login: 'synthetic.local', password: 'SYNTHETIC review password 2026', displayName: '合成配置检查',
  })]));
  const config = readConfig(env);
  const gateway = createNewApiAdapter({ region: config.region, tokenNamespace: config.tokenNamespace });
  const openRuntime = async (pluginMarket: boolean) => {
    const runtime = await createCloudRuntime({ config, gateway, pluginMarket, drainTimeoutMs: 100 });
    cleanup.push(() => runtime.close());
    return runtime;
  };
  return { root, data, configFile, key, config, openRuntime };
}
test.each(['https://market.example.test', 'https://market.example.test/', 'https://MARKET.example.test:443'])('配置接受 %s 时，同一市场状态应能完成冷备', async publicUrl => {
  const f = await fixture(publicUrl);
  // 使用正式状态存储写入有效的空市场，避免手工拼接快照格式。
  const model = createMarketModel({ dataDir: path.join(f.data, 'plugin-market'),
    authority: f.config.publicUrl, publicBaseUrl: f.config.publicUrl, region: 'cn',
    authenticate: async () => { throw new Error('合成快照不进行登录'); },
    readAccountProfile: async () => { throw new Error('合成快照不读取账户'); }, readSubject: () => '',
  });
  try { model.store.transaction(() => undefined); } finally { await model.close(); }
  const runtime = await f.openRuntime(true);
  await runtime.close();
  const backup = path.join(f.root, 'backup');
  await expect(runFullBackup(['create', '--release', release, '--config', f.configFile, '--key-file', f.key, '--output', backup])).resolves.toMatchObject({ status: 'ok' });
  const verified = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify', '--backup', backup, '--key-file', f.key]);
  expect(JSON.parse(verified.stdout)).toMatchObject({ status: 'ok' });
});
test('既有回环 localhost 配置在启用市场后继续启动', async () => {
  const f = await fixture('http://localhost:8787');
  const baseline = await f.openRuntime(false);
  await baseline.close();
  const market = await f.openRuntime(true);
  await market.close();
});
test('市场启动遇到遗留 socket 时保留障碍并释放本次已取得的所有锁', async () => {
  const f = await fixture('https://market.example.test');
  const baseline = await f.openRuntime(false);
  await baseline.close();
  const marketDir = path.join(f.data, 'plugin-market');
  await fs.mkdir(marketDir, { mode: 0o700 });
  const socket = path.join(marketDir, 'review.sock');
  await fs.writeFile(socket, 'SYNTHETIC stale socket');
  await expect(f.openRuntime(true)).rejects.toThrow();
  expect(await fs.readFile(socket, 'utf8')).toBe('SYNTHETIC stale socket');
  for (const name of ['service.lock', 'companions/.writer.lock', 'companions/objects/.writer.lock', 'plugin-market/.writer.lock'])
    await expect(fs.access(path.join(f.data, name))).rejects.toMatchObject({ code: 'ENOENT' });
  await fs.unlink(socket);
  const restarted = await f.openRuntime(true);
  await restarted.close();
});

test('独立发布包保留审核入口、摘要和许可证，并通过真实本机socket列出待审', async () => {
  const f = await fixture('https://market.example.test');
  const runtime = await f.openRuntime(true);
  interface ReleaseManifest {
    sourceCommit: string;
    sourceDirty: boolean;
    nodeMajor: number;
    files: Record<string, string>;
    dependencies: Array<{ name: string; version: string; licenseFiles: string[] }>;
  }
  const manifest: ReleaseManifest = JSON.parse(await fs.readFile(path.join(release, 'release.json'), 'utf8'));
  expect(manifest.nodeMajor).toBe(22);
  expect(await fs.readFile(path.join(release, 'market-review.mjs'), 'utf8')).toBe('import "./apps/account-service/src/market-review-cli.mjs";\n');
  for (const name of ['market-review.mjs', 'apps/account-service/src/market-review-cli.mjs', 'full-backup.mjs']) {
    const hash = createHash('sha256').update(await fs.readFile(path.join(release, name))).digest('hex');
    expect(hash).toBe(manifest.files[name]);
  }
  for (const name of ['jszip', 'gray-matter', 'zod']) {
    const dependency = manifest.dependencies.find(row => row.name === name);
    expect(dependency?.licenseFiles.length).toBeGreaterThan(0);
  }
  const result = await execute(process.execPath, [path.join(release, 'market-review.mjs'), path.join(f.data, 'plugin-market')], { timeout: 10000 });
  expect(JSON.parse(result.stdout)).toEqual({ releases: [], nextCursor: null });
  await runtime.close();
});
