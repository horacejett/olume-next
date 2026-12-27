import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify, parseEnv } from 'node:util';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import { runIdentityKeyOperation } from './device-link/identity-keys/operations.ts';
import { runOperation } from '../apps/account-service/src/operations.ts';
import { runFullBackup } from '../scripts/full-backup.mjs';
import { runBootstrapOperation } from '../apps/account-service/src/account-bootstrap.ts';
import { runAccountLifecycleOperation } from '../apps/account-service/src/account-lifecycle.ts';
import { readConfig } from '../apps/account-service/src/config.ts';
import { sealState, unsealState } from '../apps/account-service/src/store.ts';
import { createNewApiAdapter } from '../apps/account-service/src/new-api.ts';
import { digest } from '../apps/account-service/src/sessions.ts';
import { CindyAuthClient } from '../packages/auth-client/src/index.ts';
import { createCloudRuntime } from './runtime.ts';
import { createBotAuthClient } from './bot-auth-bridge.ts';
import { botOwnerKey } from './bot-owner-key.ts';
import { createBotWorker, createScopedBotWorkerAuthorization } from './bot-worker.ts';
import { migrateBotStorage } from './companion-cloud/storage-migration.ts';
import { openCompanionSqliteStore } from './companion-cloud/sqlite-store.ts';
import { syntheticSpeechConfiguration } from './speech-configuration.fixture.ts';
import { createServer } from 'node:http';
import { preparePluginMarketRecovery, verifyPluginMarketRecovery } from './plugin-market/deployment-smoke.mjs';
import { createMarketModel } from './plugin-market/model.ts';
import { prepareSkillHubRecovery, verifySkillHubRecovery } from '../apps/account-service/scripts/deployment-skillhub-smoke.mjs';

const execute = promisify(execFile);
const repository = fileURLToPath(new URL('../', import.meta.url));
const script = path.join(repository, 'scripts/full-backup.mjs');
const cleanups: Array<() => Promise<unknown>> = [];
const credentials = { login: 'synthetic.local', password: 'SYNTHETIC cold restore password 2026', displayName: '恢复测试身份' };
let releaseRoot: string;
let release: string;
beforeAll(async () => {
  releaseRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-cold-release-'));
  release = path.join(releaseRoot, 'release');
  await execute(process.execPath, ['scripts/build-release.mjs', release], { cwd: repository, timeout: 30000 });
}, 35000);
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) await close();
});
afterAll(async () => { if (releaseRoot) await fs.rm(releaseRoot, { recursive: true, force: true }); });

async function serve(env: NodeJS.ProcessEnv, pluginMarket = false, skillHub = false, bridgeKey?: string) {
  const config = readConfig(env);
  const runtime = await createCloudRuntime({ config, pluginMarket, skillHub,
    botAuthBridge: bridgeKey ? { key: bridgeKey, port: 0 } : undefined,
    drainTimeoutMs: 100, gateway: createNewApiAdapter({
    baseUrl: config.gatewayUrl, region: config.region, tokenNamespace: config.tokenNamespace,
  }) });
  cleanups.push(() => runtime.close());
  runtime.server.listen(pluginMarket || skillHub ? Number(new URL(config.publicUrl).port) : 0, '127.0.0.1');
  await once(runtime.server, 'listening');
  const address = runtime.server.address();
  if (!address || typeof address === 'string') throw new Error('合成监听失败');
  const base = `http://127.0.0.1:${address.port}`;
  const http = (route: string, init?: RequestInit) => fetch(base + route, { ...init, signal: AbortSignal.timeout(5000) });
  const request = (route: string, token: string, body?: unknown) => http(route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function login() {
    const client = new CindyAuthClient({ baseUrl: config.publicUrl, region: config.region, clientType: 'desktop', deviceId: 'cold-desktop',
      fetch(input, init) { const url = new URL(input); return http(url.pathname + url.search, init); } });
    const verifier = 'v'.repeat(64);
    const pageUrl = new URL(client.buildAuthorizeUrl({ kind: 'account', providerOrConnectionId: 'olume',
      redirectUri: 'http://127.0.0.1:49152/auth/callback', codeChallenge: digest(verifier), state: 'cold-restore' }));
    const page = await http(pageUrl.pathname + pageUrl.search);
    const html = await page.text();
    const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1];
    const submitted = await http('/api/auth/account/submit', { method: 'POST', redirect: 'manual', headers: {
      Origin: config.publicUrl, Cookie: page.headers.get('set-cookie')!.split(';')[0],
      'Content-Type': 'application/x-www-form-urlencoded',
    }, body: new URLSearchParams({ method: 'password', authorization: field('authorization'), csrf: field('csrf'),
      username: credentials.login, password: credentials.password }) });
    expect(submitted.status).toBe(303);
    await submitted.body?.cancel();
    const callback = new URL(submitted.headers.get('location')!);
    const tokens = await client.exchangeAuthorizationCode(callback.searchParams.get('code')!, verifier);
    if (!('accessToken' in tokens)) throw new Error('合成个人账户不应选择组织');
    return tokens;
  }
  return { runtime, http, request, login, base };
}

async function fixture(pluginMarket = false, publicUrl?: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(pluginMarket ? '/tmp' : os.tmpdir(), 'olume-cold-backup-')));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'source');
  const config = path.join(root, 'account.env');
  const key = path.join(root, 'backup.key');
  const backup = path.join(root, 'backup');
  const target = path.join(root, 'restored');
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: publicUrl ?? 'http://127.0.0.1:8787', OLUME_ACCOUNT_DATA_DIR: data,
    OLUME_ACCOUNT_REGION: 'cn', OLUME_GATEWAY_MODE: 'disabled',
    OLUME_ACCOUNT_SIGNING_KEY: '11'.repeat(32), OLUME_ACCOUNT_STORAGE_KEY: '22'.repeat(32),
  };
  if (pluginMarket && !publicUrl) {
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('合成端口未就绪');
    env.OLUME_ACCOUNT_PUBLIC_URL = `http://127.0.0.1:${address.port}`;
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  }
  await fs.writeFile(config, Object.entries(env).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n'), { mode: 0o600 });
  await fs.writeFile(key, '33'.repeat(32) + '\n', { mode: 0o600 });
  await runBootstrapOperation(['bootstrap-account', config], Readable.from([JSON.stringify(credentials)]));
  const server = await serve(env);
  await server.runtime.close();
  const create = (output = backup) => runFullBackup(['create', '--release', release, '--config', config, '--key-file', key, '--output', output]);
  const verify = () => runFullBackup(['verify', '--backup', backup, '--key-file', key]);
  const restore = () => runFullBackup(['restore', '--release', release, '--backup', backup, '--key-file', key, '--target', target]);
  return { root, data, config, key, backup, target, env, create, verify, restore };
}
async function missing(filename: string) { await expect(fs.access(filename)).rejects.toMatchObject({ code: 'ENOENT' }); }
async function sourceUnlocked(data: string) {
  for (const name of ['service.lock', 'companions/.writer.lock', 'companions/objects/.writer.lock', 'plugin-market/.writer.lock', 'skillhub/.writer.lock']) await missing(path.join(data, name));
}

// 复用独立 BOT 授权桥和实际账户登录。仅临时回环端口协商本机停用保护。
async function serveProtectedBot(env: NodeJS.ProcessEnv, storage: 'json' | 'sqlite') {
  const key = Buffer.alloc(32, 27).toString('base64url');
  const account = await serve(env, false, false, key);
  const bridge = account.runtime.botAuthServer?.address();
  if (!bridge || typeof bridge === 'string') throw Error('授权桥未开始监听');
  const config = readConfig(env);
  const worker = await createBotWorker({
    port: 0, region: config.region, publicBaseUrl: config.publicUrl,
    dataDirectory: await fs.realpath(path.join(config.dataDirectory, 'companions')),
    authorization: createScopedBotWorkerAuthorization(createBotAuthClient({ key, port: bridge.port }), botOwnerKey),
    storageEngine: storage === 'sqlite' ? 'sqlite' : undefined,
    companionInstallRetirement: true,
  });
  cleanups.push(() => worker.close());
  const address = worker.server.address();
  if (!address || typeof address === 'string') throw Error('BOT 未开始监听');
  const request = (token: string, route: string, method = 'GET', body?: unknown, actor?: string) =>
    fetch('http://127.0.0.1:' + address.port + '/v1' + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        ...(actor ? { 'X-Chat-Actor': actor } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { request, login: account.login, close: async () => { await worker.close(); await account.runtime.close(); } };
}

test.each(['json', 'sqlite'] as const)('BOT %s 加密冷恢复后，旧会话和旧回执均不能给待定停用续签', async storage => {
  const f = await fixture();
  const dir = path.join(f.data, 'companions');
  if (storage === 'sqlite') {
    const source = await serve(f.env);
    const tokens = await source.login();
    expect((await source.request('/v1/me', tokens.accessToken)).status).toBe(200);
    await source.runtime.close();
    migrateBotStorage('import', dir);
  }
  const before = await serveProtectedBot(f.env, storage);
  const old = (await before.login()).accessToken;
  const me = await (await before.request(old, '/me')).json();
  expect(me.capabilities.companionInstallRetirementVersion).toBe(1);
  const home = me.deviceId;
  expect(home).toBe('cold-desktop');
  const create = { operationId: 'create', kind: 'bot', externalId: 'local', name: '合成伙伴' };
  const { id } = await (await before.request(old, '/actors', 'POST', create)).json();
  const route = '/actors/' + id;
  const claim = (revision: number) => ({
    operationId: 'cinstall:' + id + ':A:' + revision, key: 'companion.install.v1', expectedRevision: revision,
    value: { deviceId: home, installationId: 'A' },
  });
  const key = 'companion.deleted.v2:' + id;
  const guard = (revision: number) => ({ expectedInstallationId: 'A', expectedInstallRevision: revision });
  const mark = { operationId: key, key, expectedRevision: 0, value: { actorId: id, disposition: 'keep_project' } };
  const disable = { disabled: true, homeDeviceId: null, expectedHomeDeviceId: home, deleteDisposition: 'keep_project' };
  expect((await before.request(old, route, 'PATCH', { homeDeviceId: home, expectedHomeDeviceId: null })).status).toBe(200);
  expect((await before.request(old, '/preferences', 'POST', claim(0), id)).status).toBe(200);
  expect((await before.request(old, '/preferences', 'POST', { ...mark, ...guard(1) })).status).toBe(200);
  await before.close();

  await f.create();
  await f.verify();
  expect((await f.restore()).sessionsRevoked).toBe(true);
  const restored = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  const after = await serveProtectedBot(restored, storage);
  expect((await after.request(old, route, 'PATCH', { ...disable, ...guard(1) })).status).toBe(401);
  const fresh = (await after.login()).accessToken;
  const { request } = after;
  const pending = () => request(fresh, '/preferences?key=' + key).then(response => response.json());
  expect(await (await request(fresh, '/actors', 'POST', create)).json())
    .toMatchObject({ id, disabled: false, homeDeviceId: home });
  expect(await (await request(fresh, '/preferences', 'POST', claim(0), id)).json())
    .toMatchObject({ error: { code: 'REVISION_CONFLICT', details: { revision: 1 } } });
  expect((await request(fresh, '/preferences', 'POST', { ...mark, ...guard(1) })).status).toBe(409);
  expect((await request(fresh, route, 'PATCH', { ...disable, ...guard(1) })).status).toBe(409);
  expect(await pending()).toEqual([{ key, value: mark.value, revision: 1 }]);

  // 只有显式接管和新版本的两步写可完成。旧认领不能撤掉新标记，旧注册也不能复活伙伴。
  expect((await request(fresh, route, 'PATCH', { homeDeviceId: home, expectedHomeDeviceId: home })).status).toBe(200);
  expect(await pending()).toEqual([]);
  expect(await (await request(fresh, '/preferences', 'POST', claim(1), id)).json()).toEqual({
    key: claim(1).key, value: claim(1).value, revision: 2,
  });
  expect((await request(fresh, '/preferences', 'POST', { ...mark, ...guard(2) })).status).toBe(200);
  expect((await request(fresh, '/preferences', 'POST', claim(0), id)).status).toBe(409);
  expect(await (await request(fresh, route, 'PATCH', { ...disable, ...guard(2) })).json())
    .toMatchObject({ id, disabled: true, homeDeviceId: null, deleteDisposition: 'keep_project' });
  expect(await (await request(fresh, '/actors', 'POST', create)).json()).toMatchObject({ error: { code: 'ACTOR_DISABLED' } });
  await after.close();
}, 30_000);

test('BOT SQLite 随同版加密冷备恢复，未收口的事务日志拒绝发布快照', async () => {
  const f = await fixture();
  const active = await serve(f.env);
  const tokens = await active.login();
  expect((await active.request('/v1/me', tokens.accessToken)).status).toBe(200);
  await active.runtime.close();
  const dir = path.join(f.data, 'companions');
  migrateBotStorage('import', dir);
  const readDatabase = (filename: string) => {
    const database = openCompanionSqliteStore(filename);
    try { return database.snapshot(); }
    finally { database.close(); }
  };
  const expected = readDatabase(path.join(dir, 'state.sqlite'));
  await f.create();
  const verified = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify',
    '--backup', f.backup, '--key-file', f.key], { timeout: 15_000 });
  expect(JSON.parse(verified.stdout)).toMatchObject({ status: 'ok' });
  await f.restore();
  expect(readDatabase(path.join(f.target, 'data/companions/state.sqlite'))).toEqual(expected);
  await fs.writeFile(path.join(dir, 'state.sqlite-journal'), 'synthetic interrupted write', { mode: 0o600 });
  await expect(f.create(path.join(f.root, 'unfinished-bot-transaction'))).rejects.toThrow('BOT_DATABASE_NOT_COLD');
  await sourceUnlocked(f.data);
}, 20_000);

test('SkillHub 全冷备恢复批准版本和真实字节，拒绝缺对象、未知文件和活跃写锁', async () => {
  const f = await fixture(true);
  const active = await serve(f.env, false, true);
  const token = await active.login();
  const saved = await prepareSkillHubRecovery({ fetch, request: active.request, origin: active.base,
    token: token.accessToken, dataDir: path.join(f.data, 'skillhub'), releaseDir: release });
  await active.runtime.close();
  const temporary = 'state.json.00000000-0000-0000-0000-000000000000.tmp';
  await fs.writeFile(path.join(f.data, 'skillhub', temporary), 'SYNTHETIC temporary');
  await fs.writeFile(path.join(f.data, 'skillhub/review.sock'), 'SYNTHETIC stale socket');
  await f.create();
  const checked = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify',
    '--backup', f.backup, '--key-file', f.key], { timeout: 15000 });
  expect(JSON.parse(checked.stdout)).toMatchObject({ status: 'ok' });
  await f.restore();
  for (const name of [temporary, 'review.sock', '.writer.lock']) await missing(path.join(f.target, 'data/skillhub', name));
  const recoveredEnv = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  const recovered = await serve(recoveredEnv, false, true);
  expect((await recovered.request('/api/me', token.accessToken)).status).toBe(401);
  const renewed = await recovered.login();
  await verifySkillHubRecovery({ saved, fetch, request: recovered.request, origin: recovered.base, token: renewed.accessToken });
  await recovered.runtime.close();
  const object = path.join(f.data, 'skillhub/objects', saved.uploadId + '.zip');
  const bytes = await fs.readFile(object);
  await fs.rm(object);
  await expect(f.create(path.join(f.root, 'missing-skill-object'))).rejects.toThrow('SKILLHUB_BACKUP_OBJECT_MISSING');
  await sourceUnlocked(f.data);
  await fs.writeFile(object, Buffer.alloc(bytes.length));
  await expect(f.create(path.join(f.root, 'bad-skill-object'))).rejects.toThrow('SKILLHUB_BACKUP_OBJECT_MISMATCH');
  await sourceUnlocked(f.data);
  await fs.writeFile(object, bytes);
  const orphan = path.join(f.data, 'skillhub/objects/orphan.zip');
  await fs.writeFile(orphan, bytes);
  await expect(f.create(path.join(f.root, 'orphan-skill-object'))).rejects.toThrow('INVALID_SKILLHUB_BACKUP_PATHS');
  await fs.rm(orphan);
  const lock = path.join(f.data, 'skillhub/.writer.lock');
  await fs.writeFile(lock, 'SYNTHETIC other writer');
  await expect(f.create(path.join(f.root, 'locked-skillhub'))).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(lock, 'utf8')).toBe('SYNTHETIC other writer');
  await fs.rm(lock);
  await sourceUnlocked(f.data);
}, 25000);

test('完整冷备使用实际审核CLI保留市场回执和对象，排除临时socket，缺字节或市场锁时拒绝', async () => {
  const f = await fixture(true);
  const active = await serve(f.env, true);
  const token = await active.login();
  const saved = await preparePluginMarketRecovery({ fetch, request: active.request, origin: active.base,
    token: token.accessToken, dataDir: path.join(f.data, 'plugin-market'), releaseDir: release });
  await active.runtime.close();
  await fs.writeFile(path.join(f.data, 'plugin-market/stale.tmp'), 'SYNTHETIC temporary');
  await fs.writeFile(path.join(f.data, 'plugin-market/review.sock'), 'SYNTHETIC stale socket marker');
  await f.create();
  // 实际搬离仓库的bundle也能验证带市场的备份，不依赖服务器加载TypeScript源码。
  const checked = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify',
    '--backup', f.backup, '--key-file', f.key], { timeout: 15000 });
  expect(JSON.parse(checked.stdout)).toMatchObject({ status: 'ok' });
  await f.restore();
  for (const name of ['stale.tmp', 'review.sock', '.writer.lock'])
    await missing(path.join(f.target, 'data/plugin-market', name));
  const recoveredEnv = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  const recovered = await serve(recoveredEnv, true);
  expect((await recovered.request('/api/me', token.accessToken)).status).toBe(401);
  const renewed = await recovered.login();
  await verifyPluginMarketRecovery({ saved, fetch, request: recovered.request, origin: recovered.base,
    token: renewed.accessToken });
  await recovered.runtime.close();
  const objectPath = path.join(f.data, 'plugin-market/objects', `${saved.operationId}.olume`);
  const bytes = await fs.readFile(objectPath);
  await fs.rm(objectPath);
  await expect(f.create(path.join(f.root, 'missing-market-object'))).rejects.toThrow('MARKET_BACKUP_OBJECT_MISSING');
  await sourceUnlocked(f.data);
  await fs.writeFile(objectPath, Buffer.alloc(bytes.length));
  await expect(f.create(path.join(f.root, 'changed-market-object'))).rejects.toThrow('MARKET_BACKUP_OBJECT_MISMATCH');
  await sourceUnlocked(f.data);
  await fs.writeFile(objectPath, bytes);
  const writerLock = path.join(f.data, 'plugin-market/.writer.lock');
  await fs.writeFile(writerLock, 'SYNTHETIC other writer');
  await expect(f.create(path.join(f.root, 'locked-market'))).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(writerLock, 'utf8')).toBe('SYNTHETIC other writer');
  await fs.rm(writerLock);
  await sourceUnlocked(f.data);
}, 20000);

test.each(['https://market.example.test/', 'https://MARKET.example.test:443', 'http://localhost:8787/'])(
  '市场冷备沿用账户URL规范化并支持既有回环配置 %s', async publicUrl => {
    const f = await fixture(true, publicUrl);
    const config = readConfig(f.env);
    const unexpected = async (): Promise<never> => { throw new Error('合成空市场不访问身份或账户'); };
    const model = createMarketModel({ dataDir: path.join(f.data, 'plugin-market'), region: config.region,
      authority: config.publicUrl, publicBaseUrl: config.publicUrl, allowLoopbackHttp: true,
      authenticate: unexpected, readAccountProfile: unexpected, readSubject: unexpected });
    try { model.store.transaction(() => undefined); } finally { await model.close(); }
    const runtime = await createCloudRuntime({ config, pluginMarket: true, drainTimeoutMs: 100,
      gateway: createNewApiAdapter({ region: config.region, tokenNamespace: config.tokenNamespace }) });
    await runtime.close();
    expect(await f.create()).toMatchObject({ status: 'ok' });
    const checked = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify',
      '--backup', f.backup, '--key-file', f.key], { timeout: 15000 });
    expect(JSON.parse(checked.stdout)).toMatchObject({ status: 'ok' });
    expect(await f.restore()).toMatchObject({ status: 'ok' });
  },
);

test('V5 全冷备恢复保留停用状态与密码，明确恢复后才允许新登录', async () => {
  const f = await fixture();
  const first = await serve(f.env);
  const tokens = await first.login();
  await first.runtime.close();
  const key = Buffer.from(f.env.OLUME_ACCOUNT_STORAGE_KEY, 'hex');
  const before = unsealState(await fs.readFile(path.join(f.data, 'state.enc')), key);
  if (before.version !== 5) throw new Error('合成账户应为V5');
  const accountId = Object.keys(before.accounts)[0];
  await runAccountLifecycleOperation(['account-disable', f.config], Readable.from([JSON.stringify({ accountId })]));
  const disabled = unsealState(await fs.readFile(path.join(f.data, 'state.enc')), key);
  await f.create(); await f.restore();
  const restoredConfig = path.join(f.target, 'config/account.env');
  const recovered = parseEnv(await fs.readFile(restoredConfig, 'utf8'));
  const restored = unsealState(await fs.readFile(path.join(f.target, 'data/state.enc')), key);
  expect(restored.accounts).toEqual(disabled.accounts);
  expect(restored.sessions).toEqual({});
  if (restored.version !== 5) throw new Error('恢复必须保留V5安全语义');
  expect(restored.accounts[accountId]).toMatchObject({ status: 'disabled', passwordCredential: before.accounts[accountId].passwordCredential });
  const locked = await serve(recovered);
  expect((await locked.request('/api/me', tokens.accessToken)).status).toBe(401);
  await locked.runtime.close();
  await runAccountLifecycleOperation(['account-enable', restoredConfig], Readable.from([JSON.stringify({ accountId })]));
  const enabled = await serve(recovered);
  expect((await enabled.request('/api/me', tokens.accessToken)).status).toBe(401);
  expect((await enabled.login()).membership.id).toBe(before.accounts[accountId].membership.id);
});

test('V4 未迁移数据不能生成当前冷备，显式启动迁移保留旧密文后方可创建', async () => {
  const f = await fixture();
  const key = Buffer.from(f.env.OLUME_ACCOUNT_STORAGE_KEY, 'hex');
  const file = path.join(f.data, 'state.enc');
  const state = unsealState(await fs.readFile(file), key);
  if (state.version !== 5) throw new Error('合成账户应为V5');
  const accounts = Object.fromEntries(Object.entries(state.accounts).map(([id, account]) => {
    const { status, statusChangedAt, ...legacy } = account;
    return [id, legacy];
  }));
  const legacyBytes = sealState({ ...state, version: 4, accounts }, key);
  await fs.writeFile(file, legacyBytes, { mode: 0o600 });
  await expect(f.create()).rejects.toThrow('ACCOUNT_SCHEMA_UNSUPPORTED');
  expect(await fs.readFile(file)).toEqual(legacyBytes);
  await missing(path.join(f.backup, 'COMPLETE'));
  await sourceUnlocked(f.data);
  const migrated = await serve(f.env); await migrated.runtime.close();
  expect(await fs.readFile(path.join(f.data, 'state.v4-backup.enc'))).toEqual(legacyBytes);
  expect(unsealState(await fs.readFile(file), key).version).toBe(5);
  expect(await f.create(path.join(f.root, 'v5-backup'))).toMatchObject({ status: 'ok' });
});

async function registerDesktop(base: string, token: string) {
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/api/device-link/ws', { headers: { Authorization: `Bearer ${token}` } });
  cleanups.push(async () => { socket.terminate(); });
  await once(socket, 'open');
  const ready = once(socket, 'message');
  socket.send(JSON.stringify({ v: 1, kind: 'hello', payload: {
    deviceName: '冷备份设备', platform: 'darwin', appVersion: 'test', busy: false, remoteControlEnabled: true,
  } }));
  expect(JSON.parse(String((await ready)[0])).kind).toBe('hello-ack');
}

// 行为：真实 HTTP/WS 写入四类数据，恢复新目录后仍可登录、查设备/伙伴并下载原附件。
test('完整冷备份恢复账户、设备、伙伴、对象和密钥，撤销旧会话并保留身份', async () => {
  const f = await fixture();
  const first = await serve(f.env);
  const tokens = await first.login();
  await registerDesktop(first.base, tokens.accessToken);
  const hostRoute = '/api/device-link/plugin-automation-host';
  const key = 'local/notes';
  const run = { key, action: 'acquire', runId: 'before-restore' };
  expect((await first.http(hostRoute, { method: 'PUT', headers: {
    Authorization: 'Bearer ' + tokens.accessToken, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ key, revision: 0, useThisDevice: true }) })).status).toBe(200);
  expect(await (await first.request(hostRoute + '/run', tokens.accessToken, run)).json()).toMatchObject({ granted: true });
  const profile = await (await first.request('/v1/me', tokens.accessToken)).json();
  const bot = await (await first.request('/v1/actors', tokens.accessToken, {
    operationId: 'cold-bot', kind: 'bot', externalId: 'cold-bot', name: '冷备份伙伴',
  })).json();
  expect((await first.http(`/v1/actors/${bot.id}`, { method: 'PATCH', headers: {
    Authorization: `Bearer ${tokens.accessToken}`, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ homeDeviceId: 'cold-desktop', expectedHomeDeviceId: null }) })).status).toBe(200);
  const room = await (await first.request('/v1/conversations', tokens.accessToken, {
    operationId: 'cold-room', kind: 'direct', name: '冷备份对话', participants: [bot.id], sourceId: bot.id,
  })).json();
  const bytes = '合成附件内容，禁止任何真实资料。'.repeat(2048);
  const media = await (await first.request(`/v1/conversations/${room.id}/media`, tokens.accessToken, {
    operationId: 'cold-media', name: 'synthetic.txt', type: 'text/plain', size: Buffer.byteLength(bytes),
  })).json();
  const upload = new URL(media.uploadUrl);
  expect((await first.http(upload.pathname + upload.search, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: bytes })).status).toBe(200);
  expect((await first.request(`/v1/conversations/${room.id}/media/${media.id}/complete`, tokens.accessToken, { operationId: 'cold-seal' })).status).toBe(200);
  expect((await first.request(`/v1/conversations/${room.id}/messages`, tokens.accessToken, {
    operationId: 'cold-message', content: [{ type: 'media', mediaId: media.id }],
  })).status).toBe(200);
  const group = await (await first.request('/v1/conversations', tokens.accessToken, {
    operationId: 'cold-group', kind: 'group', name: '冷备群聊', participants: [bot.id],
  })).json();
  const invitationRoute = `/v1/conversations/${group.id}/invite-links`;
  const invitationResponse = await first.request(invitationRoute, tokens.accessToken, { operationId: 'cold-invitation' });
  expect(invitationResponse.status).toBe(200);
  const invitation = await invitationResponse.json();
  expect((await first.request(`/v1/conversations/${group.id}/messages`, tokens.accessToken, {
    operationId: 'cold-group-message', content: [{ type: 'text', text: '合成群聊恢复内容' }],
  })).status).toBe(200);
  const source = await (await first.request(`/v1/conversations/${group.id}/messages`, tokens.accessToken, {
    operationId: 'cold-plan-source', deferExecution: true,
    content: [{ type: 'text', text: '合成分工恢复' }],
  })).json();
  const plan = await (await first.request(`/v1/conversations/${group.id}/plans`, tokens.accessToken, {
    operationId: 'cold-plan', sourceMessageId: source.id, organizerId: bot.id,
    request: '合成分工恢复', steps: [{ botId: bot.id, task: '等待验收' }],
  })).json();
  expect(plan.status).toBe('proposed');
  const relay = await (await first.request('/api/device-link/media/presign-put', tokens.accessToken, {
    size: Buffer.byteLength(bytes), ext: 'txt', contentType: 'text/plain',
  })).json();
  const relayPut = new URL(relay.putUrl);
  expect((await first.http(relayPut.pathname + relayPut.search, { method: 'PUT', body: bytes })).status).toBe(200);
  await first.runtime.close();
  const originalAccount = await fs.readFile(path.join(f.data, 'state.enc'));
  const before = unsealState(originalAccount, Buffer.from(f.env.OLUME_ACCOUNT_STORAGE_KEY, 'hex'));
  expect(Object.keys(before.sessions).length).toBeGreaterThan(0);
  await fs.writeFile(path.join(f.data, 'operator-note.txt'), '需随全目录保留的合成内容');
  expect(await f.create()).toMatchObject({ operation: 'create', status: 'ok' });
  expect(await f.verify()).toMatchObject({ operation: 'verify', status: 'ok' });
  expect(await f.restore()).toMatchObject({ status: 'ok', sessionsRevoked: true });
  const restoredEnv = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  expect(restoredEnv.OLUME_ACCOUNT_SIGNING_KEY).toBe(f.env.OLUME_ACCOUNT_SIGNING_KEY);
  expect(restoredEnv.OLUME_ACCOUNT_STORAGE_KEY).toBe(f.env.OLUME_ACCOUNT_STORAGE_KEY);
  expect(restoredEnv.OLUME_ACCOUNT_DATA_DIR).toBe(path.join(f.target, 'data'));
  expect(await fs.readFile(path.join(f.target, 'data/operator-note.txt'), 'utf8')).toBe('需随全目录保留的合成内容');
  const after = unsealState(await fs.readFile(path.join(f.target, 'data/state.enc')), Buffer.from(f.env.OLUME_ACCOUNT_STORAGE_KEY, 'hex'));
  expect(after.accounts).toEqual(before.accounts);
  expect(after.sessions).toEqual({});
  expect(await fs.readFile(path.join(f.data, 'state.enc'))).toEqual(originalAccount);
  const relaySource = path.join(f.data, 'device-link', 'media');
  const relayTarget = path.join(f.target, 'data', 'device-link', 'media');
  const relayFiles = await fs.readdir(relaySource, { recursive: true });
  expect(await fs.readdir(relayTarget, { recursive: true })).toEqual(relayFiles);
  for (const name of relayFiles) {
    if ((await fs.stat(path.join(relaySource, name))).isFile())
      expect(await fs.readFile(path.join(relayTarget, name))).toEqual(await fs.readFile(path.join(relaySource, name)));
  }
  for (const name of ['device-link/devices.json', 'companions/state.json', 'companions/objects/state.json', `companions/objects/bytes/${media.id}`])
    expect(await fs.readFile(path.join(f.target, 'data', name))).toEqual(await fs.readFile(path.join(f.data, name)));
  const second = await serve(restoredEnv);
  expect((await second.request('/v1/me', tokens.accessToken)).status).toBe(401);
  expect((await second.request('/api/auth/refresh', '', { refreshToken: tokens.refreshToken, deviceId: 'cold-desktop' })).status).toBe(401);
  const renewed = await second.login();
  expect((await (await second.request('/v1/me', renewed.accessToken)).json()).actor.id).toBe(profile.actor.id);
  const devices = await (await second.request('/api/device-link/devices', renewed.accessToken)).json();
  expect(devices.devices[0]).toMatchObject({ deviceId: 'cold-desktop', online: false });
  expect((await second.request(hostRoute + '/run', tokens.accessToken, run)).status).toBe(401);
  await registerDesktop(second.base, renewed.accessToken);
  expect(await (await second.request(hostRoute + '?key=' + encodeURIComponent(key), renewed.accessToken)).json())
    .toEqual({ revision: 1, selected: false, isPrimary: false, deviceName: null, deviceId: null });
  expect(await (await second.request(hostRoute + '/run', renewed.accessToken, { ...run, action: 'renew' })).json())
    .toEqual({ granted: false, validForMs: 0 });
  const restoredMedia = await (await second.request(`/v1/conversations/${room.id}/media/${media.id}`, renewed.accessToken)).json();
  const download = new URL(restoredMedia.url);
  expect(await (await second.http(download.pathname + download.search)).text()).toBe(bytes);
  const groupRestored = await (await second.request(`/v1/conversations/${group.id}/snapshot`, renewed.accessToken)).json();
  expect(groupRestored.room.kind).toBe('group');
  expect(JSON.stringify(groupRestored.messages)).toContain('合成群聊恢复内容');
  const recoveredInvitation = await second.request(invitationRoute, renewed.accessToken, { operationId: 'cold-invitation' });
  expect(recoveredInvitation.status).toBe(200);
  expect(await recoveredInvitation.json()).toEqual(invitation);
  const preview = await second.request('/v1/invite-links/preview', renewed.accessToken, { token: invitation.token });
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({ groupId: group.id, joined: true });
  const plans = await (await second.request(`/v1/conversations/${group.id}/plans`, renewed.accessToken)).json();
  expect(plans[0]).toMatchObject({ id: plan.id, status: 'proposed', kind: 'work' });
  const relayResponse = await second.request('/api/device-link/media/presign-get', renewed.accessToken, { key: relay.key });
  const relayGet = await relayResponse.json();
  expect(relayResponse.status, JSON.stringify(relayGet)).toBe(200);
  const relayDownload = new URL(relayGet.getUrl);
  expect(await (await second.http(relayDownload.pathname + relayDownload.search)).text()).toBe(bytes);
  for (const file of ['manifest.enc', ...(await fs.readdir(path.join(f.backup, 'files'))).map((name) => 'files/' + name)]) {
    const encrypted = await fs.readFile(path.join(f.backup, file));
    for (const secret of [f.env.OLUME_ACCOUNT_SIGNING_KEY, f.env.OLUME_ACCOUNT_STORAGE_KEY, credentials.password, '冷备份伙伴'])
      expect(encrypted.includes(Buffer.from(secret))).toBe(false);
    expect((await fs.stat(path.join(f.backup, file))).mode & 0o777).toBe(0o600);
  }
}, 15000);

test('运行中根锁及遗留子锁拒绝备份，不删除已有锁或留下自身锁', async () => {
  const f = await fixture();
  const server = await serve(f.env);
  await expect(f.create()).rejects.toMatchObject({ code: 'EEXIST' });
  await fs.access(path.join(f.data, 'service.lock'));
  await missing(f.backup);
  await server.runtime.close();
  const nested = path.join(f.data, 'companions/objects/.writer.lock');
  await fs.writeFile(nested, 'other-instance');
  await expect(f.create()).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(nested, 'utf8')).toBe('other-instance');
  await missing(path.join(f.data, 'service.lock'));
  await missing(path.join(f.data, 'companions/.writer.lock'));
});

test.each(['empty', 'nonempty', 'file'])('恢复拒绝已有 %s 目标，原内容完全不变', async (kind) => {
  const f = await fixture(); await f.create();
  if (kind === 'file') await fs.writeFile(f.target, 'existing');
  else { await fs.mkdir(f.target); if (kind === 'nonempty') await fs.writeFile(path.join(f.target, 'keep'), 'existing'); }
  await expect(f.restore()).rejects.toThrow('TARGET_EXISTS');
  if (kind === 'file') expect(await fs.readFile(f.target, 'utf8')).toBe('existing');
  else expect(await fs.readdir(f.target)).toEqual(kind === 'empty' ? [] : ['keep']);
  await expect(f.create()).rejects.toThrow('TARGET_EXISTS');
  await f.verify();
});

test.each(['tamper', 'truncated', 'missing', 'extra', 'wrong-key'])('备份 %s 时完整性校验拒绝，恢复目标尚未创建', async (kind) => {
  const f = await fixture(); await f.create();
  const first = path.join(f.backup, 'files', (await fs.readdir(path.join(f.backup, 'files')))[0]);
  if (kind === 'tamper') { const bytes = await fs.readFile(first); bytes[12] ^= 1; await fs.writeFile(first, bytes); }
  if (kind === 'truncated') await fs.truncate(first, 12);
  if (kind === 'missing') await fs.unlink(first);
  if (kind === 'extra') await fs.writeFile(path.join(f.backup, 'files/extra.enc'), 'x');
  if (kind === 'wrong-key') await fs.writeFile(f.key, '44'.repeat(32));
  await expect(f.verify()).rejects.toThrow();
  await expect(f.restore()).rejects.toThrow();
  await missing(f.target);
  await sourceUnlocked(f.data);
});

test('EXDEV 发布失败保留未完成备份，原文件不变且释放源锁', async () => {
  const f = await fixture();
  const original = await fs.readFile(path.join(f.data, 'state.enc'));
  vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error('合成跨卷失败'), { code: 'EXDEV' }));
  await expect(f.create()).rejects.toMatchObject({ code: 'EXDEV' });
  await fs.access(path.join(f.backup, 'INCOMPLETE'));
  await missing(path.join(f.backup, 'COMPLETE'));
  expect(await fs.readFile(path.join(f.data, 'state.enc'))).toEqual(original);
  await sourceUnlocked(f.data);
});

test('恢复撤销会话的 rename 遇到 EXDEV 时保留启动屏障，备份仍可重试', async () => {
  const f = await fixture(); await f.create();
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('合成跨卷失败'), { code: 'EXDEV' }));
  await expect(f.restore()).rejects.toMatchObject({ code: 'EXDEV' });
  await fs.access(path.join(f.target, 'RESTORE_INCOMPLETE'));
  await fs.access(path.join(f.target, 'data/service.lock'));
  await missing(path.join(f.target, 'config/account.env'));
  await expect(f.restore()).rejects.toThrow('TARGET_EXISTS');
  await f.verify();
  await expect(runFullBackup(['restore', '--release', release, '--backup', f.backup, '--key-file', f.key,
    '--target', path.join(f.root, 'retry')])).resolves.toMatchObject({ status: 'ok', sessionsRevoked: true });
});

test.each(['symlink', 'hardlink'])('拒绝源数据中的 %s，不遍历外部内容', async (kind) => {
  const f = await fixture();
  const external = path.join(f.root, 'external'); await fs.writeFile(external, 'outside');
  if (kind === 'symlink') await fs.symlink(external, path.join(f.data, 'escape'));
  else await fs.link(external, path.join(f.data, 'escape'));
  await expect(f.create()).rejects.toThrow();
  expect(await fs.readFile(external, 'utf8')).toBe('outside');
  await sourceUnlocked(f.data);
  await missing(f.backup);
});

test('独立密钥权限、密钥复用、路径重叠和重复选项均显式拒绝', async () => {
  const f = await fixture();
  await fs.chmod(f.key, 0o644);
  await expect(f.create()).rejects.toThrow('BACKUP_KEY_PERMISSIONS');
  await fs.chmod(f.key, 0o600);
  await fs.writeFile(f.key, f.env.OLUME_ACCOUNT_STORAGE_KEY);
  await expect(f.create()).rejects.toThrow('BACKUP_KEY_REUSED');
  await fs.writeFile(f.key, '33'.repeat(32));
  await expect(f.create(path.join(f.data, 'backup'))).rejects.toThrow('PATH_OVERLAP');
  await expect(runFullBackup(['verify', '--backup', f.backup, '--key-file', f.key, '--key-file', f.key])).rejects.toThrow('DUPLICATE_ARGUMENT');
  await missing(f.backup);
});

test('账户密钥不匹配时既有 CLI 拒绝完成备份，CLI 错误不泄漏配置或路径', async () => {
  const f = await fixture();
  const text = await fs.readFile(f.config, 'utf8');
  await fs.writeFile(f.config, text.replace(f.env.OLUME_ACCOUNT_STORAGE_KEY, '55'.repeat(32)));
  await expect(f.create()).rejects.toThrow();
  await missing(path.join(f.backup, 'COMPLETE'));
  await sourceUnlocked(f.data);
  try {
    await execute(process.execPath, [script, 'verify', '--backup', f.backup, '--key-file', f.key]);
    throw new Error('应拒绝不完整备份');
  } catch (error) {
    const result = error as { code: number; stdout: string; stderr: string };
    expect(result.code).toBe(1); expect(result.stdout).toBe('');
    expect(result.stderr).toContain('云服务冷备份操作失败');
    for (const secret of [f.root, f.env.OLUME_ACCOUNT_SIGNING_KEY, '55'.repeat(32)]) expect(result.stderr).not.toContain(secret);
  }
});

test('已上传对象缺字节或摘要错误时拒绝完整备份', async () => {
  const f = await fixture();
  await fs.writeFile(path.join(f.data, 'companions/objects/state.json'), JSON.stringify({ version: 1, objects: [{
    id: '00000000-0000-4000-8000-000000000000', status: 'sealed', size: 3, digest: '0'.repeat(64),
  }] }));
  await expect(f.create()).rejects.toThrow('OBJECT_BYTES_MISMATCH');
  await missing(path.join(f.backup, 'COMPLETE'));
  await sourceUnlocked(f.data);
});

test('国内与国际模型目录分别随配置备份并重定位，独立 Node CLI 可验包', async () => {
  const f = await fixture();
  const domesticCatalog = path.join(f.root, 'catalog-cn.json');
  const internationalCatalog = path.join(f.root, 'catalog-international.json');
  const domesticModels = { schemaVersion: 5, accountTier: 'not_applicable', models: [] };
  const internationalModels = { ...domesticModels, models: [{
    id: 'international-flash', name: 'Synthetic Flash', availability: 'available',
    agents: ['pi'], contextWindow: 32768, maxOutputTokens: 4096,
    perAgent: { pi: { wireProtocol: 'openai-completions' } },
  }] };
  await fs.writeFile(domesticCatalog, JSON.stringify(domesticModels), { mode: 0o640 });
  await fs.writeFile(internationalCatalog, JSON.stringify(internationalModels), { mode: 0o640 });
  const config = parseEnv(await fs.readFile(f.config, 'utf8'));
  await fs.writeFile(f.config, Object.entries({
    ...config,
    OLUME_GATEWAY_MODE: 'new-api',
    OLUME_GATEWAY_URL: 'https://api.olume.cn',
    OLUME_GATEWAY_DEPLOYMENT_ID: 'synthetic',
    OLUME_MODEL_CATALOG_FILE: domesticCatalog,
    OLUME_TEMPORARY_INTERNATIONAL_LOGIN: 'true',
    OLUME_INTERNATIONAL_MODEL_CATALOG_FILE: internationalCatalog,
  }).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n');
  await f.create();
  await fs.unlink(domesticCatalog);
  await fs.unlink(internationalCatalog);
  await f.restore();
  const restored = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  expect(restored.OLUME_MODEL_CATALOG_FILE).toBe(path.join(f.target, 'config/model-catalog.json'));
  expect(restored.OLUME_INTERNATIONAL_MODEL_CATALOG_FILE).toBe(path.join(f.target, 'config/international-model-catalog.json'));
  const restoredConfig = readConfig(restored);
  expect(restoredConfig.catalog).toEqual(domesticModels);
  expect(restoredConfig.internationalGatewayConfig?.catalog).toEqual(internationalModels);
  const verified = await execute(process.execPath, [script, 'verify', '--backup', f.backup, '--key-file', f.key], {
    cwd: f.root, env: { ...process.env, NODE_USE_ENV_PROXY: undefined },
  });
  expect(JSON.parse(verified.stdout)).toMatchObject({ operation: 'verify', status: 'ok' });
  expect(verified.stderr).toBe('');
});


test('OAuth app配置随全冷备加密恢复，严格保留服务身份和个人准入而不调用真实服务商', async () => {
  const f = await fixture();
  const source = path.join(f.root, 'oauth.json');
  const secret = 'SYNTHETIC_OAUTH_SECRET_ONLY_IN_ENCRYPTED_BACKUP';
  const config = { schemaVersion: 1, enabled: true, authority: f.env.OLUME_ACCOUNT_PUBLIC_URL,
    region: f.env.OLUME_ACCOUNT_REGION, providers: { jira: {
      clientId: 'synthetic-client', clientSecret: secret, redirectUris: ['http://127.0.0.1:4111/callback'],
      allowedMembershipIds: ['synthetic-not-the-login-member'],
    } } };
  const bytes = JSON.stringify(config);
  await fs.writeFile(source, bytes, { mode: 0o640 });
  await fs.appendFile(f.config, `\nOLUME_OAUTH_BROKER_CONFIG_FILE=${JSON.stringify(source)}\n`);
  await f.create(); await f.restore();
  const restored = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  const restoredFile = restored.OLUME_OAUTH_BROKER_CONFIG_FILE!;
  expect(restoredFile).toBe(path.join(f.target, 'config/oauth-broker.json'));
  expect(await fs.readFile(restoredFile, 'utf8')).toBe(bytes);
  expect((await fs.stat(restoredFile)).mode & 0o777).toBe(0o600);
  for (const name of await fs.readdir(path.join(f.backup, 'files')))
    expect((await fs.readFile(path.join(f.backup, 'files', name))).includes(Buffer.from(secret))).toBe(false);
  const result = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify', '--backup', f.backup, '--key-file', f.key]);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: 'ok' });
  await fs.writeFile(source, JSON.stringify({ ...config, authority: 'https://other-authority.test' }));
  await expect(f.create(path.join(f.root, 'wrong-oauth-authority'))).rejects.toThrow('OAUTH_CONFIG_INVALID');
  await sourceUnlocked(f.data);
}, 15000);

test.each([
  ['TURN', 'turn-issuer.json'], ['PUSH', 'push.json'],
])('显式 %s 文件的秘密加密保留并在恢复时重定位', async (kind, destination) => {
  const f = await fixture();
  const turn = path.join(f.root, 'external.json');
  const sharedSecret = kind === 'PUSH'
    ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    : 'SYNTHETIC_TURN_SECRET_'.repeat(3);
  const bytes = JSON.stringify(kind === 'PUSH'
    ? { enabled: true, applications: [{ appVariant: 'cn', environment: 'sandbox', topic: 'cn.olume.synthetic', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: sharedSecret }] }
    : { enabled: true, urls: ['turn:turn.test.invalid:3478?transport=udp'], sharedSecret, ttlSeconds: 600 });
  await fs.writeFile(turn, bytes, { mode: 0o640 });
  const variable = `OLUME_${kind}_CONFIG_FILE`;
  await fs.appendFile(f.config, `\n${variable}=${JSON.stringify(turn)}\n`);
  await f.create(); await f.restore();
  const restored = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  expect(restored[variable]).toBe(path.join(f.target, 'config', destination));
  expect(await fs.readFile(restored[variable]!, 'utf8')).toBe(bytes);
  expect((await fs.stat(restored[variable]!)).mode & 0o777).toBe(0o600);
  for (const name of await fs.readdir(path.join(f.backup, 'files')))
    expect((await fs.readFile(path.join(f.backup, 'files', name))).includes(Buffer.from(sharedSecret))).toBe(false);
});

test('语音仅备份显式配置，恢复密钥和个人准入且拒绝跨区域，不声称恢复录音或旧票据', async () => {
  const f = await fixture();
  const source = path.join(f.root, 'speech.json');
  const config = syntheticSpeechConfiguration(f.env.OLUME_ACCOUNT_PUBLIC_URL, f.env.OLUME_ACCOUNT_REGION as 'cn' | 'global');
  const bytes = JSON.stringify(config);
  await fs.writeFile(source, bytes, { mode: 0o600 });
  await fs.appendFile(f.config, `\nOLUME_SPEECH_CONFIG_FILE=${JSON.stringify(source)}\n`);
  await f.create(); await f.restore();
  const restored = parseEnv(await fs.readFile(path.join(f.target, 'config/account.env'), 'utf8'));
  const restoredFile = restored.OLUME_SPEECH_CONFIG_FILE!;
  expect(restoredFile).toBe(path.join(f.target, 'config/speech.json'));
  expect(await fs.readFile(restoredFile, 'utf8')).toBe(bytes);
  expect((await fs.stat(restoredFile)).mode & 0o777).toBe(0o600);
  for (const name of await fs.readdir(path.join(f.backup, 'files')))
    expect((await fs.readFile(path.join(f.backup, 'files', name))).includes(Buffer.from('SYNTHETIC_ASR_SECRET'))).toBe(false);
  await fs.rm(source);
  const verified = await execute(process.execPath, [path.join(release, 'full-backup.mjs'), 'verify', '--backup', f.backup, '--key-file', f.key]);
  expect(JSON.parse(verified.stdout)).toMatchObject({ status: 'ok' });
  await fs.writeFile(source, JSON.stringify({ ...config, region: config.region === 'cn' ? 'global' : 'cn' }), { mode: 0o600 });
  await expect(f.create(path.join(f.root, 'wrong-speech-region'))).rejects.toThrow('SPEECH_CONFIG_INVALID');
  await sourceUnlocked(f.data);
}, 15000);

test.each(['TURN', 'PUSH', 'OAUTH_BROKER', 'SPEECH'])('显式引用的 %s 文件缺失或过宽权限时禁止生成完整备份', async (kind) => {
  const f = await fixture();
  const turn = path.join(f.root, 'missing-turn.json');
  await fs.appendFile(f.config, `\nOLUME_${kind}_CONFIG_FILE=${JSON.stringify(turn)}\n`);
  await expect(f.create()).rejects.toMatchObject({ code: 'ENOENT' });
  await fs.writeFile(turn, '{}');
  // 创建权限受 umask 影响。显式构造权限过宽的测试文件。
  await fs.chmod(turn, 0o644);
  await expect(f.create()).rejects.toThrow('CONFIG_PERMISSIONS');
  await missing(f.backup);
  await sourceUnlocked(f.data);
});


test('恢复末尾解除屏障失败时继续保持候选不可启动', async () => {
  const f = await fixture(); await f.create();
  const unlink = fs.unlink;
  vi.spyOn(fs, 'unlink').mockImplementation(async (filename) => {
    if (filename === path.join(f.target, 'data/service.lock')) throw Object.assign(new Error('合成 I/O 故障'), { code: 'EIO' });
    return unlink(filename);
  });
  await expect(f.restore()).rejects.toMatchObject({ code: 'EIO' });
  await fs.access(path.join(f.target, 'RESTORE_INCOMPLETE'));
  await fs.access(path.join(f.target, 'data/service.lock'));
  await f.verify();
});

test('发布物校验失败或来源版本不匹配时不创建恢复目标', async () => {
  const f = await fixture(); await f.create();
  const alternate = path.join(f.root, 'alternate-release');
  await fs.cp(release, alternate, { recursive: true });
  const filename = path.join(alternate, 'release.json');
  const manifest = JSON.parse(await fs.readFile(filename, 'utf8'));
  manifest.sourceCommit = '0'.repeat(40);
  await fs.writeFile(filename, JSON.stringify(manifest));
  const args = ['restore', '--release', alternate, '--backup', f.backup, '--key-file', f.key, '--target', f.target];
  await expect(runFullBackup(args)).rejects.toThrow('RESTORE_RELEASE_MISMATCH');
  await fs.appendFile(path.join(alternate, 'operations.mjs'), '\n// changed');
  await expect(runFullBackup(args)).rejects.toThrow('RELEASE_DIGEST_MISMATCH');
  await missing(f.target);
});

test.each(['TURN', 'PUSH'])('显式空 %s 引用不等于未配置，不得静默跳过', async (kind) => {
  const f = await fixture();
  await fs.appendFile(f.config, `\nOLUME_${kind}_CONFIG_FILE=\n`);
  await expect(f.create()).rejects.toThrow('EXTERNAL_CONFIG_EMPTY');
  await missing(f.backup);
});

// 行为：发布包从软链接入口运行仍输出结果，不能以 code 0 静默跳过操作。
test('发布包冷备份 CLI 支持规范化之前的入口路径', async () => {
  const f = await fixture();
  await f.create();
  const alias = path.join(f.root, 'cold-cli.mjs');
  await fs.symlink(path.join(release, 'full-backup.mjs'), alias);
  const { stdout } = await execute(process.execPath, [alias, 'verify', '--backup', f.backup, '--key-file', f.key]);
  expect(JSON.parse(stdout)).toMatchObject({ status: 'ok', operation: 'verify' });
});


test('名片keyring由独立发布CLI初始化，账户单文件恢复保留当前key，真实全冷备恢复保持公钥和kid', async () => {
  const f = await fixture();
  const init = await execute(process.execPath, [path.join(release, 'identity-keys.mjs'), 'init', f.config], { env: {}, timeout: 30000 });
  expect(JSON.parse(init.stdout)).toMatchObject({ status: 'ready', revision: 1 });
  const first = await serve(f.env), token = await first.login();
  const issued = await (await first.request('/api/me/identity-card', token.accessToken, {
    audience: 'cindy-provider-share', purpose: 'share-link', nonce: 'cold-key',
  })).json();
  const originalKeys = await (await first.http('/.well-known/jwks.json')).json();
  await first.runtime.close();
  const accountBackup = path.join(f.root, 'account-only.enc');
  runOperation(['backup', accountBackup], f.env);
  await runIdentityKeyOperation(['rotate', f.config]);
  const keyFile = path.join(f.data, 'identity-card-keys.enc'), bytes = await fs.readFile(keyFile);
  runOperation(['restore', accountBackup], f.env);
  expect(await fs.readFile(keyFile)).toEqual(bytes);
  await f.create(); expect(await f.verify()).toMatchObject({ status: 'ok' }); await f.restore();
  const restoredConfig = path.join(f.target, 'config/account.env'), restoredEnv = parseEnv(await fs.readFile(restoredConfig, 'utf8'));
  expect(await fs.readFile(path.join(f.target, 'data/identity-card-keys.enc'))).toEqual(bytes);
  const restarted = await serve(restoredEnv), fresh = await restarted.login();
  const keys = await (await restarted.http('/.well-known/jwks.json')).json();
  expect(keys.keys).toHaveLength(2); expect(keys.keys).toContainEqual(originalKeys.keys[0]);
  await expect(jwtVerify(issued.card, createLocalJWKSet(keys))).resolves.toBeDefined();
  const card = await (await restarted.request('/api/me/identity-card', fresh.accessToken, {
    audience: 'cindy-provider-share', purpose: 'share-link', nonce: 'restored-key',
  })).json();
  expect(decodeProtectedHeader(card.card).kid).toBe(keys.keys[0].kid);
  expect(decodeProtectedHeader(fresh.accessToken).alg).toBe('HS256');
  expect((await restarted.request('/api/me', token.accessToken)).status).toBe(401);
  await restarted.runtime.close();
  await expect(f.restore()).rejects.toThrow();
});

test('名片密文损坏或marker遗漏时，全冷备拒绝生成完成标记且释放源锁', async () => {
  const f = await fixture(); await runIdentityKeyOperation(['init', f.config]);
  const file = path.join(f.data, 'identity-card-keys.enc'), bytes = await fs.readFile(file), broken = Buffer.from(bytes);
  broken[broken.length - 1] ^= 1; await fs.writeFile(file, broken, { mode: 0o600 });
  await expect(f.create()).rejects.toThrow(); await missing(path.join(f.backup, 'COMPLETE')); await sourceUnlocked(f.data);
  await fs.writeFile(file, bytes, { mode: 0o600 }); await fs.unlink(path.join(f.data, 'identity-card-keys.required'));
  await expect(f.create(path.join(f.root, 'missing-marker-backup'))).rejects.toThrow('IDENTITY_KEYS_INCOMPLETE');
  await sourceUnlocked(f.data);
});
