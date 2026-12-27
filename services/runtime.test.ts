import { afterEach, expect, test, vi } from 'vitest';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtemp, rm, mkdir, writeFile, readFile, access, rename, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { createServer, request as httpRequest } from 'node:http';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer as createHttp2Server, type Http2Session } from 'node:http2';
import { CindyAuthClient } from '../packages/auth-client/src/index.ts';
import { readConfig } from '../apps/account-service/src/config.ts';
import type { GatewayAdapter } from '../apps/account-service/src/contracts.ts';
import { digest } from '../apps/account-service/src/sessions.ts';
import { runAccountLifecycleOperation } from '../apps/account-service/src/account-lifecycle.ts';
import { createCloudRuntime, type CloudRuntimeOptions } from './runtime.ts';
import { createModelGatewayServer } from './model-gateway.ts';
import { readConfiguredModelBridge } from './model-bridge-key.ts';
import { createBotAuthClient } from './bot-auth-bridge.ts';
import { botOwnerKey } from './bot-owner-key.ts';
import { createBotWorker, createScopedBotWorkerAuthorization } from './bot-worker.ts';
import { migrateBotStorage } from './companion-cloud/storage-migration.ts';
import { KEYRING_MARKER, KEYRING_FILE } from './device-link/identity-keys/persistence.ts';
import { syntheticSpeechConfiguration } from './speech-configuration.fixture.ts';
import { sessionBody as voiceBody, refineBody } from './speech-cloud/fixture.ts';

// 集成：用真实 PKCE/JWT/账户存储走同一端口，防止模块各自通过却未接入同一身份。
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture(directory?: string, trustLoopbackProxy = false, turnConfigurationFile?: string,
  push: Pick<CloudRuntimeOptions, 'pushConfigurationFile' | 'pushTestEndpoint' | 'pluginMarket' | 'oauthBroker' | 'oauthConfigurationFile' | 'speechConfigurationFile' | 'skillHub' | 'modelBridge' | 'botAuthBridge'> = {},
  webCallbackUrl?: string) {
  // macOS 的临时目录可能超过 Unix socket 的路径上限；仅市场用例使用私有短目录。
  const temporary = (push.pluginMarket || push.skillHub) && process.platform !== 'win32' ? '/tmp' : os.tmpdir();
  const root = directory ?? await mkdtemp(path.join(temporary, 'olume-cloud-integration-'));
  if (!directory) cleanup.push(() => rm(root, { recursive: true, force: true }));
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: 'http://127.0.0.1:8787',
    OLUME_ACCOUNT_DATA_DIR: root,
    OLUME_ACCOUNT_REGION: 'cn',
    ...(webCallbackUrl ? { OLUME_ACCOUNT_WEB_CALLBACK_URL: webCallbackUrl } : {}),
    OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY: String(trustLoopbackProxy),
    OLUME_ACCOUNT_SIGNING_KEY: '11'.repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: '22'.repeat(32),
    OLUME_GATEWAY_URL: 'https://synthetic.invalid',
    OLUME_GATEWAY_DEPLOYMENT_ID: 'synthetic',
  };
  const config = readConfig(env);
  const unexpected = async (): Promise<never> => { throw new Error('禁止合成网关外调用'); };
  const gateway: GatewayAdapter = {
    async authenticateIdentity(username, password) {
      if (!['alice', 'bob'].includes(username) || password !== 'SYNTHETIC_PASSWORD') throw new Error('登录拒绝');
      return { id: username === 'alice' ? 1 : 2, username, displayName: username, cookie: 'SYNTHETIC_COOKIE', apiKey: 'SYNTHETIC_KEY' };
    },
    login: unexpected,
    infer: unexpected, models: unexpected, usage: unexpected,
  };
  const runtime = await createCloudRuntime({ config, gateway, turnConfigurationFile, ...push, drainTimeoutMs: 100 });
  cleanup.push(() => runtime.close());
  runtime.server.listen(0, '127.0.0.1');
  await once(runtime.server, 'listening');
  const address = runtime.server.address();
  if (!address || typeof address === 'string') throw new Error('未监听测试端口');
  const base = `http://127.0.0.1:${address.port}`;
  const http = (route: string, init?: RequestInit) => fetch(base + route, { ...init, signal: AbortSignal.timeout(5000) });
  const request = (route: string, token: string, body?: unknown) => http(route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function login(username: string, deviceId: string) {
    const client = new CindyAuthClient({
      baseUrl: config.publicUrl, region: 'cn', deviceId, clientType: 'desktop',
      fetch(target, init) { const url = new URL(target); return http(url.pathname + url.search, init); },
    });
    const verifier = 'v'.repeat(64);
    const target = new URL(client.buildAuthorizeUrl({
      kind: 'account', providerOrConnectionId: 'olume', redirectUri: 'http://127.0.0.1:49152/auth/callback',
      codeChallenge: digest(verifier), state: 'integration',
    }));
    const page = await http(target.pathname + target.search);
    const html = await page.text();
    const cookie = page.headers.get('set-cookie');
    const authorization = /name="authorization" value="([^"]+)"/.exec(html)?.[1];
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
    if (!cookie || !authorization || !csrf) throw new Error('缺少真实登录表单');
    const submitted = await http('/api/auth/account/submit', {
      method: 'POST', redirect: 'manual',
      headers: { Origin: config.publicUrl, Cookie: cookie.split(';')[0], 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ authorization, csrf, username, password: 'SYNTHETIC_PASSWORD' }),
    });
    expect(submitted.status).toBe(303);
    await submitted.body?.cancel();
    const callback = new URL(submitted.headers.get('location')!);
    expect(callback.searchParams.get('state')).toBe('integration');
    const result = await client.exchangeAuthorizationCode(callback.searchParams.get('code')!, verifier);
    if (!('accessToken' in result)) throw new Error('合成个人账户不应要求选择组织');
    return result;
  }
  return { runtime, root, base, http, request, login, config, gateway, env };
}

test('独立 BOT 授权不可用时账户仍能登录且不会抢占 BOT 存储', async () => {
  const f = await fixture(undefined, false, undefined, { botAuthBridge: null });
  const pair = await f.login('alice', 'isolated-bot-desktop');
  expect((await f.http('/healthz')).status).toBe(200);
  expect((await f.request('/api/device-link/devices', pair.accessToken)).status).toBe(200);
  for (const route of ['/v1/me', '/objects/test', '/public/avatars/test', '/api/oss/presign-put', '/chat-invite/join']) {
    const response = await f.request(route, pair.accessToken);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'BOT_SERVICE_EXTERNAL' } });
  }
  await expect(access(path.join(f.root, 'companions'))).rejects.toMatchObject({ code: 'ENOENT' });
});

async function isolatedBot(storage: 'json' | 'sqlite') {
  const first = await fixture();
  const alice = await first.login('alice', 'isolated-bot-alice');
  const me = await (await first.request('/v1/me', alice.accessToken)).json();
  const bot = await (await first.request('/v1/actors', alice.accessToken, {
    operationId: 'isolated-bot-create', kind: 'bot', externalId: 'isolated-bot', name: '合成 BOT',
  })).json();
  const group = await (await first.request('/v1/conversations', alice.accessToken, {
    operationId: 'isolated-bot-group', kind: 'group', name: '合成群聊', participants: [bot.id],
  })).json();
  expect(group.id).toBeTypeOf('string');
  await first.runtime.close();

  const embeddedPath = path.join(first.root, 'companions');
  const workerPath = path.join(await realpath(first.root), 'independent-bot');
  await rename(embeddedPath, workerPath);
  if (storage === 'sqlite') migrateBotStorage('import', workerPath);
  const key = Buffer.alloc(32, 27).toString('base64url');
  const account = await fixture(first.root, false, undefined, { botAuthBridge: { key, port: 0 } });
  const bridge = account.runtime.botAuthServer?.address();
  if (!bridge || typeof bridge === 'string') throw new Error('授权桥未开始监听');
  const openWorker = async (features: Pick<Parameters<typeof createBotWorker>[0],
    'groupSlowmode' | 'groupTopicMode' | 'groupBotReplyInThread' | 'independentReplies' | 'groupMentionAudiences'> = {}) => {
    const worker = await createBotWorker({
      port: 0, region: 'cn', publicBaseUrl: account.config.publicUrl, dataDirectory: await realpath(workerPath),
      authorization: createScopedBotWorkerAuthorization(createBotAuthClient({ key, port: bridge.port }), botOwnerKey),
      ...features, storageEngine: storage === 'sqlite' ? 'sqlite' : undefined,
    });
    cleanup.push(() => worker.close());
    return worker;
  };
  const request = (worker: Awaited<ReturnType<typeof openWorker>>, route: string, body?: unknown,
    { actor, token = alice.accessToken, method = body === undefined ? 'GET' : 'POST' }: {
      actor?: string; token?: string; method?: string;
    } = {}) => {
    const address = worker.server.address();
    if (!address || typeof address === 'string') throw new Error('BOT 未开始监听');
    return fetch(`http://127.0.0.1:${address.port}${route}`, {
      method, signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(actor ? { 'X-Chat-Actor': actor } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  return { first, alice, me, bot, group, account, openWorker, request, embeddedPath, workerPath };
}

test.each(['json', 'sqlite'] as const)('BOT 切出、单独恢复及 %s 回退使用同一份已提交数据', async (storage) => {
  const { first, alice, me, group, account, openWorker, request, embeddedPath, workerPath } = await isolatedBot(storage);
  const worker = await openWorker();
  expect((await request(worker, '/readyz')).status).toBe(200);
  expect((await (await request(worker, '/v1/me')).json()).actor.id).toBe(me.actor.id);
  const room = `/v1/conversations/${group.id}`;
  const reserve = await request(worker, room + '/media', {
    operationId: 'independent-reserve', name: 'synthetic.txt', type: 'text/plain', size: 5,
  });
  expect(reserve.status).toBe(200);
  const file = await reserve.json() as { id: string; uploadUrl: string };
  const endpoint = worker.server.address();
  if (!endpoint || typeof endpoint === 'string') throw new Error('BOT 未开始监听');
  const upload = new URL(file.uploadUrl);
  expect((await fetch(`http://127.0.0.1:${endpoint.port}${upload.pathname}${upload.search}`, {
    method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'hello',
  })).status).toBe(200);
  expect((await request(worker, room + '/media/' + file.id + '/complete',
    { operationId: 'independent-seal' })).status).toBe(200);
  const operation = { operationId: 'independent-write',
    content: [{ type: 'text', text: '切换后的合成消息' }, { type: 'media', mediaId: file.id }] };
  const route = room + '/messages';
  const response = await request(worker, route, operation);
  expect(response.status).toBe(200);
  const receipt = await response.json();
  await worker.close();
  const bob = await account.login('bob', 'isolated-bot-bob');
  expect((await account.request('/api/device-link/devices', bob.accessToken)).status).toBe(200);

  const restarted = await openWorker();
  expect(await (await request(restarted, route, operation)).json()).toEqual(receipt);
  await restarted.close();
  if (storage === 'sqlite') {
    migrateBotStorage('export-rollback', workerPath);
    for (const directory of [workerPath, path.join(workerPath, 'objects')]) {
      await rename(path.join(directory, 'state.sqlite'), path.join(directory, 'state.sqlite.retired'));
      await rename(path.join(directory, 'state.json.rollback'), path.join(directory, 'state.json'));
    }
  }
  await account.runtime.close();
  await rename(workerPath, embeddedPath);
  const reverted = await fixture(first.root);
  expect(await (await reverted.request(route, alice.accessToken, operation)).json()).toEqual(receipt);
  const media = await reverted.request(room + '/media/' + file.id, alice.accessToken);
  expect(media.status).toBe(200);
  const link = new URL((await media.json()).url);
  expect(await (await reverted.http(link.pathname + link.search)).text()).toBe('hello');
});

test('真实登录与授权桥串联双账号群发言、独立 BOT 认领、跨端限频和同库回退', async () => {
  const { account, bot, group, openWorker, request } = await isolatedBot('sqlite');
  const bob = await account.login('bob', 'independent-bob');
  const phone = await account.login('bob', 'independent-bob-mobile');
  const worker = await openWorker({
    groupSlowmode: true, groupTopicMode: true, groupBotReplyInThread: true, independentReplies: true, groupMentionAudiences: true,
  });
  const room = '/v1/conversations/' + group.id;
  const bobClient = { token: bob.accessToken };
  const mobile = { token: phone.accessToken };
  const patch = { method: 'PATCH' };
  const botClient = { actor: bot.id };
  const op = () => ({ operationId: randomUUID() });
  const message = () => ({ ...op(), independentReplies: true, mentionAudience: 'bots', mentions: [], content: [{ type: 'text', text: '核对排期' }] });
  expect((await request(worker, '/v1/actors/' + bot.id, {
    homeDeviceId: 'isolated-bot-alice', expectedHomeDeviceId: null,
  }, patch)).status).toBe(200);
  const invite = await (await request(worker, room + '/invite-links', op())).json();
  expect((await request(worker, '/v1/invite-links/accept', { ...op(), token: invite.token }, bobClient)).status).toBe(200);
  const { room: current } = await (await request(worker, room + '/snapshot')).json();
  const setting = { ...op(), expectedRevision: current.revision, botReplyInThread: true, slowmodeSeconds: 300, allowMentionAllBots: true };
  expect((await request(worker, room, setting, { ...patch, ...bobClient })).status).toBe(403);
  expect((await request(worker, room, setting, patch)).status).toBe(200);
  const first = await (await request(worker, room + '/messages', message(), bobClient)).json();
  expect(first).toMatchObject({ id: expect.any(String), mentionAudience: 'bots', mentions: [bot.id] });
  const limited = await request(worker, room + '/messages', message(), mobile);
  expect(limited.status).toBe(429);
  expect(await limited.json()).toMatchObject({ error: { code: 'SLOWMODE_LIMITED', details: { scope: 'message' } } });
  const executorId = 'independent-runtime';
  const claim = { ...op(), executorId, accessPolicyVersion: 1, planVersion: 1 };
  const { execution } = await (await request(worker, '/v1/executions/claim', claim, botClient)).json();
  expect(execution).toMatchObject({ source_message_id: first.id, target_thread_root_id: first.id, access_mode: 'chat' });
  const answer = { ...op(), executorId, epoch: execution.epoch, action: 'complete', content: [{ type: 'text', text: '已确认' }] };
  expect((await request(worker, room + '/executions/' + execution.id, answer, botClient)).status).toBe(200);
  await worker.close();

  const fallback = await openWorker();
  const me = await (await request(fallback, '/v1/me', undefined, mobile)).json();
  expect(me.capabilities).not.toHaveProperty('groupBotReplyInThread');
  expect(me.capabilities).not.toHaveProperty('groupSlowmode');
  const read = () => request(fallback, room + '/messages?threadRootId=' + first.id, undefined, mobile);
  expect(await (await read()).json()).toContainEqual(expect.objectContaining({ authorId: bot.id, threadRootId: first.id }));
  expect((await request(fallback, room + '/messages', { ...op(), content: message().content }, mobile)).status).toBe(429);
  await account.request('/api/auth/logout', phone.accessToken, { refreshToken: phone.refreshToken });
  expect((await read()).status).toBe(401);
  expect((await request(fallback, room + '/snapshot', undefined, bobClient)).status).toBe(200);
});

test('统一云入口使用显式 H5 回跳配置，转发头不能选择其他回跳', async () => {
  const callback = 'https://h5.olume.cn/auth/callback';
  const f = await fixture(undefined, false, undefined, {}, callback);
  const route = (redirectUri: string) => '/api/auth/account/authorize?' + new URLSearchParams({
    device_id: 'web-device', client_type: 'web', client_state: 'synthetic',
    code_challenge_method: 'S256', code_challenge: digest('synthetic'), redirect_uri: redirectUri,
  });
  expect((await f.http(route(callback))).status).toBe(200);
  const spoofed = await f.http(route('https://other.olume.cn/auth/callback'), {
    headers: { Origin: 'https://other.olume.cn', 'X-Forwarded-Host': 'other.olume.cn' },
  });
  expect(spoofed.status).toBe(400);
  expect(await spoofed.json()).toMatchObject({ error: { code: 'INVALID_REDIRECT_URI' } });
});

test('投稿入口可匿名发现真实登录issuer，转发头不能改写主体来源或公开登录密钥', async () => {
  const f = await fixture();
  const route = '/.well-known/openid-configuration';
  const discovered = await f.http(route, { headers: {
    'X-Forwarded-Host': 'untrusted.example.invalid',
    'X-Forwarded-Proto': 'https',
    Authorization: 'Bearer SYNTHETIC_INVALID_TOKEN',
  } });
  expect(discovered.status).toBe(200);
  expect(discovered.headers.get('cache-control')).toBe('no-store');
  expect(discovered.headers.get('set-cookie')).toBeNull();
  const metadata = await discovered.json();
  // 仅开放原投稿消费者所需issuer，不声称完整OIDC或暴露对称登录签名材料。
  expect(metadata).toEqual({ issuer: f.config.publicUrl, olume_membership_v: 1 });
  const pair = await f.login('alice', 'issuer-desktop');
  const claims = JSON.parse(Buffer.from(pair.accessToken.split('.')[1], 'base64url').toString('utf8'));
  expect(claims.iss).toBe(metadata.issuer);
  expect(claims.sub).not.toBe(pair.membership.id);
  expect(claims).toMatchObject({ olume_membership_v: 1, membership_id: pair.membership.id, ctx: 'personal' });
  const head = await f.http(route, { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
  expect((await f.http(route, { method: 'POST' })).status).toBe(401);
});

test('受控 OAuth 文件接真实会员准入，普通登录或内部 sub 不获得服务商调用权', async () => {
  const initial = await fixture();
  const alice = await initial.login('alice', 'oauth-profile-a');
  const bob = await initial.login('bob', 'oauth-profile-b');
  await initial.runtime.close();
  const filename = path.join(initial.root, 'oauth-profile.json');
  const config = { schemaVersion: 1, enabled: true, authority: initial.config.publicUrl, region: 'cn', providers: { jira: {
    clientId: 'SYNTHETIC_CLIENT', clientSecret: 'SYNTHETIC_SECRET', redirectUris: ['http://127.0.0.1:4111/callback'],
    allowedMembershipIds: [alice.membership.id],
  } } };
  await writeFile(filename, JSON.stringify(config), { mode: 0o600 });
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const target = new URL(String(input));
    if (target.origin === 'https://auth.atlassian.com') {
      expect(target.href).toBe('https://auth.atlassian.com/oauth/token');
      expect(JSON.parse(String(init?.body))).toMatchObject({ client_id: 'SYNTHETIC_CLIENT', client_secret: 'SYNTHETIC_SECRET' });
      providerCalls++;
      return Response.json({ access_token: 'SYNTHETIC_ACCESS', refresh_token: 'SYNTHETIC_REFRESH', expires_in: 300 });
    }
    expect(target.hostname).toBe('127.0.0.1');
    return originalFetch(input, init);
  });
  cleanup.push(async () => spy.mockRestore());
  const active = await fixture(initial.root, false, undefined, { oauthConfigurationFile: filename });
  const route = '/api/integrations/jira/oauth/exchange';
  const body = { code: 'SYNTHETIC_CODE', redirectUri: 'http://127.0.0.1:4111/callback' };
  expect((await active.request(route, bob.accessToken, body)).status).toBe(403);
  expect(providerCalls).toBe(0);
  const response = await active.request(route, alice.accessToken, body);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ accessToken: 'SYNTHETIC_ACCESS', refreshToken: 'SYNTHETIC_REFRESH' });
  expect(providerCalls).toBe(1);
  await active.request('/api/auth/logout', alice.accessToken, { refreshToken: alice.refreshToken });
  expect((await active.request(route, alice.accessToken, body)).status).toBe(401);
  expect(providerCalls).toBe(1);
  await active.runtime.close();
  const restarted = await fixture(initial.root, false, undefined, { oauthConfigurationFile: filename });
  expect((await restarted.request(route, alice.accessToken, body)).status).toBe(401);
  expect(providerCalls).toBe(1);
  await restarted.runtime.close();
  await writeFile(filename, JSON.stringify({ ...config, region: 'global' }), { mode: 0o600 });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  const degraded = await fixture(initial.root, false, undefined, { oauthConfigurationFile: filename });
  const pair = await assertLoginAndDevice(degraded, 'oauth-config-degraded');
  expect((await degraded.request(route, '', body)).status).toBe(401);
  const failure = await degraded.request(route, pair.accessToken, body);
  expect(failure.status).toBe(503);
  expect(await failure.json()).toMatchObject({ error: { code: 'BROKER_UNAVAILABLE' } });
  expect(providerCalls).toBe(1);
  expect(errors.mock.calls).toEqual([['OLUME OAuth 授权服务启动失败，仅该服务暂停。']]);
  await degraded.runtime.close();
  await expect(access(path.join(initial.root, 'service.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(createCloudRuntime({ config: initial.config, gateway: initial.gateway, oauthConfigurationFile: filename, oauthBroker: {} })).rejects.toThrow('OAUTH_CONFIG_CONFLICT');
});

test('托管语音默认关闭，显式配置绑定真实会员；注销终止WS且重启不恢复旧票据', async () => {
  const initial = await fixture();
  const alice = await initial.login('alice', 'voice-a');
  const bob = await initial.login('bob', 'voice-b');
  expect((await initial.request('/api/voice/sessions', alice.accessToken, voiceBody)).status).toBe(503);
  await initial.runtime.close();
  let socketCalls = 0;
  let refineCalls = 0;
  const supplier = createServer(async (req, res) => {
    expect(req.headers.authorization).toBe('Bearer SYNTHETIC_REFINER_SECRET');
    const chunks: Buffer[] = []; for await (const part of req) chunks.push(Buffer.from(part));
    expect(JSON.parse(Buffer.concat(chunks).toString()).model).toBe('synthetic-refiner');
    refineCalls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"SYNTHETIC"}}]}\n\ndata: [DONE]\n\n');
  });
  const sockets = new WebSocketServer({ server: supplier });
  sockets.on('connection', (client, req) => {
    expect(req.headers.authorization).toBe('Bearer SYNTHETIC_ASR_SECRET');
    socketCalls++; client.on('error', () => {});
    client.on('message', (bytes, binary) => client.send(bytes, { binary }));
  });
  supplier.listen(0, '127.0.0.1'); await once(supplier, 'listening');
  cleanup.push(async () => {
    for (const client of sockets.clients) client.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await new Promise<void>(resolve => supplier.close(() => resolve()));
  });
  const address = supplier.address(); if (!address || typeof address === 'string') throw new Error('缺少合成端口');
  const configuration = syntheticSpeechConfiguration(initial.config.publicUrl);
  configuration.allowedMembershipIds = [alice.membership.id];
  configuration.asr['litellm-qwen3-asr-flash-realtime'].url = `ws://127.0.0.1:${address.port}/realtime`;
  configuration.refiner.url = `http://127.0.0.1:${address.port}/chat`;
  const filename = path.join(initial.root, 'voice.json');
  await writeFile(filename, JSON.stringify(configuration), { mode: 0o600 });
  const active = await fixture(initial.root, false, undefined, { speechConfigurationFile: filename });
  expect((await active.request('/api/voice/sessions', bob.accessToken, voiceBody)).status).toBe(403);
  expect((await active.request('/api/voice/sessions', '', voiceBody)).status).toBe(401);
  expect(socketCalls).toBe(0); expect(refineCalls).toBe(0);
  const created = await active.request('/api/voice/sessions', alice.accessToken, voiceBody);
  expect(created.status).toBe(200);
  const session = await created.json();
  const wsUrl = active.base.replace('http', 'ws') + new URL(session.asr.websocketUrl).pathname;
  const client = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${session.ticket}` } });
  client.on('error', () => {}); cleanup.push(async () => client.terminate());
  await once(client, 'open');
  const message = once(client, 'message'); client.send(Buffer.from('SYNTHETIC_AUDIO_BYTES'));
  expect(String((await message)[0])).toBe('SYNTHETIC_AUDIO_BYTES');
  const refined = await active.request(`/api/voice/sessions/${session.sessionId}/refine?provider=auto`, alice.accessToken, refineBody);
  expect(refined.status).toBe(200); expect(await refined.text()).toContain('SYNTHETIC');
  expect(socketCalls).toBe(1); expect(refineCalls).toBe(1);
  const closed = once(client, 'close');
  await active.request('/api/auth/logout', alice.accessToken, { refreshToken: alice.refreshToken });
  expect((await closed)[0]).toBe(1008);
  expect((await active.request('/api/voice/sessions', alice.accessToken, voiceBody)).status).toBe(401);
  await active.runtime.close();
  const restarted = await fixture(initial.root, false, undefined, { speechConfigurationFile: filename });
  const fresh = await restarted.login('alice', 'voice-new-session');
  expect((await restarted.request(`/api/voice/sessions/${session.sessionId}/refine?provider=auto`, fresh.accessToken, refineBody)).status).toBe(404);
  await restarted.runtime.close();
  await writeFile(filename, JSON.stringify({ ...configuration, region: 'global' }));
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  const degraded = await fixture(initial.root, false, undefined, { speechConfigurationFile: filename });
  const pair = await assertLoginAndDevice(degraded, 'speech-config-degraded');
  const failure = await degraded.request('/api/voice/sessions', pair.accessToken, voiceBody);
  expect(failure.status).toBe(503);
  expect(await failure.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
  const denied = new WebSocket(degraded.base.replace('http:', 'ws:') +
    `/api/voice/sessions/${randomUUID()}/asr`, { headers: { Authorization: 'Bearer synthetic-ticket' } });
  denied.on('error', () => {});
  const [, reply] = await once(denied, 'unexpected-response');
  expect(reply.statusCode).toBe(503);
  reply.resume();
  denied.terminate();
  expect(socketCalls).toBe(1);
  expect(refineCalls).toBe(1);
  expect(errors.mock.calls).toEqual([['OLUME 托管语音启动失败，仅该服务暂停。']]);
  await degraded.runtime.close();
  await expect(access(path.join(initial.root, 'service.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 15000);

test('OAuth broker 在统一入口默认关闭，缺登录不进入服务商', async () => {
  const f = await fixture();
  const route = '/api/integrations/feishu/oauth/exchange';
  expect((await f.request(route, '', {})).status).toBe(401);
  const pair = await f.login('alice', 'broker-default');
  const response = await f.request(route, pair.accessToken, {});
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: 'BROKER_UNAVAILABLE' } });
});

test('OAuth broker 共用真实 PKCE 会话，撤销期间的服务商结果不能返回', async () => {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let refreshes = 0;
  const f = await fixture(undefined, false, undefined, { oauthBroker: {
    authorize: async principal => principal.region === 'cn',
    providers: { feishu: {
      redirectUris: ['http://127.0.0.1:49152/oauth/callback'], requirePkce: true,
      async exchange() { entered(); await waiting; return { accessToken: 'SYNTHETIC_PROVIDER_TOKEN' }; },
      async refresh() { refreshes++; return { accessToken: 'SYNTHETIC_REFRESHED', refreshToken: 'SYNTHETIC_ROTATED' }; },
    } },
  } });
  const pair = await f.login('alice', 'broker-enabled');
  const refreshRoute = '/api/integrations/feishu/oauth/refresh';
  const success = await f.request(refreshRoute, pair.accessToken, { refreshToken: 'SYNTHETIC_OLD' });
  expect(success.status).toBe(200);
  expect(await success.json()).toEqual({ accessToken: 'SYNTHETIC_REFRESHED', refreshToken: 'SYNTHETIC_ROTATED' });
  const pending = f.request('/api/integrations/feishu/oauth/exchange', pair.accessToken, {
    code: 'SYNTHETIC_CODE', redirectUri: 'http://127.0.0.1:49152/oauth/callback', codeVerifier: 'v'.repeat(64),
  });
  await started;
  expect((await f.request('/api/auth/logout', pair.accessToken, {})).status).toBe(200);
  release();
  const revoked = await pending;
  expect(revoked.status).toBe(401);
  expect(await revoked.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  expect((await f.request(refreshRoute, pair.accessToken, { refreshToken: 'SYNTHETIC_ROTATED' })).status).toBe(401);
  expect(refreshes).toBe(1);
});

test('OAuth broker 跟随统一宿主关闭取消在途操作并释放账户锁', async () => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let aborted = false;
  const f = await fixture(undefined, false, undefined, { oauthBroker: {
    authorize: async () => true,
    providers: { jira: {
      redirectUris: ['http://127.0.0.1:49152/oauth/callback'], requirePkce: false,
      async exchange() { throw Error('不应调用exchange'); },
      async refresh(_token, signal) {
        entered();
        await new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => {
          aborted = true; reject(Error('SYNTHETIC_CANCELLED'));
        }, { once: true }));
        return { accessToken: 'UNREACHABLE' };
      },
    } },
  } });
  const pair = await f.login('alice', 'broker-shutdown');
  const pending = f.request('/api/integrations/jira/oauth/refresh', pair.accessToken, { refreshToken: 'SYNTHETIC_REFRESH' });
  await started;
  await f.runtime.close();
  expect(aborted).toBe(true);
  expect((await pending).status).toBe(503);
  await expect(access(path.join(f.root, 'service.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('SkillHub 使用账户正本会员而非 JWT sub，注销后票据失效并关闭审核锁', async () => {
  const f = await fixture(undefined, false, undefined, { skillHub: true });
  const pair = await f.login('alice', 'skillhub-owner');
  const route = '/api/skills-hub/skills/publish/init';
  expect((await f.request(route, '', { slug: 'runtime-skill' })).status).toBe(401);
  const initialized = await f.request(route, pair.accessToken, { slug: 'runtime-skill' });
  expect(initialized.status).toBe(200);
  const upload = await initialized.json();
  const claim = JSON.parse(Buffer.from(new URL(upload.uploadUrl).searchParams.get('ticket')!.split('.')[0], 'base64url').toString());
  expect(claim.membership).toEqual({ id: pair.membership.id, kind: 'personal' });
  expect(claim.principal.ownerId).not.toBe(pair.membership.id);
  expect((await f.request('/api/auth/logout', pair.accessToken, {})).status).toBe(200);
  const url = new URL(upload.uploadUrl);
  expect((await f.http(url.pathname + url.search, { method: 'PUT', body: 'SYNTHETIC_BYTES' })).status).toBe(403);
  expect((await f.request('/api/skills-hub/users/published', pair.accessToken)).status).toBe(401);
  await access(path.join(f.root, 'skillhub/review.sock'));
  await f.runtime.close();
  for (const file of ['service.lock', 'skillhub/.writer.lock', 'skillhub/review.sock'])
    await expect(access(path.join(f.root, file))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('统一市场入口使用真实会员身份并跟随会话撤销，关闭时清理审核socket和市场锁', async () => {
  const f = await fixture(undefined, false, undefined, { pluginMarket: true });
  const route = '/api/plugin-contributions/preflight?ghostId=runtime-plugin&version=1.0.0';
  expect((await f.request(route, '')).status).toBe(401);
  const pair = await f.login('alice', 'market-desktop');
  const response = await f.request(route, pair.accessToken);
  expect(response.status).toBe(200);
  expect((await response.json()).subject).toEqual({ authority: f.config.publicUrl, membershipId: pair.membership.id });
  expect((await f.request('/api/auth/logout', pair.accessToken, {})).status).toBe(200);
  expect((await f.request(route, pair.accessToken)).status).toBe(401);
  await access(path.join(f.root, 'plugin-market/review.sock'));
  await f.runtime.close();
  for (const file of ['service.lock', 'plugin-market/.writer.lock', 'plugin-market/review.sock'])
    await expect(access(path.join(f.root, file))).rejects.toMatchObject({ code: 'ENOENT' });
});

test.each([
  { directory: 'plugin-market', label: '插件市场', endpoint: '/api/plugin-contributions/preflight?ghostId=runtime-plugin&version=1.0.0',
    otherEndpoint: '/api/skills-hub/users/published', error: 'STORAGE_UNAVAILABLE' },
  { directory: 'skillhub', label: '技能市场', endpoint: '/api/skills-hub/users/published',
    otherEndpoint: '/api/plugin-contributions/preflight?ghostId=runtime-plugin&version=1.0.0', error: 'SERVICE_UNAVAILABLE' },
])('$label 快照与审核入口各自失败时，登录、设备及另一市场可用', async (market) => {
  const temporary = process.platform === 'win32' ? os.tmpdir() : '/tmp';
  const root = await mkdtemp(path.join(temporary, 'olume-cloud-market-fault-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, market.directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  for (const name of ['state.json', 'review.sock']) {
    const damaged = path.join(directory, name);
    const contents = 'SYNTHETIC_CORRUPTION_MARKER';
    await writeFile(damaged, contents, { mode: 0o600 });
    const service = await fixture(root, false, undefined, { pluginMarket: true, skillHub: true });
    const pair = await assertLoginAndDevice(service, 'market-fault-' + name);
    const response = await service.request(market.endpoint, pair.accessToken);
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ error: { code: market.error } });
    expect((await service.request(market.otherEndpoint, pair.accessToken)).status).toBe(200);
    expect(await readFile(damaged, 'utf8')).toBe(contents);
    await expect(access(path.join(directory, '.writer.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    await service.runtime.close();
    await rm(damaged);
  }
  expect(errors.mock.calls).toEqual(Array.from({ length: 2 }, () => [`OLUME ${market.label}启动失败，仅该服务暂停。`]));
  const restored = await fixture(root, false, undefined, { pluginMarket: true, skillHub: true });
  const pair = await assertLoginAndDevice(restored, 'market-restored');
  const response = await restored.request(market.endpoint, pair.accessToken);
  expect(response.status, JSON.stringify({ body: await response.text(), log: errors.mock.calls })).toBe(200);
});

test('账户密文、必需名片钥匙仍阻止不完整启动且释放实例锁', async () => {
  const first = await fixture();
  await first.login('alice', 'required-startup');
  await first.runtime.close();
  const accountFile = path.join(first.root, 'state.enc');
  const original = await readFile(accountFile);
  const start = () => createCloudRuntime({ config: first.config, gateway: first.gateway });
  await writeFile(accountFile, 'SYNTHETIC_CORRUPTION');
  await expect(start()).rejects.toThrow();
  await expect(access(path.join(first.root, 'service.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(accountFile, original);
  const marker = path.join(first.root, KEYRING_MARKER);
  await writeFile(marker, 'SYNTHETIC_REQUIRED_KEYRING', { mode: 0o600 });
  await expect(start()).rejects.toThrow();
  await expect(access(path.join(first.root, KEYRING_FILE))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(access(path.join(first.root, 'service.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  await rm(marker);
  const restored = await fixture(first.root);
  await assertLoginAndDevice(restored, 'required-restored');
});

test('真实账户停用恢复和服务重启后，旧群邀请不复活，新邀请仍可明确接受', async () => {
  const first = await fixture();
  const alice = await first.login('alice', 'invite-desktop');
  const bob = await first.login('bob', 'invite-phone');
  const bot = await (await first.request('/v1/actors', alice.accessToken, {
    operationId: 'invite-bot', kind: 'bot', externalId: 'invite-bot', name: '合成伙伴',
  })).json();
  const group = await (await first.request('/v1/conversations', alice.accessToken, {
    operationId: 'invite-group', kind: 'group', name: '真实账户邀请', participants: [bot.id],
  })).json();
  const route = `/v1/conversations/${group.id}/invite-links`;
  const created = await first.request(route, alice.accessToken, { operationId: 'invite-create' });
  expect(created.status).toBe(200);
  const invite = await created.json();
  expect((await first.request('/v1/invite-links/preview', bob.accessToken, { token: invite.token })).status).toBe(200);
  expect((await first.request(`/v1/conversations/${group.id}/snapshot`, bob.accessToken)).status).toBe(404);
  const profile = await (await first.request('/v1/me', alice.accessToken)).json();
  const accountId = profile.actor.externalId;
  expect(typeof accountId).toBe('string');
  await first.runtime.close();
  const maintenance = path.join(first.root, 'synthetic-maintenance.env');
  await writeFile(maintenance, Object.entries(first.env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n'), { mode: 0o600 });
  const change = (command: string) => runAccountLifecycleOperation([command, maintenance], Readable.from([JSON.stringify({ accountId })]));
  await change('account-disable');
  const disabled = await fixture(first.root);
  expect((await disabled.request('/v1/me', alice.accessToken)).status).toBe(401);
  for (const action of ['preview', 'accept']) {
    const response = await disabled.request(`/v1/invite-links/${action}`, bob.accessToken, {
      token: invite.token, ...(action === 'accept' ? { operationId: 'disabled-accept' } : {}),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'INVITATION_UNAVAILABLE' } });
  }
  await disabled.runtime.close();
  await change('account-enable');
  const enabled = await fixture(first.root);
  const renewed = await enabled.login('alice', 'invite-desktop');
  expect((await enabled.request('/v1/me', alice.accessToken)).status).toBe(401);
  expect((await enabled.request('/v1/invite-links/preview', bob.accessToken, { token: invite.token })).status).toBe(409);
  expect((await enabled.request(route, renewed.accessToken, { operationId: 'invite-create' })).status).toBe(409);
  const fresh = await enabled.request(route, renewed.accessToken, { operationId: 'invite-reissue' });
  expect(fresh.status).toBe(200);
  const next = await fresh.json();
  expect(next.token).not.toBe(invite.token);
  const accepted = await enabled.request('/v1/invite-links/accept', bob.accessToken, { token: next.token, operationId: 'fresh-accept' });
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ groupId: group.id });
  expect((await enabled.request(`/v1/conversations/${group.id}/snapshot`, bob.accessToken)).status).toBe(200);
});

test('真实账户群聊按讨论计划顺序领取，重启恢复剩余步骤且完成状态符合原客户端', async () => {
  const f = await fixture();
  const account = await f.login('alice', 'plan-desktop');
  const call = async (route: string, body?: unknown, actor?: string, active = f, token = account.accessToken) => {
    const response = await active.http('/v1' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(actor ? { 'x-chat-actor': actor } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  expect((await call('/me')).capabilities.groupSingleSpeaker).toBe(1);
  const bots: string[] = [];
  for (let i = 0; i < 2; i++) {
    const bot = await call('/actors', { operationId: `plan-bot-${i}`, kind: 'bot', externalId: `plan-${i}`, name: `合成伙伴${i}` });
    bots.push(bot.id);
    expect((await f.http(`/v1/actors/${bot.id}`, { method: 'PATCH', headers: {
      Authorization: `Bearer ${account.accessToken}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ homeDeviceId: 'plan-desktop', expectedHomeDeviceId: null }) })).status).toBe(200);
  }
  const group = await call('/conversations', { operationId: 'plan-group', kind: 'group', name: '恢复讨论', participants: bots });
  await call(`/conversations/${group.id}/messages`, { operationId: 'plan-message', content: [{ type: 'text', text: '合成讨论' }] });
  const [plan] = await call(`/conversations/${group.id}/plans`);
  expect(plan).toMatchObject({ kind: 'talk', status: 'running', current_step: 0 });
  const claim = { operationId: randomUUID(), executorId: 'plan-host', accessPolicyVersion: 1, planVersion: 1 };
  expect((await call('/executions/claim', claim, bots[1])).execution).toBeNull();
  const first = (await call('/executions/claim', { ...claim, operationId: randomUUID() }, bots[0])).execution;
  expect(first).toMatchObject({ plan_id: plan.id, plan_step: 0 });
  expect(await call(`/conversations/${group.id}/executions/${first.id}`, {
    operationId: 'plan-first-complete', executorId: 'plan-host', epoch: first.epoch,
    action: 'complete', content: [{ type: 'text', text: '第一步完成' }],
  }, bots[0])).toMatchObject({ status: 'succeeded' });
  await f.runtime.close();
  const restored = await fixture(f.root);
  const renewed = await restored.login('alice', 'plan-desktop');
  const second = (await call('/executions/claim', { ...claim, operationId: randomUUID() }, bots[1], restored, renewed.accessToken)).execution;
  expect(second).toMatchObject({ plan_id: plan.id, plan_step: 1 });
  expect(await call(`/conversations/${group.id}/executions/${second.id}`, {
    operationId: 'plan-second-complete', executorId: 'plan-host', epoch: second.epoch, action: 'complete',
  }, bots[1], restored, renewed.accessToken)).toMatchObject({ status: 'succeeded' });
  expect((await call(`/conversations/${group.id}/plans`, undefined, undefined, restored, renewed.accessToken))[0])
    .toMatchObject({ id: plan.id, status: 'done', current_step: 1 });
});

test('推送配置与真实会话接线：持久注册恢复，注销接收设备后不再发送', async () => {
  const sessions = new Set<Http2Session>();
  const delivered: string[] = [];
  const provider = createHttp2Server();
  provider.on('session', (session) => { sessions.add(session); session.once('close', () => sessions.delete(session)); });
  provider.on('stream', (stream, headers) => {
    stream.on('error', () => undefined);
    stream.resume();
    stream.on('end', () => {
      delivered.push(String(headers[':path']));
      stream.respond({ ':status': 200 }); stream.end();
      provider.emit('synthetic-notification');
    });
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  cleanup.push(async () => {
    for (const session of sessions) session.destroy();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  });
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('合成provider未监听');
  const configRoot = await mkdtemp(path.join(os.tmpdir(), 'olume-push-config-'));
  cleanup.push(() => rm(configRoot, { recursive: true, force: true }));
  const pushConfigurationFile = path.join(configRoot, 'push.json');
  const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  await writeFile(pushConfigurationFile, JSON.stringify({ enabled: true, applications: [{
    appVariant: 'cn', environment: 'sandbox', topic: 'cn.olume.synthetic', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey,
  }] }), { mode: 0o600 });
  const push = { pushConfigurationFile, pushTestEndpoint: `http://127.0.0.1:${address.port}` };
  const f = await fixture(undefined, false, undefined, push);
  const phone = await f.login('alice', 'push-phone');
  const register = async (active: typeof f, token: string, deviceToken: string) => {
    expect((await active.http('/api/device-link/push-token', { method: 'PUT', headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ token: deviceToken, platform: 'ios', provider: 'apns', appVariant: 'cn', apnsEnv: 'sandbox' }) })).status).toBe(204);
  };
  await register(f, phone.accessToken, 'ab'.repeat(32));
  await f.runtime.close();
  const restored = await fixture(f.root, false, undefined, push);
  const desktop = await restored.login('alice', 'push-desktop');
  const ws = new WebSocket(restored.base.replace('http:', 'ws:') + '/api/device-link/ws', {
    headers: { Authorization: `Bearer ${desktop.accessToken}` },
  });
  cleanup.push(async () => ws.terminate());
  await once(ws, 'open'); const ack = once(ws, 'message');
  ws.send(JSON.stringify({ v: 1, kind: 'hello', payload: { deviceName: '合成桌面', platform: 'darwin', appVersion: 'test', busy: false, remoteControlEnabled: false } }));
  expect(JSON.parse(String((await ack)[0]))).toMatchObject({ kind: 'hello-ack', payload: { capabilities: ['notify'] } });
  const send = () => ws.send(JSON.stringify({ v: 1, kind: 'notify', id: randomUUID(), payload: {
    category: 'session-done', title: '合成通知', body: '合成内容', deepLink: '/sessions/one?deviceId=push-desktop', collapseId: randomUUID(),
  } }));
  const first = once(provider, 'synthetic-notification', { signal: AbortSignal.timeout(5000) }); send(); await first;
  expect(delivered).toEqual(['/3/device/' + 'ab'.repeat(32)]);
  expect((await restored.request('/api/auth/logout', phone.accessToken, {})).status).toBe(200);
  const activePhone = await restored.login('alice', 'push-active-phone');
  await register(restored, activePhone.accessToken, 'cd'.repeat(32));
  const second = once(provider, 'synthetic-notification', { signal: AbortSignal.timeout(5000) }); send(); await second;
  expect(delivered).toEqual(['/3/device/' + 'ab'.repeat(32), '/3/device/' + 'cd'.repeat(32)]);
});

test('账户中继媒体经真实登录和统一字节入口流式读取，跨账户与撤销拒绝、重启后可重新签名', async () => {
  const f = await fixture();
  const alice = await f.login('alice', 'media-one');
  const bob = await f.login('bob', 'media-other');
  const bytes = Buffer.alloc(20 * 1024, 0x51);
  const put = await (await f.request('/api/device-link/media/presign-put', alice.accessToken,
    { size: bytes.length, ext: 'txt', contentType: 'text/plain' })).json();
  const route = (url: string) => { const parsed = new URL(url); return parsed.pathname + parsed.search; };
  expect((await f.http(route(put.putUrl), { method: 'PUT', body: bytes })).status).toBe(200);
  expect((await f.request('/api/device-link/media/presign-get', bob.accessToken, { key: put.key })).status).toBe(404);
  const get = await (await f.request('/api/device-link/media/presign-get', alice.accessToken, { key: put.key })).json();
  const ranged = await f.http(route(get.getUrl), { headers: { Range: 'bytes=10-25' } });
  expect(ranged.status).toBe(206);
  expect(Buffer.from(await ranged.arrayBuffer())).toEqual(bytes.subarray(10, 26));
  expect((await f.request('/api/auth/logout', alice.accessToken, {})).status).toBe(200);
  expect((await f.http(route(get.getUrl))).status).toBe(403);
  await f.runtime.close();
  const restored = await fixture(f.root);
  const again = await restored.login('alice', 'media-one');
  expect((await restored.http(route(get.getUrl))).status).toBe(403);
  const newGet = await (await restored.request('/api/device-link/media/presign-get', again.accessToken, { key: put.key })).json();
  expect(Buffer.from(await (await restored.http(route(newGet.getUrl))).arrayBuffer())).toEqual(bytes);
});

test('统一宿主将可信回环代理开关接到真实授权限流，来源各自独立', async () => {
  const f = await fixture(undefined, true);
  const target = '/api/auth/account/authorize?' + new URLSearchParams({
    client_type: 'mobile', device_id: 'proxy-integration', client_state: 'synthetic-state',
    code_challenge_method: 'S256', code_challenge: digest('synthetic-verifier'), redirect_uri: 'olumecn://auth',
  });
  const authorize = async (address: string) => {
    const response = await f.http(target, { headers: { 'X-Real-IP': address } });
    await response.body?.cancel();
    return response.status;
  };
  for (let index = 0; index < 60; index++) expect(await authorize('198.51.100.10')).toBe(200);
  expect(await authorize('198.51.100.10')).toBe(429);
  expect(await authorize('198.51.100.11')).toBe(200);
});

test('统一宿主从显式文件下发 TURN，未配置保持空列表，退出后不能再领取', async () => {
  const unconfigured = await fixture();
  const noTurnAccount = await unconfigured.login('alice', 'without-turn');
  expect(await (await unconfigured.request('/api/device-link/ice-servers', noTurnAccount.accessToken)).json())
    .toEqual({ iceServers: [], expiresAt: null });
  const filename = path.join(unconfigured.root, 'synthetic-turn.json');
  const secret = 'synthetic-turn-secret-for-integration';
  await writeFile(filename, JSON.stringify({
    enabled: true, urls: ['turn:turn.test.invalid:3478?transport=udp'], sharedSecret: secret, ttlSeconds: 600,
  }), { mode: 0o600 });
  const f = await fixture(undefined, false, filename);
  const login = await f.login('alice', 'with-turn');
  const response = await f.request('/api/device-link/ice-servers', login.accessToken);
  const body = await response.text();
  expect(response.status).toBe(200);
  expect(body).not.toContain(secret);
  expect(JSON.parse(body)).toMatchObject({
    iceServers: [{ urls: ['turn:turn.test.invalid:3478?transport=udp'], username: expect.any(String), credential: expect.any(String) }],
    expiresAt: expect.any(String),
  });
  expect((await f.request('/api/auth/logout', login.accessToken, {})).status).toBe(200);
  expect((await f.request('/api/device-link/ice-servers', login.accessToken)).status).toBe(401);
});

test('TURN 文件无效时凭据路由失败关闭，账户与设备中继仍运行', async () => {
  const initial = await fixture();
  await initial.runtime.close();
  const filename = path.join(initial.root, 'invalid-turn.json');
  await writeFile(filename, JSON.stringify({ enabled: true, sharedSecret: 'too-short' }), { mode: 0o600 });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  const degraded = await fixture(initial.root, false, filename);
  const pair = await assertLoginAndDevice(degraded, 'turn-fault');
  const route = '/api/device-link/ice-servers';
  expect((await degraded.request(route, '')).status).toBe(401);
  const reply = await degraded.request(route, pair.accessToken);
  expect(reply.status).toBe(503);
  expect(await reply.json()).toEqual({ error: 'SERVICE_UNAVAILABLE' });
  expect(errors.mock.calls).toEqual([['OLUME TURN 凭据配置启动失败，仅该服务暂停。']]);
});

test('APNs 配置与推送密文故障不影响登录，推送拒绝注册并保留原文件', async () => {
  const initial = await fixture();
  const register = (f: typeof initial, token: string) => f.http('/api/device-link/push-token', {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'ab'.repeat(32), platform: 'ios', provider: 'apns', appVariant: 'cn', apnsEnv: 'sandbox' }),
  });
  const initialPair = await assertLoginAndDevice(initial, 'push-unconfigured');
  expect((await register(initial, initialPair.accessToken)).status).toBe(501);
  await initial.runtime.close();
  const filename = path.join(initial.root, 'invalid-push.json');
  await writeFile(filename, JSON.stringify({ enabled: true, applications: [] }), { mode: 0o600 });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  const invalidConfig = await fixture(initial.root, false, undefined, { pushConfigurationFile: filename });
  const configPair = await assertLoginAndDevice(invalidConfig, 'push-config-fault');
  expect((await register(invalidConfig, configPair.accessToken)).status).toBe(503);
  await invalidConfig.runtime.close();

  const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  await writeFile(filename, JSON.stringify({ enabled: true, applications: [{
    appVariant: 'cn', environment: 'sandbox', topic: 'cn.olume.synthetic', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey,
  }] }));
  const ciphertext = path.join(initial.root, 'device-link/push-tokens.enc');
  const damaged = 'SYNTHETIC_CORRUPTED_PUSH_TOKENS';
  await writeFile(ciphertext, damaged, { mode: 0o600 });
  const invalidState = await fixture(initial.root, false, undefined, { pushConfigurationFile: filename });
  const statePair = await assertLoginAndDevice(invalidState, 'push-state-fault');
  expect((await register(invalidState, '')).status).toBe(401);
  const reply = await register(invalidState, statePair.accessToken);
  expect(reply.status).toBe(503);
  expect(await reply.json()).toEqual({ error: 'SERVICE_UNAVAILABLE' });
  expect(await readFile(ciphertext, 'utf8')).toBe(damaged);
  expect(errors.mock.calls).toEqual([
    ['OLUME APNs 推送配置启动失败，仅该服务暂停。'],
    ['OLUME APNs 推送状态无法读取，仅推送暂停。'],
  ]);
});

async function connect(base: string, token: string, platform = 'darwin') {
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/api/device-link/ws', { headers: { Authorization: `Bearer ${token}` } });
  cleanup.push(async () => { socket.terminate(); });
  await once(socket, 'open');
  const ready = once(socket, 'message');
  socket.send(JSON.stringify({ v: 1, kind: 'hello', payload: {
    deviceName: '合成电脑', platform, appVersion: 'test', busy: false, remoteControlEnabled: true,
  } }));
  const [message] = await ready;
  expect(JSON.parse(String(message)).kind).toBe('hello-ack');
  return socket;
}

async function assertLoginAndDevice(f: Awaited<ReturnType<typeof fixture>>, deviceId: string) {
  expect((await f.http('/healthz')).status).toBe(200);
  const pair = await f.login('alice', deviceId);
  await connect(f.base, pair.accessToken);
  const listed = await f.request('/api/device-link/devices', pair.accessToken);
  expect(listed.status).toBe(200);
  expect((await listed.json()).devices).toContainEqual(expect.objectContaining({ deviceId, online: true }));
  return pair;
}

test('插件主机沿用统一宿主的 PKCE 会话，重启保留选机，退出和同名设备重登不能续租', async () => {
  const before = await fixture();
  const alice = await assertLoginAndDevice(before, 'automation-pc');
  const bob = await before.login('bob', 'automation-pc');
  await connect(before.base, bob.accessToken);
  const endpoint = '/api/device-link/plugin-automation-host';
  const key = 'org.acme/contacts';
  const query = endpoint + '?key=' + encodeURIComponent(key);
  const run = { key, action: 'acquire', runId: 'synthetic' };
  const phone = await before.login('alice', 'automation-mobile');
  await connect(before.base, phone.accessToken, 'ios');
  expect((await before.request(query, phone.accessToken)).status).toBe(403);
  expect((await before.http(query)).status).toBe(401);
  const result = await before.http(endpoint, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${alice.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, revision: 0, useThisDevice: true }),
  });
  expect(await result.json()).toMatchObject({ revision: 1, deviceId: 'automation-pc', isPrimary: true });
  expect(await (await before.request(query, bob.accessToken)).json()).toMatchObject({ revision: 0, selected: false });
  expect(await (await before.request(endpoint + '/run', alice.accessToken, run)).json()).toMatchObject({ granted: true });
  await before.runtime.close();

  const after = await fixture(before.root);
  const renew = (token: string) => after.request(endpoint + '/run', token, { ...run, action: 'renew' });
  expect(await (await renew(alice.accessToken)).json()).toMatchObject({ granted: true });
  expect((await after.request('/api/auth/logout', alice.accessToken, {})).status).toBe(200);
  expect((await renew(alice.accessToken)).status).toBe(401);
  const replacement = await assertLoginAndDevice(after, 'automation-pc');
  expect(await (await after.request(query, replacement.accessToken)).json())
    .toMatchObject({ revision: 1, selected: false, deviceId: null });
  expect(await (await renew(replacement.accessToken)).json()).toEqual({ granted: false, validForMs: 0 });
});

test('同端口登录签发的身份可访问设备和伙伴，退出立即同时撤销并断开中继', async () => {
  const f = await fixture();
  expect((await f.http('/healthz')).status).toBe(200);
  expect((await f.http('/api/device-link/devices')).status).toBe(401);
  expect((await f.http('/v1/me')).status).toBe(401);
  const alice = await f.login('alice', 'desktop-one');
  const bob = await f.login('bob', 'desktop-two');
  const socket = await connect(f.base, alice.accessToken);
  const directory = await (await f.request('/api/device-link/devices', alice.accessToken)).json();
  expect(directory.devices).toHaveLength(1);
  expect(directory.devices[0]).toMatchObject({ deviceId: 'desktop-one', isSelf: true, online: true });
  expect((await (await f.request('/api/device-link/devices', bob.accessToken)).json()).devices).toEqual([]);
  const profile = await (await f.request('/v1/me', alice.accessToken)).json();
  const other = await (await f.request('/v1/me', bob.accessToken)).json();
  expect(profile.actor.id).not.toBe(other.actor.id);
  const closed = once(socket, 'close');
  expect((await f.request('/api/auth/logout', alice.accessToken, {})).status).toBe(200);
  socket.send(JSON.stringify({ v: 1, kind: 'ping' }));
  await closed;
  expect((await f.request('/api/device-link/devices', alice.accessToken)).status).toBe(401);
  expect((await f.request('/v1/me', alice.accessToken)).status).toBe(401);
  expect((await f.request('/v1/me', bob.accessToken)).status).toBe(200);
});

test('真实账户资料、附件字节与远端主力通过统一宿主接线，跨 owner 和退出后访问被拒绝', async () => {
  const f = await fixture();
  const alice = await f.login('alice', 'desktop-one');
  const second = await f.login('alice', 'desktop-two');
  const bob = await f.login('bob', 'bob-desktop');
  await connect(f.base, second.accessToken);
  await connect(f.base, bob.accessToken);
  const json = (route: string, method: string, body: unknown, actor?: string) => f.http(route, {
    method,
    headers: { Authorization: `Bearer ${alice.accessToken}`, 'Content-Type': 'application/json',
      ...(actor ? { 'X-Chat-Actor': actor } : {}) },
    body: JSON.stringify(body),
  });
  const me = await (await f.request('/v1/me', alice.accessToken)).json();
  expect(me.actor.name).toBe('alice');
  const botResponse = await json('/v1/actors', 'POST', {
    operationId: 'bot', kind: 'bot', externalId: 'integrated-bot', name: '合成伙伴',
  });
  expect(botResponse.status).toBe(200);
  const bot = (await botResponse.json()).id as string;
  expect((await json(`/v1/actors/${bot}`, 'PATCH', {
    homeDeviceId: 'desktop-one', expectedHomeDeviceId: null,
  })).status).toBe(200);
  expect((await json('/v1/preferences', 'POST', {
    operationId: 'profile', key: 'companion.profile.v1', expectedRevision: 0,
    value: { name: '合成伙伴', description: '', soul: '', systemPrompt: '', user: '' },
  }, bot)).status).toBe(200);
  expect((await json(`/v1/actors/${bot}`, 'PATCH', {
    homeDeviceId: 'bob-desktop', expectedHomeDeviceId: 'desktop-one',
  })).status).toBe(403);
  expect((await json(`/v1/actors/${bot}`, 'PATCH', {
    homeDeviceId: 'desktop-two', expectedHomeDeviceId: 'desktop-one',
  })).status).toBe(200);
  const roomResponse = await json('/v1/conversations', 'POST', {
    operationId: 'room', kind: 'direct', name: '合成对话', participants: [bot], sourceId: bot,
  });
  expect(roomResponse.status).toBe(200);
  const room = (await roomResponse.json()).id as string;
  const bytes = 'x'.repeat(20 * 1024);
  const prepared = await json(`/v1/conversations/${room}/media`, 'POST', {
    operationId: 'attachment', name: 'synthetic.txt', type: 'text/plain', size: Buffer.byteLength(bytes),
  });
  expect(prepared.status).toBe(200);
  const media = await prepared.json() as { id: string; uploadUrl: string };
  const uploadUrl = new URL(media.uploadUrl);
  expect(uploadUrl.origin).toBe(f.config.publicUrl);
  // 仅传输适配到动态 loopback 端口，签名路径和票据不改；证明正文未被账户 16KiB 读取器截断。
  expect((await f.http(uploadUrl.pathname + uploadUrl.search, {
    method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: bytes,
  })).status).toBe(200);
  expect((await json(`/v1/conversations/${room}/media/${media.id}/complete`, 'POST', { operationId: 'seal' })).status).toBe(200);
  expect((await json(`/v1/conversations/${room}/messages`, 'POST', {
    operationId: 'message', content: [{ type: 'media', mediaId: media.id }],
  })).status).toBe(200);
  const metadataRoute = `/v1/conversations/${room}/media/${media.id}`;
  expect((await f.request(metadataRoute, bob.accessToken)).status).toBe(404);
  const metadata = await (await f.request(metadataRoute, alice.accessToken)).json();
  const download = new URL(metadata.url);
  expect(await (await f.http(download.pathname + download.search)).text()).toBe(bytes);
  expect((await f.request('/api/auth/logout', alice.accessToken, {})).status).toBe(200);
  expect((await f.http(download.pathname + download.search)).status).toBe(401);
  expect((await f.request('/v1/me', second.accessToken)).status).toBe(200);
});

test('单实例锁拒绝双开，关闭后同一数据重启恢复伙伴身份且设备不伪报在线', async () => {
  const first = await fixture();
  const tokens = await first.login('alice', 'desktop-one');
  await connect(first.base, tokens.accessToken);
  const profile = await (await first.request('/v1/me', tokens.accessToken)).json();
  await expect(createCloudRuntime({ config: first.config, gateway: first.gateway })).rejects.toThrow();
  await first.runtime.close();
  await first.runtime.close();
  const restarted = await fixture(first.root);
  expect((await (await restarted.request('/v1/me', tokens.accessToken)).json()).actor.id).toBe(profile.actor.id);
  const directory = await (await restarted.request('/api/device-link/devices', tokens.accessToken)).json();
  expect(directory.devices[0]).toMatchObject({ deviceId: 'desktop-one', online: false });
});

test('移除设备原子撤销目标身份与云访问，其他设备保留且只有重新登录可登记', async () => {
  const f = await fixture();
  const target = await f.login('alice', 'desktop-one');
  const controller = await f.login('alice', 'controller');
  const outsider = await f.login('bob', 'outsider');
  const socket = await connect(f.base, target.accessToken);
  const remove = (token: string) => f.http('/api/device-link/devices/desktop-one', {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
  });
  expect((await remove(outsider.accessToken)).status).toBe(404);
  const closed = once(socket, 'close');
  expect((await remove(controller.accessToken)).status).toBe(200);
  expect((await closed)[0]).toBe(4410);
  expect((await f.request('/v1/me', target.accessToken)).status).toBe(401);
  expect((await f.request('/api/device-link/devices', target.accessToken)).status).toBe(401);
  expect((await f.request('/api/auth/refresh', '', { refreshToken: target.refreshToken, deviceId: 'desktop-one' })).status).toBe(401);
  expect((await f.request('/v1/me', controller.accessToken)).status).toBe(200);
  const loggedInAgain = await f.login('alice', 'desktop-one');
  await connect(f.base, loggedInAgain.accessToken);
  expect((await f.request('/v1/me', loggedInAgain.accessToken)).status).toBe(200);
});


test('伙伴快照损坏导致部分启动失败时释放锁，修复合成快照后可重开', async () => {
  const first = await fixture();
  await first.runtime.close();
  const directory = path.join(first.root, 'companions');
  await mkdir(directory, { recursive: true });
  const state = path.join(directory, 'state.json');
  await writeFile(state, '{"version":1,"owners":[]}');
  await expect(createCloudRuntime({ config: first.config, gateway: first.gateway })).rejects.toThrow();
  await expect(access(path.join(first.root, 'service.lock'))).rejects.toThrow();
  await expect(access(path.join(directory, '.writer.lock'))).rejects.toThrow();
  await rm(state);
  const restarted = await fixture(first.root);
  expect((await restarted.http('/healthz')).status).toBe(200);
});

test('模型授权桥端口不可用时保留登录与续期，模型路由继续拒绝回落', async () => {
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  cleanup.push(() => new Promise<void>(resolve => occupied.close(() => resolve())));
  const address = occupied.address();
  if (!address || typeof address === 'string') throw new Error('没有可用的合成占用端口');
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  const f = await fixture(undefined, false, undefined, {
    modelBridge: { key: Buffer.alloc(32, 13).toString('base64url'), port: address.port },
  });
  expect(f.runtime.modelAuthServer).toBeUndefined();
  const pair = await assertLoginAndDevice(f, 'model-bridge-fault');
  expect((await f.request('/api/auth/refresh', '', {
    refreshToken: pair.refreshToken, deviceId: 'model-bridge-fault',
  })).status).toBe(200);
  for (const route of ['/gateway/v1/images/generations', '/api/model-access/models', '/api/olume/balance']) {
    const response = await f.request(route, pair.accessToken);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'MODEL_SERVICE_EXTERNAL' } });
  }
  expect(errors.mock.calls).toEqual([['OLUME 模型授权桥启动失败，仅该服务暂停。']]);
});

test('模型独立入口或密钥配置无效不阻断认证，并暂停模型凭据发放', async () => {
  expect(readConfiguredModelBridge({})).toBeUndefined();
  expect(readConfiguredModelBridge({ OLUME_MODEL_GATEWAY_ENDPOINT: 'https://synthetic.invalid/gateway' })).toBeNull();
  expect(readConfiguredModelBridge({ OLUME_MODEL_AUTH_BRIDGE_KEY_FILE: 'missing-fixture-key' })).toBeNull();

  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(async () => errors.mockRestore());
  const f = await fixture(undefined, false, undefined, {
    modelBridge: { key: Buffer.alloc(32, 13).toString('base64url'), port: 0, endpoint: 'http://synthetic.invalid/gateway' },
  });
  const pair = await assertLoginAndDevice(f, 'invalid-model-endpoint');
  expect(f.runtime.modelAuthServer).toBeUndefined();
  for (const route of ['/api/model-access/models', '/api/model-access/credentials', '/api/model-access/credentials/rotate']) {
    const response = await f.request(route, pair.accessToken);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'MODEL_SERVICE_EXTERNAL' } });
  }
  expect(errors.mock.calls).toEqual([['OLUME 模型服务入口无效，仅模型服务暂停。']]);
});

test('授权桥独立监听，模型退出后账户登录、刷新与设备目录继续工作', async () => {
  const key = Buffer.alloc(32, 13).toString('base64url');
  const f = await fixture(undefined, false, undefined, { modelBridge: { key, port: 0 } });
  const bridge = f.runtime.modelAuthServer?.address();
  if (!bridge || typeof bridge === 'string') throw new Error('测试授权桥未监听');
  const alice = await f.login('alice', 'desktop-model-test');

  const route = await new Promise<number | undefined>((resolve, reject) => {
    const pending = httpRequest(f.base + '/gateway/v1/images/generations', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 32768 },
    }, result => {
      result.resume();
      result.once('end', () => { resolve(result.statusCode); pending.destroy(); });
    });
    pending.on('error', reject);
    pending.setTimeout(2000, () => pending.destroy(new Error('认证站等待了模型正文')));
    pending.flushHeaders();
  });
  expect(route).toBe(503);
  const before = await f.request('/api/model-access/models?schemaVersion=5', alice.accessToken);
  expect(before.status).toBe(503);
  expect(await before.json()).toEqual({ error: { code: 'MODEL_SERVICE_EXTERNAL' } });

  const model = createModelGatewayServer({
    publicUrl: f.config.publicUrl, bridgeKey: key, adapters: new Map([['synthetic', f.gateway]]),
    bridgeFetch: (_target, init) => fetch(`http://127.0.0.1:${bridge.port}/internal/model-authorize`, init),
  });
  cleanup.push(() => new Promise<void>(resolve => model.close(() => resolve())));
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const modelAddress = model.address();
  if (!modelAddress || typeof modelAddress === 'string') throw new Error('测试模型服务未监听');
  const modelUrl = `http://127.0.0.1:${modelAddress.port}`;
  const unbound = await fetch(modelUrl + '/api/model-access/models?schemaVersion=5', {
    headers: { Authorization: `Bearer ${alice.accessToken}` },
  });
  expect(unbound.status).toBe(409);
  expect(await unbound.json()).toMatchObject({ error: { code: 'GATEWAY_BINDING_REQUIRED' } });
  await new Promise<void>((resolve, reject) => model.close(error => error ? reject(error) : resolve()));

  expect((await f.http('/healthz')).status).toBe(200);
  expect((await f.request('/api/device-link/devices', alice.accessToken)).status).toBe(200);
  const refresh = await f.http('/api/auth/refresh', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: 'desktop-model-test', refreshToken: alice.refreshToken }),
  });
  expect(refresh.status).toBe(200);
  expect((await f.login('bob', 'other-desktop')).accessToken).toBeTruthy();
});
