import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { harness } from 'olume-test-cloud/testHarness.ts';
import { mockAccountBridge } from 'olume-test-cloud/authorizationTestHarness.ts';
import { createChatAccountRequest } from '../../../apps/desktop/src/main/account-preferences/accountPreferencesTransport.js';
import { createAccountPreferences } from '../../../apps/desktop/src/main/account-preferences/accountPreferencesCore.js';
import { outboundFetch } from '../../../apps/desktop/src/main/maker-host/outbound-fetch.js';
import { createHostPeerInbox, type HostPeerInboxHandoff } from '../../../apps/desktop/src/main/peer-inbox/peerInboxHostCore.js';
import { createImOutboundCallerAuthorizer } from '../../../apps/desktop/src/main/mcp-integrations/imOutboundCaller.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createImOutboundMcpServer } from '../../../apps/desktop/src/main/mcp-integrations/imOutboundMcpServer.js';
import { createPeerOutbound } from '../../../apps/desktop/src/main/peer-inbox/peerInboxOutboundCore.js';
import { PEER_INBOX_PREFERENCE_KEY } from '../../../apps/desktop/src/shared/peerInbox.js';

// 只读云仓测试夹具，不加载 Electron 或系统代理。HTTP、收件箱、磁盘状态和派发器走实际代码。
vi.mock('../../../apps/desktop/src/main/maker-host/logger-adapter.js', () => ({
  createMakerLogger: () => ({ debug() {}, warn() {}, error() {} }),
}));
vi.mock('../../../apps/desktop/src/main/maker-host/outbound-proxy-resolver.js', () => ({
  resolveDesktopOutboundProxy: () => { throw new Error('只允许本地回环'); },
}));

type Cloud = Awaited<ReturnType<typeof harness>>;
const clients: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of clients.splice(0).reverse()) await stop();
});

function network(h: Cloud, token: string) {
  expect(h.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  return createChatAccountRequest({
    ownerScope: () => token,
    getAccessToken: () => token,
    refresh: async () => false,
    endpoint: () => h.url,
    outboundFetch,
  });
}

async function client(h: Cloud, token: string, existingRoot?: string) {
  const id = (await h.call('/me', 'GET', undefined, undefined, token)).data.actor.id;
  const root = existingRoot ?? await mkdtemp(path.join(tmpdir(), 'olume-peer-'));
  const received: Array<{ sessionId: string; clientId: string; text: string; handoff: HostPeerInboxHandoff }> = [];
  const warnings: string[] = [];
  const send = network(h, token);
  const replies: string[] = [];
  let loseReceipt = false;
  const host = createHostPeerInbox({
    ready: () => true,
    ownerKey: () => token,
    profileHoldGeneration: () => 1,
    async request(route, init) {
      const data = await send(route, init);
      if (route !== '/inbox/messages' || init.method !== 'POST') return data;
      const body = init.body as { operationId: string; settle?: unknown };
      if (body.settle) replies.push(body.operationId);
      if (loseReceipt) {
        loseReceipt = false;
        throw new Error('联验模拟发送后丢失回执');
      }
      return data;
    },
    localStateFile: () => path.join(root, 'peer-inbox.json'),
    deviceName: () => '本机测试',
    subscribePreferenceChanges: () => () => {},
    bindTurnOutcome: () => () => {},
    defaultRoute: () => ({ agentKind: 'codex', providerId: 'test', model: 'test' }),
    taskTitle: name => name,
    createTask: async () => {},
    discardTask: async () => {},
    enqueue: async (sessionId, item, handoff, assertCurrent) => {
      assertCurrent();
      received.push({ sessionId, ...item, handoff });
      return { ok: true };
    },
    isSessionUsable: async sessionId => sessionId === 'origin',
    hasPendingInput: async () => false,
    createId: randomUUID,
    publishChanged() {},
    warn: message => warnings.push(message),
  });
  clients.push(async () => {
    host.dispose();
    if (!existingRoot) await rm(root, { recursive: true, force: true });
  });
  const inbox = host.inbox()!;
  await inbox.sync();
  if (!inbox.snapshot().handlesHere) await inbox.act({ kind: 'enableHere' });
  expect(inbox.snapshot()).toMatchObject({ available: true, handlesHere: true });
  return {
    id, inbox, received, warnings, root, replies, dispose: host.dispose,
    dropNextReceipt() { loseReceipt = true; },
  };
}

test('两名用户通过名片收发，回复回到发起任务，第三人看不到线程，解除联系后拒绝新信', async () => {
  const h = await harness(undefined, { peerInbox: true, ...mockAccountBridge().options });
  const a = await client(h, 'one:a');
  const b = await client(h, 'two:a');
  const c = await client(h, 'three:a');
  const { token } = await a.inbox.act({ kind: 'card' }) as { token: string };
  await b.inbox.act({ kind: 'requestContact', token });
  await a.inbox.act({ kind: 'decideContact', actorId: b.id, accept: true });
  expect(await a.inbox.targets('')).toMatchObject([{ id: b.id }]);
  const db = {};
  let guest = true;
  let owner = 'a';
  let switchDuringLookup = false;
  const authorize = createImOutboundCallerAuthorizer({
    getDb: () => db,
    getActiveAccountScopeKey: () => owner,
    isAppSessionBoundaryPending: () => false,
    getSessionInstanceId: () => 'inst',
    getInputBoundary: () => 'boundary',
    getInputKey: () => 'input',
    readChannelScope: () => null,
    isSharedGuestTurnActive: () => guest,
    isActiveInputAccountScoped: () => !guest,
    loadSessionRow: async () => {
      if (switchDuringLookup) owner = 'c';
      return { source: 'desktop', status: 'active', botId: null };
    },
  });
  const server = createImOutboundMcpServer({
    getSessionContext: () => ({
      sessionId: 'origin', sessionInstanceId: 'inst', agentKind: 'codex', workingDir: '/tmp',
    }),
    authorizeCaller: authorize,
    peer: createPeerOutbound(() => a.inbox),
  });
  const mcp = new Client({ name: 'olume-loopback', version: '1' });
  const [tx, sx] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sx), mcp.connect(tx)]);
  clients.push(async () => { await mcp.close(); await server.close(); });
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await mcp.callTool({ name, arguments: args });
    return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
  }
  const targetId = `olume:${b.id}`;
  const message = { target_id: targetId, text: '巡检交接', sessionId: '伪造任务', idempotency_key: 'handoff-1' };
  expect(await call('list_targets')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
  expect(await call('send_message', message)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
  guest = false;
  switchDuringLookup = true;
  expect(await call('send_message', message)).toMatchObject({ errorCode: 'CALLER_CHANGED' });
  switchDuringLookup = false;
  owner = 'a';
  expect(await call('list_targets', { channel: 'olume' })).toMatchObject({ targets: [{ target_id: targetId }] });
  const sent = await call('send_message', message);
  expect(sent).toMatchObject({ ok: true, deliveryState: 'sent', channel: 'olume' });
  const id = sent.messageId;
  expect(await call('send_message', message)).toMatchObject({ ok: true, messageId: id });
  await expect(c.inbox.thread(id)).rejects.toMatchObject({ code: 'INBOX_MESSAGE_NOT_FOUND' });
  await b.inbox.sync();
  expect(b.received).toHaveLength(0);
  await b.inbox.act({ kind: 'handle', messageId: id });
  expect(b.received).toMatchObject([{
    text: '巡检交接', handoff: { firstInput: true, sourcePlugin: { pluginId: `olume-peer:${a.id}` }, peerInbox: { messageId: id } },
  }]);
  const confirm = await b.inbox.authorizeDelivery(id, b.received[0]!.clientId);
  confirm();
  await expect(b.inbox.authorizeDelivery(id, '伪造领取')).rejects.toMatchObject({ code: 'CLAIM_LOST' });
  await b.inbox.settle(id, { kind: 'reply', text: '已接收' }, b.received[0]!.clientId);
  expect(confirm).toThrow('CLAIM_LOST');
  await a.inbox.sync();
  expect(a.received).toMatchObject([{
    sessionId: 'origin', text: '已接收', handoff: { firstInput: false, sourcePlugin: { pluginId: `olume-peer:${b.id}:reply` } },
  }]);
  const reply = a.received[0]!;
  await a.inbox.settle(reply.handoff.peerInbox.messageId, { kind: 'reply', text: '禁止循环回复' }, reply.clientId);
  await a.inbox.sync();
  expect(a.inbox.snapshot().messages).toHaveLength(2);
  expect(a.inbox.snapshot().messages[0]).toMatchObject({ state: 'handled', outcome: 'no_reply' });
  await expect(a.inbox.thread(id)).resolves.toMatchObject({ messages: [{ text: '巡检交接' }, { text: '已接收' }] });
  const pending = await call('send_message', { target_id: targetId, text: '排队期间解除联系人' });
  if (!pending.ok) throw new Error(pending.errorCode);
  await b.inbox.sync();
  await b.inbox.act({ kind: 'handle', messageId: pending.messageId });
  const claim = b.received[1]!;
  await a.inbox.act({ kind: 'removeContact', actorId: b.id });
  await expect(b.inbox.authorizeDelivery(pending.messageId, claim.clientId)).rejects.toMatchObject({ code: 'CLAIM_LOST' });
  expect(await call('send_message', { target_id: targetId, text: '已解除' })).toMatchObject({ ok: false });
  await expect(b.inbox.act({ kind: 'send', to: a.id, text: '已解除' })).rejects.toMatchObject({ code: 'CONTACT_REQUIRED' });
  expect([...a.warnings, ...b.warnings, ...c.warnings]).toEqual([]);
});

test('同账号设备共享偏好，不同账号相互隔离，过期版本禁止覆盖', async () => {
  const h = await harness(undefined, { peerInbox: true, ...mockAccountBridge().options });
  const prefs = (token: string) => createAccountPreferences({ request: network(h, token), operationPrefix: 'peer-inbox' });
  const key = PEER_INBOX_PREFERENCE_KEY;
  const a = prefs('one:a');
  const otherDevice = prefs('one:b');
  const b = prefs('two:a');
  const revision = await a.write(key, { arrival: 'now' }, 0);
  expect(await otherDevice.read(key)).toMatchObject({ revision, value: { arrival: 'now' } });
  expect(await b.read(key)).toEqual({ value: null, revision: 0 });
  await expect(otherDevice.write(key, { arrival: 'ask' }, 0)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(await a.read(key)).toMatchObject({ revision, value: { arrival: 'now' } });
});

test('云端未开放时不把受限响应误判成空收件箱', async () => {
  const h = await harness(undefined, mockAccountBridge().options);
  await expect(network(h, 'one:a')('/inbox/settings', { method: 'GET' })).rejects.toMatchObject({ status: 404 });
});

test('双方错开上线，回执丢失后从磁盘重试，云端只留一条回复', async () => {
  const h = await harness(undefined, { peerInbox: true, ...mockAccountBridge().options });
  const a = await client(h, 'one:a');
  const b = await client(h, 'two:a');
  const { token } = await a.inbox.act({ kind: 'card' }) as { token: string };
  await b.inbox.act({ kind: 'requestContact', token });
  await a.inbox.act({ kind: 'decideContact', actorId: b.id, accept: true });
  b.dispose();
  const { id } = await a.inbox.act({ kind: 'send', to: b.id, text: '巡检发现漏水', sessionId: 'origin' }) as { id: string };
  a.dispose();

  const online = await client(h, 'two:a', b.root);
  expect(online.inbox.snapshot().messages).toMatchObject([{ id, state: 'new' }]);
  await online.inbox.act({ kind: 'handle', messageId: id });
  const other = network(h, 'two:b');
  await expect(other(`/inbox/messages/${id}/claim`, { method: 'POST', body: {} }))
    .rejects.toMatchObject({ code: 'NOT_HANDLING_DEVICE' });
  online.dropNextReceipt();
  await online.inbox.settle(id, { kind: 'reply', text: '已安排维修' }, online.received[0]!.clientId);
  expect(online.warnings).toHaveLength(1);
  online.dispose();

  const retried = await client(h, 'two:a', b.root);
  expect(online.replies).toHaveLength(1);
  expect(retried.replies).toEqual(online.replies);
  expect(retried.warnings).toEqual([]);
  expect(retried.inbox.snapshot().processing).toEqual([]);
  expect(retried.received).toHaveLength(0);
  retried.dispose();
  const back = await client(h, 'one:a', a.root);
  expect(back.received).toMatchObject([{ sessionId: 'origin', text: '已安排维修' }]);
  await expect(back.inbox.thread(id)).resolves.toMatchObject({ messages: [{ text: '巡检发现漏水' }, { text: '已安排维修' }] });
});
