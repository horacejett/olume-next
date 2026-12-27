import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 仅执行显式传入的本地候选 bundle；合成数据、禁用网关，不读取任何实际环境文件。
const bundle = process.argv[2];
if (!bundle || !path.isAbsolute(bundle)) throw new Error('请提供候选 cloud-server bundle 的绝对路径');
const directory = await mkdtemp(path.join(tmpdir(), 'olume-public-catalog-native-'));
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const address = reservation.address();
assert(address && typeof address !== 'string');
const port = address.port;
await new Promise(resolve => reservation.close(resolve));
const base = `http://127.0.0.1:${port}`;
const endpoint = `${base}/api/model-catalog/catalog`;
let child;

const latest = endpoint + '?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1' +
  '&registryRecommendedAgents=1&registryModelIdentity=1&registryClaude56=1';
async function start(mode) {
  child = spawn(process.execPath, [bundle], {
    cwd: path.dirname(bundle), stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      OLUME_ACCOUNT_PUBLIC_URL: base,
      OLUME_ACCOUNT_HOST: '127.0.0.1',
      OLUME_ACCOUNT_PORT: String(port),
      OLUME_ACCOUNT_DATA_DIR: directory,
      OLUME_ACCOUNT_REGION: 'cn',
      OLUME_ACCOUNT_SIGNING_KEY: '11'.repeat(32),
      OLUME_ACCOUNT_STORAGE_KEY: '22'.repeat(32),
      OLUME_GATEWAY_MODE: 'disabled',
      OLUME_PUBLIC_CATALOG_V206: mode,
    },
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => done(new Error('合成服务启动超时')), 10_000);
    const done = error => {
      clearTimeout(timeout);
      child.off('exit', failed);
      child.off('error', done);
      child.stdout.off('data', ready);
      if (error) reject(error); else resolve();
    };
    const failed = () => done(new Error('合成服务启动失败'));
    const ready = chunk => { if (chunk.toString().includes('云服务已启动')) done(); };
    child.once('exit', failed);
    child.once('error', done);
    child.stdout.on('data', ready);
    child.stderr.resume();
  });
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
  child.kill('SIGTERM');
  const [code, signal] = await exited;
  clearTimeout(timeout);
  assert.equal(signal, null, '服务必须优雅退出');
  assert.equal(code, 0);
}
const request = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
try {
  await start();
  const v6 = await request(`${endpoint}?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1`);
  assert.equal(v6.status, 200);
  const etag = v6.headers.get('etag');
  const catalog = await v6.json();
  assert.equal(catalog.modelRegistry.schemaVersion, 6);
  assert.equal(catalog.modelRegistry.models.length, 143);
  assert.equal(catalog.modelRegistry.interfaceProfiles.length, 67);
  const current = await request(latest, { headers: { 'If-None-Match': etag } });
  assert.equal(current.status, 200);
  const currentEtag = current.headers.get('etag');
  const currentData = await current.json();
  assert.equal(currentData.modelRegistry.models.length, 515);
  assert.equal(currentData.modelRegistry.recommendedAgents.length, 74);
  assert.equal(currentData.presets.length, 44);
  const v5 = await request(`${endpoint}?registrySchemaVersion=5&registryMedia=1&registryLocalRuntimes=1`);
  assert.equal(v5.status, 200);
  const old = await v5.json();
  assert.equal(old.modelRegistry.schemaVersion, 5);
  assert.equal(old.modelRegistry.interfaceProfiles, undefined);
  assert.equal(old.modelRegistry.models.length, 143);
  for (const entry of old.modelRegistry.models) {
    assert.equal(entry.nativeApis, undefined);
    for (const route of entry.routes) {
      assert.equal(route.interfaces, undefined);
      assert.equal(route.preferredInterfaces, undefined);
    }
  }
  const restricted = await request(`${endpoint}?registrySchemaVersion=6&registryMedia=1`);
  assert.equal(restricted.status, 200);
  assert((await restricted.json()).modelRegistry.localModels.models.every(model => model.llamacpp === undefined));
  const frozen = await request(endpoint);
  assert.equal((await frozen.json()).modelRegistry.updatedAt, '2026-09-08T07:58:08.918Z');
  for (const route of ['/api/model-access/models?schemaVersion=5', '/api/model-access/credentials']) {
    const account = await request(base + route);
    assert.equal(account.status, 401, '公共目录不能绕过账户鉴权');
    await account.text();
  }
  const health = await request(base + '/healthz');
  assert.equal(health.status, 200);
  await health.text();
  await stop();
  await start();
  const restored = await request(`${endpoint}?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1`);
  assert.equal(restored.status, 200);
  assert.equal(restored.headers.get('etag'), etag);
  assert.deepEqual(await restored.json(), catalog);
  const cached = await request(`${endpoint}?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1`, { headers: { 'If-None-Match': etag } });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
  const recent = await request(latest, { headers: { 'If-None-Match': currentEtag } });
  assert.equal(recent.status, 304);
  await stop();
  await start('rollback');
  const rollback = await request(latest, { headers: { 'If-None-Match': currentEtag } });
  assert.equal(rollback.status, 200);
  const previous = await rollback.json();
  assert(Date.parse(previous.modelRegistry.updatedAt) > Date.parse(currentData.modelRegistry.updatedAt));
  previous.modelRegistry.updatedAt = catalog.modelRegistry.updatedAt;
  assert.deepEqual(previous, catalog);
  const oldClient = await request(v6.url, { headers: { 'If-None-Match': etag } });
  assert.equal(oldClient.status, 304);
  await stop();
  await start('0');
  const disabled = await request(latest, { headers: { 'If-None-Match': etag } });
  assert.equal(disabled.status, 304);
  console.info(JSON.stringify({ v206Models: 515, rollback: true, disabled: true, status: 'passed', entry: 'services/server.ts', schemas: [5, 6], models: 143,
    interfaceProfiles: 67, mediaAndLocalRuntimeQueries: true, accountStillProtected: true, coldRestart: true, etag304: true }));
} finally {
  try { await stop(); } finally { await rm(directory, { recursive: true, force: true }); }
}
