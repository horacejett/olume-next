import { once } from 'node:events';
import { access, constants, copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { CloudPrincipal } from './cloud-contract.ts';
import {
  createBotWorker,
  createScopedBotWorkerAuthorization,
  readBotWorkerConfiguration,
  type BotWorkerAuthorization,
  type BotWorkerAuthorizationSource,
} from './bot-worker.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), 'olume-bot-worker-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function principal(ownerId: string): CloudPrincipal {
  return {
    ownerId,
    region: 'cn',
    deviceId: 'desktop-synthetic',
    sessionId: 'session-' + ownerId,
    expiresAt: Date.now() + 60_000,
  };
}

async function fixture(
  dataDirectory?: string,
  overrides: Partial<BotWorkerAuthorization> = {},
  workNotifications?: boolean,
  companionInstallRetirement?: boolean,
) {
  const revoked = new Set<string>();
  const directory = dataDirectory ?? await temporaryDirectory();
  const authorization = {
    async authenticate(token) {
      if (!['one', 'two'].includes(token) || revoked.has(token)) throw new Error('AUTHENTICATION_FAILED');
      return principal(token);
    },
    async readAccountProfile(identity) {
      return { ownerId: identity.ownerId, region: identity.region, displayName: '合成人员', avatarUrl: null };
    },
    async canUseHomeDevice(identity, deviceId) { return identity.deviceId === deviceId; },
    readAccountAuthorization() { return { active: true, generation: 1 }; },
    async check() {},
    ...overrides,
  } satisfies BotWorkerAuthorization;
  const worker = await createBotWorker({
    publicBaseUrl: 'http://127.0.0.1:8793',
    region: 'cn',
    dataDirectory: directory,
    authorization,
    workNotifications,
    companionInstallRetirement,
    port: 0,
    drainTimeoutMs: 200,
  });
  cleanups.push(worker.close);
  const address = worker.server.address() as AddressInfo;
  const url = 'http://127.0.0.1:' + address.port;
  const request = (route: string, init?: RequestInit) => fetch(url + route, init);
  function accountRequest(route: string, body?: object, token = 'one') {
    return request('/v1' + route, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  function transferUrl(publicUrl: string) {
    const target = new URL(publicUrl);
    return url + target.pathname + target.search;
  }
  const getMe = () => accountRequest('/me');
  return { ...worker, url, request, accountRequest, transferUrl, getMe, directory, address, revoked, authorization };
}

type TestWorker = Awaited<ReturnType<typeof fixture>>;

async function directRoom(worker: TestWorker) {
  const actor = await worker.accountRequest('/actors', {
    operationId: 'bot', kind: 'bot', externalId: 'synthetic-bot', name: '合成 BOT',
  });
  expect(actor.status).toBe(200);
  const { id: bot } = await actor.json() as { id: string };
  expect((await worker.request('/v1/actors/' + bot, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer one', 'Content-Type': 'application/json' },
    body: JSON.stringify({ homeDeviceId: 'desktop-synthetic', expectedHomeDeviceId: null }),
  })).status).toBe(200);
  const conversation = await worker.accountRequest('/conversations', {
    operationId: 'room', kind: 'direct', name: '合成对话', participants: [bot], sourceId: bot,
  });
  expect(conversation.status).toBe(200);
  const { id: room } = await conversation.json() as { id: string };
  return { bot, room };
}

interface WorkFrame {
  type: string;
  scope: string;
  cursor: string;
  changes: Array<{
    type: string;
    entityId: string;
    data: { work?: Array<{ botId: string; conversationId: string }> };
  }>;
}

async function subscribeWork(worker: TestWorker, after = '0') {
  const me = await (await worker.getMe()).json() as { actor: { id: string }; capabilities: object };
  expect(me.capabilities).not.toHaveProperty('workNotificationsVersion');
  const ws = new WebSocket(worker.url.replace('http:', 'ws:') + '/v1/ws');
  cleanups.push(async () => { ws.terminate(); });
  await once(ws, 'open');
  const ready = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'auth', token: 'one' }));
  expect(JSON.parse(String((await ready)[0]))).toEqual({ type: 'ready', actorId: me.actor.id, heartbeatSeconds: 20 });
  const scope = 'actor:' + me.actor.id;
  const frames: WorkFrame[] = [];
  ws.on('message', raw => frames.push(JSON.parse(raw.toString())));
  const cursor = () => frames.at(-1)?.cursor ?? after;
  const changes = () => frames.flatMap(frame => frame.changes);
  const hints = () => changes().filter(c => c.type === 'work.available').flatMap(c => c.data.work ?? []);
  ws.send(JSON.stringify({ type: 'subscribe', scope, after }));
  await expect.poll(() => frames[0]).toMatchObject({ type: 'changes', scope });
  return { ws, scope, cursor, changes, hints };
}

async function queueWork(worker: TestWorker, room: string) {
  const response = await worker.accountRequest('/conversations/' + room + '/messages', {
    operationId: 'send-work', content: [{ type: 'text', text: '合成任务' }],
  });
  expect(response.status).toBe(200);
  return (await response.json() as { id: string }).id;
}

describe('BOT 独立进程入口', () => {
  it('保留回环业务、邀请和凭据合同，并隔离账户与模型路径', async () => {
    const worker = await fixture();
    expect(worker.address.address).toBe('127.0.0.1');
    expect(await (await worker.request('/healthz')).json()).toEqual({ status: 'ok' });
    expect(await (await worker.request('/readyz')).json()).toEqual({ status: 'ok' });
    expect((await worker.request('/v1/me')).status).toBe(401);
    expect((await worker.request('/api/oss/presign-put', { method: 'POST' })).status).toBe(401);
    expect(await (await worker.getMe()).json()).toMatchObject({
      actor: { name: '合成人员' }, capabilities: { groupSingleSpeaker: 1 },
    });
    const invitation = await worker.request('/chat-invite/join');
    expect(invitation.status).toBe(200);
    expect(invitation.headers.get('content-type')).toContain('text/html');
    expect(invitation.headers.get('referrer-policy')).toBe('no-referrer');
    for (const route of ['/api/auth/providers', '/api/device-link/devices', '/gateway/v1/models', '/internal/bot-authorize']) {
      const response = await worker.request(route);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: 'NOT_FOUND' } });
    }
  });

  it('区分 liveness 与账户桥就绪', async () => {
    const worker = await fixture(undefined, { async check() { throw Error('BRIDGE_OFFLINE'); } });
    expect((await worker.request('/healthz')).status).toBe(200);
    expect((await worker.request('/readyz')).status).toBe(503);
  });

  it('通过真实 WebSocket 验证已连接身份仍会重验，关闭后从同一目录重开', async () => {
    const worker = await fixture();
    const before = await (await worker.getMe()).json() as { actor: { id: string } };
    const ws = new WebSocket(worker.url.replace('http:', 'ws:') + '/v1/ws');
    cleanups.push(async () => { ws.terminate(); });
    await once(ws, 'open');
    const received = once(ws, 'message');
    ws.send(JSON.stringify({ type: 'auth', token: 'one' }));
    const [frame] = await received;
    expect(JSON.parse(String(frame))).toEqual({ type: 'ready', actorId: before.actor.id, heartbeatSeconds: 20 });
    const revoked = once(ws, 'close');
    worker.revoked.add('one');
    await revoked;
    expect((await worker.getMe()).status).toBe(401);
    const closing = worker.close();
    expect(worker.close()).toBe(closing);
    await closing;
    await expect(access(path.join(worker.directory, '.writer.lock'), constants.F_OK)).rejects.toMatchObject({ code: 'ENOENT' });
    const recovered = await fixture(worker.directory);
    const after = await (await recovered.getMe()).json();
    expect(after).toEqual(before);
  });

  it('监听失败释放 BOT 数据锁，随后可正常启动', async () => {
    const occupied = createServer();
    occupied.listen(0, '127.0.0.1');
    await once(occupied, 'listening');
    cleanups.push(() => new Promise<void>(resolve => occupied.close(() => resolve())));
    const donor = await fixture();
    await donor.close();
    await expect(createBotWorker({
      dataDirectory: donor.directory,
      publicBaseUrl: donor.url,
      region: 'cn',
      authorization: donor.authorization,
      port: (occupied.address() as AddressInfo).port,
    })).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const restarted = await fixture(donor.directory);
    expect((await restarted.request('/healthz')).status).toBe(200);
  });

  it('同一目录只允许一个写者，重启后已确认消息、附件与幂等回执可继续读取', async () => {
    const worker = await fixture();
    const { room } = await directRoom(worker);
    const conversationRoute = '/conversations/' + room;
    const attachment = await worker.accountRequest(conversationRoute + '/media', {
      operationId: 'prepare-media', name: 'synthetic.txt', type: 'text/plain', size: 5,
    });
    expect(attachment.status).toBe(200);
    const file = await attachment.json() as { id: string; uploadUrl: string };
    expect(new URL(file.uploadUrl).origin).toBe('http://127.0.0.1:8793');
    expect((await fetch(worker.transferUrl(file.uploadUrl), {
      method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'hello',
    })).status).toBe(200);
    expect((await worker.accountRequest(conversationRoute + '/media/' + file.id + '/complete', {
      operationId: 'seal-media',
    })).status).toBe(200);
    const message = { operationId: 'send', mentions: [], content: [{ type: 'media', mediaId: file.id, caption: '合成附件' }] };
    const original = await worker.accountRequest(conversationRoute + '/messages', message);
    expect(original.status).toBe(200);
    const receipt = await original.json();
    await expect(fixture(worker.directory)).rejects.toMatchObject({ code: 'EEXIST' });
    await worker.close();
    const recovered = await fixture(worker.directory);
    expect(await (await recovered.accountRequest(conversationRoute + '/messages', message)).json()).toEqual(receipt);
    const messages = await (await recovered.accountRequest(conversationRoute + '/messages')).json();
    expect(messages).toHaveLength(1);
    const matches = await recovered.accountRequest(conversationRoute + '/search?q=' + encodeURIComponent('合成附件'));
    expect(matches.status).toBe(200);
    expect(await matches.json()).toEqual(messages);
    const media = await recovered.accountRequest(conversationRoute + '/media/' + file.id);
    expect(media.status).toBe(200);
    const { url } = await media.json() as { url: string };
    expect(await (await fetch(recovered.transferUrl(url))).text()).toBe('hello');
    expect((await recovered.accountRequest(conversationRoute + '/media/' + file.id, undefined, 'two')).status).toBe(404);
  });

  it('Given 两个目录的同一身份 When 分别派发任务 Then 同目录拒绝双写，两个实例的 WS 事件互不串用', async () => {
    // 仅复制已关停的合成账户，保证两个独立实例的用户、设备、会话和 actor scope 完全相同。
    const seed = await fixture();
    expect((await seed.getMe()).status).toBe(200);
    await seed.close();
    const second = await temporaryDirectory();
    await copyFile(path.join(seed.directory, 'state.json'), path.join(second, 'state.json'));
    const left = await fixture(seed.directory, {}, true);
    const right = await fixture(second, {}, true);
    await expect(fixture(left.directory, {}, true)).rejects.toMatchObject({ code: 'EEXIST' });
    const [leftRoom, rightRoom] = await Promise.all([directRoom(left), directRoom(right)]);
    const [leftStream, rightStream] = await Promise.all([subscribeWork(left), subscribeWork(right)]);
    expect(leftStream.scope).toBe(rightStream.scope);
    expect(leftRoom.room).not.toBe(rightRoom.room);
    const before = rightStream.cursor();
    const leftId = await queueWork(left, leftRoom.room);
    const leftHint = { botId: leftRoom.bot, conversationId: leftRoom.room };
    await expect.poll(leftStream.hints).toEqual([leftHint]);
    expect(rightStream.cursor()).toBe(before);
    const rightId = await queueWork(right, rightRoom.room);
    await expect.poll(rightStream.hints).toEqual([{ botId: rightRoom.bot, conversationId: rightRoom.room }]);
    expect(leftStream.hints()).toEqual([leftHint]);
    for (const [stream, id] of [[leftStream, leftId], [rightStream, rightId]] as const) {
      expect(stream.changes().filter(c => c.type === 'message.created').map(c => c.entityId)).toEqual([id]);
    }
  });

  it('Given 默认关闭通知的待领任务 When 关停后启用通知并从旧游标恢复 Then 仅一次唤醒且并发领取只成功一次', async () => {
    const worker = await fixture();
    const { room, bot } = await directRoom(worker);
    const initial = await subscribeWork(worker);
    const before = initial.cursor();
    const message = await queueWork(worker, room);
    await expect.poll(() => initial.changes().some(c => c.type === 'execution.changed')).toBe(true);
    const queued = initial.cursor();
    expect(BigInt(queued)).toBeGreaterThan(BigInt(before));
    expect(initial.hints()).toEqual([]);
    const closed = once(initial.ws, 'close');
    await worker.close();
    expect((await closed)[0]).toBe(1012);

    const restored = await fixture(worker.directory, {}, true);
    const replay = await subscribeWork(restored, before);
    expect(replay.scope).toBe(initial.scope);
    expect(replay.cursor()).toBe(queued);
    expect(replay.hints()).toEqual([{ botId: bot, conversationId: room }]);
    expect((await subscribeWork(restored, queued)).changes()).toEqual([]);
    const executions = () => replay.changes().filter(c => c.type === 'execution.changed');
    expect(executions()).toHaveLength(1);
    const executionId = executions()[0].entityId;
    const claims = await Promise.all(['first', 'second'].map(async executorId => {
      const response = await restored.request('/v1/executions/claim', {
        method: 'POST',
        headers: { Authorization: 'Bearer one', 'Content-Type': 'application/json', 'X-Chat-Actor': bot },
        body: JSON.stringify({ operationId: 'claim-' + executorId, executorId, executionId, directRoomVersion: 1 }),
      });
      expect(response.status).toBe(200);
      return (await response.json() as { execution: object | null }).execution;
    }));
    expect(claims).toContain(null);
    expect(claims.filter(Boolean)).toMatchObject([{
      id: executionId, source_message_id: message, conversation_id: room, bot_id: bot, status: 'running',
    }]);
    await expect.poll(executions).toHaveLength(2);
    expect(replay.hints()).toHaveLength(1);
    expect((await subscribeWork(restored, before)).hints()).toEqual([]);
  });

  it('独立入口按设备补扫，拒绝无效会话与他人代删，原主力重启可读退休状态', async () => {
    const worker = await fixture(undefined, {
      async authenticate(token) {
        if (token === 'mobile') return { ...principal('one'), deviceId: 'phone', sessionId: 'session-mobile' };
        if (token === 'desktop') return principal('one');
        if (token === 'other') return principal('two');
        throw Error('拒绝');
      },
    });
    const me = await worker.accountRequest('/me', undefined, 'desktop');
    expect(await me.json()).toMatchObject({
      capabilities: { companionDeleteDisposition: 1, workAvailabilityVersion: 1 },
    });
    const registration = await worker.accountRequest('/actors', {
      operationId: 'register', kind: 'bot', externalId: 'synthetic-bot', name: '合成 BOT',
    }, 'desktop');
    const { id } = await registration.json() as { id: string };
    const patch = (token: string, body: object) => worker.request('/v1/actors/' + id, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect((await patch('desktop', { homeDeviceId: 'desktop-synthetic', expectedHomeDeviceId: null })).status).toBe(200);
    const availability = async (token: string) =>
      (await worker.accountRequest('/executions/availability', { botIds: [id] }, token)).json();
    expect(await availability('desktop')).toEqual({ items: [{ botId: id, enabled: true, pending: false }] });
    expect(await availability('mobile')).toEqual({ items: [{ botId: id, enabled: false, pending: false }] });
    const key = 'companion.deleted.v2:' + id;
    const intent = { key, operationId: key, expectedRevision: 0, value: { actorId: id, disposition: 'keep_project' } };
    expect((await worker.accountRequest('/preferences', intent, 'mobile')).status).toBe(200);
    const disable = { disabled: true, homeDeviceId: null, deleteDisposition: 'keep_project' };
    expect((await patch('other', disable)).status).toBe(404);
    expect((await patch('expired', disable)).status).toBe(401);
    expect((await patch('mobile', disable)).status).toBe(200);
    expect(await availability('desktop')).toEqual({ items: [{ botId: id, enabled: false, pending: false }] });
    await worker.close();
    const next = await fixture(worker.directory);
    expect(await (await next.accountRequest('/actors')).json()).toContainEqual(expect.objectContaining({ ...disable, id }));
    expect(await (await next.accountRequest('/preferences?key=' + key, undefined, 'two')).json()).toEqual([]);
  });

  it('配置仅读取 BOT 私钥和固定区域的公开原点', async () => {
    const directory = await temporaryDirectory();
    const keyFile = path.join(directory, 'bridge.key');
    const bridgeKey = Buffer.alloc(32, 7).toString('base64url');
    await writeFile(keyFile, bridgeKey, { mode: 0o600 });
    const env = {
      OLUME_BOT_REGION: 'cn',
      OLUME_BOT_PUBLIC_URL: 'https://c.olume.cn/',
      OLUME_BOT_DATA_DIR: directory,
      OLUME_BOT_AUTH_BRIDGE_KEY_FILE: keyFile,
    };
    expect(readBotWorkerConfiguration(env)).toEqual({
      region: 'cn', publicBaseUrl: 'https://c.olume.cn', dataDirectory: directory, bridgeKey,
    });
    const sqlite = { ...env, OLUME_BOT_STORAGE: 'sqlite' };
    expect(readBotWorkerConfiguration(sqlite).groupJoinControl).toBe('existing');
    expect(readBotWorkerConfiguration({ ...sqlite, OLUME_BOT_GROUP_CHAT: 'enabled' }, 'enabled')).toMatchObject({
      groupJoinControl: true, independentReplies: 'accept', groupMentionAudiences: 'accept', personalMentionHistory: 'accept',
      groupBotReplyInThread: false, groupSlowmode: false, groupTopicMode: false,
    });
    expect(readBotWorkerConfiguration(sqlite, 'enabled', 'enabled')).toMatchObject({
      groupJoinControl: true, independentReplies: true, groupMentionAudiences: true, personalMentionHistory: 'accept',
      groupBotReplyInThread: true, groupSlowmode: true, groupTopicMode: true,
    });
    expect(() => readBotWorkerConfiguration(sqlite, 'existing', 'enabled')).toThrow('BOT_WORKER_GROUP_CHAT_REQUIRES_JOIN_CONTROL');
    expect(() => readBotWorkerConfiguration(env, 'enabled'))
      .toThrow('BOT_WORKER_GROUP_JOIN_CONTROL_INVALID');
    expect(readBotWorkerConfiguration({ ...sqlite, OLUME_BOT_GROUP_JOIN_CONTROL: 'enabled' }).groupJoinControl)
      .toBe('existing');
    expect(() => readBotWorkerConfiguration({ ...env, OLUME_BOT_PUBLIC_URL: 'https://other.invalid' }))
      .toThrow('BOT_WORKER_PUBLIC_URL_INVALID');
    expect(() => readBotWorkerConfiguration({ ...env, OLUME_BOT_PUBLIC_URL: 'https://c.olume.cn/login' }))
      .toThrow('BOT_WORKER_PUBLIC_URL_INVALID');
    expect(() => readBotWorkerConfiguration({ ...env, OLUME_BOT_DATA_DIR: '..' }))
      .toThrow('BOT_WORKER_DATA_DIRECTORY_INVALID');
  });
});

describe('BOT 请求级账号代次视图', () => {
  const ownerKey = (identity: Pick<CloudPrincipal, 'ownerId' | 'region'>) => identity.region + ':' + identity.ownerId;

  function source(readAuthorizations: BotWorkerAuthorizationSource['readAuthorizations']): BotWorkerAuthorizationSource {
    return {
      check: async () => {},
      authenticate: async token => principal(token),
      readAccountProfile: async identity => ({
        ownerId: identity.ownerId, region: identity.region, displayName: '', avatarUrl: null,
      }),
      canUseHomeDevice: async () => true,
      readAuthorizations,
    };
  }

  it('只在本次同步事务内开放所请求的同区域代次，并且不同并发请求不串用', async () => {
    const load = vi.fn<BotWorkerAuthorizationSource['readAuthorizations']>(async (token, keys) => ({
      principal: principal(token),
      authorizations: keys.map(key => ({
        ownerKey: key, access: { active: token === 'one', generation: token === 'one' ? 1 : 2 },
      })),
    }));
    const authorization = createScopedBotWorkerAuthorization(source(load), ownerKey);
    expect(authorization.readAccountAuthorization(principal('one'))).toBeNull();
    const [deferred] = await Promise.all(['one', 'two'].map(token =>
      authorization.withAccountAuthorizations!(token, principal(token), ['cn:foreign'], () => {
        expect(authorization.readAccountAuthorization(principal('foreign'))).toEqual({
          active: token === 'one', generation: token === 'one' ? 1 : 2,
        });
        expect(authorization.readAccountAuthorization(principal('omitted'))).toBeNull();
        expect(authorization.readAccountAuthorization({ ...principal('foreign'), region: 'global' })).toBeNull();
        return Promise.resolve().then(() => authorization.readAccountAuthorization(principal('foreign')));
      })
    ));
    expect(deferred).toBeNull();
    expect(load).toHaveBeenCalledWith('one', ['cn:one', 'cn:foreign']);
    expect(load).toHaveBeenCalledWith('two', ['cn:two', 'cn:foreign']);
  });

  it('桥返回其他会话、过期或漏掉的授权代次时拒绝执行', async () => {
    const write = vi.fn(() => 1);
    const identity = principal('one');
    const call = (answer: Awaited<ReturnType<BotWorkerAuthorizationSource['readAuthorizations']>>) => {
      const authorization = createScopedBotWorkerAuthorization(source(async () => answer), ownerKey);
      return authorization.withAccountAuthorizations!('one', identity, ['cn:foreign'], write);
    };
    await expect(call({ principal: principal('two'), authorizations: [] }))
      .rejects.toMatchObject({ status: 401 });
    await expect(call({ principal: { ...identity, expiresAt: Date.now() - 1 }, authorizations: [] }))
      .rejects.toMatchObject({ status: 401 });
    await expect(call({
      principal: identity,
      authorizations: [{ ownerKey: 'cn:one', access: { active: true, generation: 2 } }],
    })).rejects.toMatchObject({ status: 503 });
    expect(write).not.toHaveBeenCalled();
  });
});

it.each([false, true])('临时 BOT 宿主按开关协商安装保护，接管后旧操作号不能获得新授权 (%s)', async enabled => {
  const worker = await fixture(undefined, {
    async authenticate(token) {
      return { ...principal('one'), sessionId: token };
    },
  }, false, enabled);
  const { capabilities } = await (await worker.getMe()).json() as { capabilities: Record<string, unknown> };
  expect(capabilities.companionInstallRetirementVersion).toBe(enabled ? 1 : undefined);
  const { bot } = await directRoom(worker);
  const register = (installationId: string, expectedRevision: number, token = 'one') =>
    worker.request('/v1/preferences', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Chat-Actor': bot },
      body: JSON.stringify({
        operationId: 'cinstall:' + bot + ':' + installationId + ':' + expectedRevision,
        key: 'companion.install.v1', expectedRevision, value: { installationId, deviceId: 'desktop-synthetic' },
      }),
    });
  expect((await register('A', 0)).status).toBe(200);
  expect((await register('A', 0)).status).toBe(200);
  expect((await register('A', 0, 'second')).status).toBe(enabled ? 409 : 200);
  expect((await register('B', 1, 'second')).status).toBe(200);
  const replay = await register('A', 0);
  expect(replay.status).toBe(enabled ? 409 : 200);
  if (!enabled) return;
  expect(await replay.json()).toMatchObject({ error: { code: 'REVISION_CONFLICT', details: { revision: 2 } } });
  const key = 'companion.deleted.v2:' + bot;
  const mark = { operationId: key, key, value: { actorId: bot, disposition: 'keep_project' }, expectedRevision: 0 };
  const condition = { expectedInstallationId: 'B', expectedInstallRevision: 2 };
  const stale = await worker.accountRequest('/preferences', { ...mark, expectedInstallationId: 'A', expectedInstallRevision: 1 });
  expect(await stale.json()).toMatchObject({ error: { code: 'INSTALLATION_CONFLICT' } });
  expect((await worker.accountRequest('/preferences', { ...mark, ...condition }, 'second')).status).toBe(200);
  expect((await register('C', 2)).status).toBe(200);
  const patch = await worker.request('/v1/actors/' + bot, {
    method: 'PATCH', headers: { Authorization: 'Bearer second', 'Content-Type': 'application/json' },
    body: JSON.stringify({ disabled: true, homeDeviceId: null, expectedHomeDeviceId: 'desktop-synthetic', ...condition }),
  });
  expect(await patch.json()).toMatchObject({ error: { code: 'INSTALLATION_CONFLICT' } });
  expect(await (await worker.accountRequest('/actors')).json()).toContainEqual(expect.objectContaining({ id: bot, disabled: false }));
});
