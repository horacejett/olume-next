// 手动 integration。复用 group-control 的 TLS 夹具，真实桌面 WebSocket、任务行与回执。
// 单测各自替换了网络和存储，无法检出上线补扫遗漏或回执落云后应答丢失导致的重复回复。
import { test, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer as createTlsServer } from 'node:https';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { cleanups, harness } from 'olume-test-cloud/testHarness.ts';
import { mockAccountBridge } from 'olume-test-cloud/authorizationTestHarness.ts';
import type { AgentEvent, Session } from '@cindy/maker-core';
import type { DbClient } from '../../../src/main/localDb/client/DbClient.js';
import type { HostPeerInboxHandoff } from '../../../src/main/peer-inbox/peerInboxHostCore.js';

const host = vi.hoisted(() => ({
  endpoint: '', root: '', sweeps: 0,
  dropNextReply: false, receipts: [] as string[],
}));
vi.mock('../../../src/main/appSessionState.ts', () => ({
  getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: 'two' }),
  activeOwnerScopeKey: () => 'cloud:two:1',
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: () => () => {},
  ownerScopedUserDataPath: (file: string) => path.join(host.root, file),
}));
vi.mock('../../../src/main/authManager.ts', () => ({
  getAccessToken: () => 'two:a',
  refresh: async () => false,
  getAuthState: () => ({ mode: 'cloud', dataOwnerId: 'two', isAuthenticated: true }),
  onAuthStateChange: () => () => {},
}));
vi.mock('../../../src/main/clientEndpointsService.ts', () => ({ getClientEndpoint: () => host.endpoint }));
vi.mock('../../../src/main/logger.ts', () => ({ createLogger: () => console, maskPath: () => '[临时目录]' }));
vi.mock('../../../src/main/i18n.ts', () => ({ t: () => '{{name}} 的消息' }));
vi.mock('../../../src/main/git-snapshot/projectGitBootstrap.ts', () => ({ ensureProjectGitInitialized: vi.fn() }));
vi.mock('../../../src/main/maker-host/git-safety-settings-store.ts', () => ({ readGitSafetySettings: vi.fn() }));
vi.mock('../../../src/main/localDb/dialogueWorkspace.ts', () => ({
  ensureDialogueWorkspaceDir(id: string) {
    const dir = path.join(host.root, id);
    mkdirSync(dir);
    return dir;
  },
}));
vi.mock('../../../src/main/maker-host/logger-adapter.ts', () => ({ createMakerLogger: () => console, desktopMakerLogger: { child: () => console } }));
vi.mock('../../../src/main/maker-host/outbound-proxy-resolver.ts', () => ({
  resolveDesktopOutboundProxy: () => { throw Error('仅限回环'); },
}));
vi.mock('../../../src/main/maker-host/outbound-fetch.ts', async importOriginal => {
  const { outboundFetch } = await importOriginal<typeof import('../../../src/main/maker-host/outbound-fetch.js')>();
  return {
    async outboundFetch(url: string, init: RequestInit, check: () => void) {
      if (!host.endpoint || new URL(url).origin !== host.endpoint) throw Error('仅限回环');
      const response = await outboundFetch(url, init, check);
      if (url.endsWith('/inbox/settings') && init.method === 'GET') host.sweeps++;
      if (init.method === 'POST' && url.endsWith('/inbox/messages')) {
        const body = JSON.parse(String(init.body));
        if (body.settle) {
          host.receipts.push(body.operationId);
          if (host.dropNextReply) {
            host.dropNextReply = false;
            await response.arrayBuffer();
            throw Error('模拟已落云但未收到回执');
          }
        }
      }
      return response;
    },
  };
});
// 禁止媒体、分享和外部上传，同时避免引入原生客户端。
vi.mock('../../../src/main/profileEdit.ts', () => ({ validateAvatarUpload: vi.fn() }));
vi.mock('../../../src/main/ossPublicUpload.ts', () => ({ uploadPublicAsset: vi.fn() }));
vi.mock('../../../src/main/cindy-media/blobStore.ts', () => ({ readFile: vi.fn() }));
vi.mock('../../../src/main/maker-ipc/chatServerMedia.ts', () => ({ createChatMedia: () => ({}) }));
vi.mock('../../../src/main/maker-ipc/chatServerReplyImages.ts', () => ({ prepareChatReplyImages: vi.fn() }));
vi.mock('../../../src/main/maker-ipc/botGroupTaskPostSnapshot.ts', () => ({ prepareBotGroupTaskPost: vi.fn() }));
vi.mock('../../../src/main/maker-ipc/botGroupChatService.ts', () => ({
  readPersistedReplyText: async () => '',
}));
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/synthetic-unused' },
  net: {},
  nativeImage: {},
}));
import { withChatServer } from '../../../src/main/maker-ipc/chatServer.ts';
import type {
  BotGroupChatService,
  BotGroupChatServiceDeps,
} from '../../../src/main/maker-ipc/botGroupChatService.ts';

import { getCurrentDbClientSnapshot, setCurrentDbClient, clearCurrentDbClient } from '../../../src/main/localDb/client/current.js';
import { createBetterSqliteDatabase } from '../../../src/main/localDb/betterSqliteFactory.js';
import { runMigrationReplay } from '../../../src/main/localDb/migrationRunner.js';
import { loadSqliteVec } from '../../../src/main/localDb/__tests__/sqliteVecTestUtils.js';
import { setSessionOpeningModelAdmission } from '../../../src/main/localDb/sessionOpening.js';
import { syncNewMakerDraftCache } from '../../../src/main/maker-host/newMakerDefaultsCache.js';
import { createDesktopPeerInboxHost } from '../../../src/main/peer-inbox/peerInboxBootstrap.js';
import { connectDesktopPeerInbox } from '../../../src/main/peer-inbox/peerInboxServices.js';
import { createPeerInboxQueue } from '../../../src/main/peer-inbox/peerInboxQueue.js';
import { registerPeerInboxIpc } from '../../../src/main/peer-inbox/peerInboxIpc.js';
import { MAKER_INVOKE } from '../../../src/main/maker-ipc/channels.js';
import type { IpcHandler } from '../../../src/main/maker-ipc/ipcHandlerRegistry.js';
import { forgetNotedChannelSessionsForTest, isSharedChannelSession } from '../../../src/main/im/shared/channelSessionLanes.js';
import { preparePeerInboxTurn } from '../../../src/main/peer-inbox/peerInboxTurn.js';
import { readPeerInboxLocalState, PEER_INBOX_LOCAL_STATE_FILE } from '../../../src/main/peer-inbox/peerInboxLocalStateCore.js';

import { launchHandoff } from './process-handoff.mjs';

function openDesktop(filename: string) {
  host.receipts = [];
  host.dropNextReply = false;
  const db = createBetterSqliteDatabase(filename);
  cleanups.push(async () => { forgetNotedChannelSessionsForTest(); clearCurrentDbClient(); db.close(); });
  loadSqliteVec(db);
  runMigrationReplay(db, { drizzleDir: path.resolve('drizzle') });
  setCurrentDbClient({ drizzle: drizzle(db) } as unknown as DbClient, 'two');
  setSessionOpeningModelAdmission(async body => body);
  const ownerStamp = { dataOwnerId: 'two', ownerGeneration: 1 };
  expect(syncNewMakerDraftCache({
    ownerStamp, lastByVendor: {}, fastModeByModel: {}, effortByModel: {},
    selectedRoute: { harness: 'claude', providerId: 'test', model: 'test', effort: 'high', fastMode: false },
  }, ownerStamp, 'cloud:two:1', false)).toBe(true);
  return db;
}

function desktopQueue(db: ReturnType<typeof openDesktop>, refuse = () => false) {
  const accepted: Array<{ id: string; clientId: string; handoff: HostPeerInboxHandoff }> = [];
  const rejected = vi.fn();
  const queue = createPeerInboxQueue({
    session: async id => db.prepare('SELECT status FROM sessions WHERE id = ?').get(id) as { status: string },
    coordinator: { ensureQueueRestored: async () => {}, isQueueRestored: () => true, hasQueuedItemWhere: () => false },
    send: async (id, item, handoff, check) => {
      check();
      if (refuse()) {
        rejected(id);
        return { ok: false, errorCode: 'NOT_READY' };
      }
      accepted.push({ id, clientId: item.clientId, handoff });
      return { ok: true };
    },
    flush: async () => {},
    onTaskCreated: vi.fn(),
  });
  return { queue, accepted, rejected };
}

function startDesktop(queue: ReturnType<typeof createPeerInboxQueue>) {
  const boot = createDesktopPeerInboxHost();
  boot.accountReady('two');
  const service = connectDesktopPeerInbox(boot.services, queue, () => {})!;
  cleanups.push(async () => service.dispose());
  const handlers = new Map<string, IpcHandler>();
  const sender = {};
  registerPeerInboxIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    assertTrustedCaller(event) { if (event !== sender) throw Error('非本机窗口'); },
    inbox: service.inbox,
  });
  const snapshot = () => handlers.get(MAKER_INVOKE.PEER_INBOX_SNAPSHOT)!(sender);
  const handle = (messageId: string) => handlers.get(MAKER_INVOKE.PEER_INBOX_ACT)!(sender, { kind: 'handle', messageId });
  expect(snapshot()).toMatchObject({ available: false });
  boot.setAuthorization({ ownerScope: 'cloud:two:1', endpoint: host.endpoint, clientEpoch: getCurrentDbClientSnapshot()!.clientEpoch,
    cloud: true, guestApproval: true, personalOutbound: true });
  return { ...service, inbox: service.inbox()!, changed: boot.services.noteChanged, snapshot, handle };
}

async function watchInbox(onChanged: () => void) {
  const changed = vi.fn(onChanged);
  const initial = host.sweeps;
  const chat = withChatServer({
    dispose() {}, listGroups: async () => ({ ok: true, groups: [] }),
  } as unknown as BotGroupChatService, { onPeerInboxChanged: changed } as unknown as BotGroupChatServiceDeps);
  cleanups.push(async () => chat.dispose());
  // 等首连补扫真正结束，避免该次扫描替代后面的来信通知。
  await vi.waitFor(() => {
    expect(changed).toHaveBeenCalled();
    expect(host.sweeps).toBeGreaterThan(initial);
  }, { timeout: 4000 });
  changed.mockClear();
  return { chat, changed };
}

test('两账号错开上线与在线通知，拒收清空任务，访客回复丢失应答后重启只结算一次', async () => {
  const h = await harness(undefined, { ...mockAccountBridge().options, peerInbox: true });
  const tlsDir = process.env.OLUME_INBOX_TLS_DIR!;
  host.root = path.join(h.root, 'desktop');
  mkdirSync(host.root);
  const server = createTlsServer(
    {
      key: readFileSync(path.join(tlsDir, 'key.pem')),
      cert: readFileSync(path.join(tlsDir, 'cert.pem')),
    },
    (req, res) => { void h.service.handleHttp(req, res); },
  );
  const sockets: import('node:stream').Duplex[] = [];
  server.on('upgrade', (req, socket, head) => {
    sockets.push(socket);
    void h.service.handleUpgrade(req, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('TLS 地址不可用');
  host.endpoint = `https://127.0.0.1:${address.port}`;
  cleanups.push(() => new Promise<void>((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  }));
  const db = openDesktop(':memory:');
  const one = (await h.call('/me')).data.actor.id;
  const two = (await h.call('/me', 'GET', undefined, undefined, 'two:a')).data.actor.id;
  async function post(token: string, route: string, body: object) {
    const result = await h.call('/inbox' + route, 'POST', { operationId: randomUUID(), ...body }, undefined, token);
    expect(result.status).toBe(200);
    return result.data;
  }
  for (const token of ['one:a', 'two:a']) {
    await post(token, '/settings', { enabled: true, deviceId: 'a', expectedRevision: 0 });
  }
  const card = await post('two:a', '/card', {});
  await post('one:a', '/contacts/request', { token: card.token });
  await post('two:a', '/contacts/' + one + '/decide', { accept: true });
  const offline = await post('one:a', '/messages', { to: two, text: '离线来信' });
  let refuse = true;
  const { queue, accepted, rejected } = desktopQueue(db, () => refuse);
  const tasks = () => db.prepare('SELECT id, agent_kind, permission_mode, workspace_kind FROM sessions').all();
  const receiver = startDesktop(queue);
  const inbox = receiver.inbox;
  await vi.waitFor(() => expect(receiver.snapshot()).toMatchObject({ available: true, messages: [{ id: offline.id }] }));
  expect(await receiver.handle(offline.id)).toMatchObject({ ok: true });
  expect(rejected).toHaveBeenCalledOnce();
  expect(tasks()).toEqual([]);
  expect(accepted).toEqual([]);
  await inbox.act({ kind: 'mark', messageId: offline.id, state: 'handled' });
  refuse = false;
  const { chat, changed } = await watchInbox(receiver.changed);
  const online = await post('one:a', '/messages', { to: two, text: '在线来信' });
  await vi.waitFor(() => expect(inbox.snapshot().messages.some(msg => msg.id === online.id)).toBe(true), { timeout: 2000 });
  expect(changed).toHaveBeenCalled();
  sockets[0]!.destroy();
  const missed = await post('one:a', '/messages', { to: two, text: '断线期间的来信' });
  await vi.waitFor(() => {
    expect(sockets).toHaveLength(2);
    expect(inbox.snapshot().messages.some(msg => msg.id === missed.id)).toBe(true);
  }, { timeout: 2500 });
  chat.dispose();
  expect(await receiver.handle(online.id)).toMatchObject({ ok: true });
  expect(accepted).toHaveLength(1);
  const { id, clientId, handoff } = accepted[0]!;
  expect(handoff).toMatchObject({ firstInput: true, peerInbox: { messageId: online.id, claimClientId: clientId } });
  expect(isSharedChannelSession(id)).toBe(true);
  expect(tasks()).toEqual([{ id, agent_kind: 'cc', permission_mode: 'default', workspace_kind: 'dialogue' }]);

  let emit!: (event: AgentEvent) => void;
  const session = {
    id, getTurnGeneration: () => 1, onStatusChange: () => () => {},
    onEvent: (listener: typeof emit) => { emit = listener; return () => {}; },
    getObservedCurrentTurnTerminal: () => ({ generation: 1, kind: 'done' }),
  } as unknown as Session;
  const turn = preparePeerInboxTurn({
    getSession: () => session, authorizeDelivery: inbox.authorizeDelivery, onSilentStopSettled: () => () => {},
  }, session, id, online.id, clientId);
  expect(turn.policy.autoReviewContext?.requesterAuthority).toBe('guest');
  await turn.beforeStart();
  host.dropNextReply = true;
  emit({ type: 'text', data: { text: '回执测试', isFinal: true }, source: 'pi', sessionTurnGeneration: 1 } as AgentEvent);
  emit({ type: 'done', data: { status: 'completed' }, source: 'pi', sessionTurnGeneration: 1 } as AgentEvent);
  const file = path.join(host.root, PEER_INBOX_LOCAL_STATE_FILE);
  await vi.waitFor(async () => {
    expect(host.receipts).toHaveLength(1);
    expect((await readPeerInboxLocalState(file)).claims[online.id].settlement?.operationId).toBe(host.receipts[0]);
  });
  receiver.dispose();
  const restarted = startDesktop(queue);
  await restarted.inbox.sync();
  expect(host.receipts).toEqual([expect.any(String), host.receipts[0]]);
  expect((await readPeerInboxLocalState(file)).claims).toEqual({});
  expect(accepted).toHaveLength(1);
  const reply = await h.call('/inbox/threads/' + online.id);
  expect(reply.data.messages).toMatchObject([{ text: '在线来信' }, { text: '回执测试' }]);
});

test('独立 BOT 向另一桌面交接后，旧领取失效，重启重放只回复一次并回到发起任务', async () => {
  const lab = await launchHandoff(cleanups);
  host.endpoint = lab.endpoint;
  host.root = path.join(lab.root, 'two-a');
  mkdirSync(host.root);
  const db = openDesktop(path.join(host.root, 'tasks.sqlite'));
  const sender = await lab.desktop('one:a');
  const successor = await lab.desktop('two:b');
  expect(new Set([sender.pid, successor.pid, lab.pid, process.pid]).size).toBe(4);

  const { queue, accepted: deliveries } = desktopQueue(db);
  const { inbox, changed, handle } = startDesktop(queue);
  await inbox.sync();
  await inbox.act({ kind: 'enableHere' });
  await sender.reply({ action: { kind: 'enableHere' } });
  const card = await sender.reply({ action: { kind: 'card' } });
  await inbox.act({ kind: 'requestContact', token: card.token });
  await sender.reply({ action: { kind: 'decideContact', actorId: successor.id, accept: true } });
  const { id } = await sender.reply({ action: { kind: 'send', to: successor.id, text: '桌面交接', sessionId: 'origin' } });
  expect(await handle(id)).toMatchObject({ ok: true });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]).toMatchObject({ clientId: 'peer-inbox:' + id + ':1', handoff: { firstInput: true } });
  const old = deliveries[0]!;
  const check = await inbox.authorizeDelivery(id, old.clientId);
  const { chat, changed: notified } = await watchInbox(changed);
  const before = await successor.reply({});
  expect(before.snapshot.handlesHere).toBe(false);
  expect(before.received).toEqual([]);
  await successor.reply({ action: { kind: 'enableHere' } });
  const active = await successor.reply({});
  expect(active.received).toHaveLength(1);
  expect(active.received[0]).toMatchObject({
    clientId: 'peer-inbox:' + id + ':2', text: '桌面交接',
    handoff: { firstInput: true, sourcePlugin: { pluginId: 'olume-peer:' + sender.id } },
  });
  const file = path.join(host.root, PEER_INBOX_LOCAL_STATE_FILE);
  await vi.waitFor(async () => {
    expect(inbox.snapshot()).toMatchObject({ handlesHere: false, processing: [] });
    expect((await readPeerInboxLocalState(file)).claims).toEqual({});
  }, { timeout: 4000 });
  expect(notified).toHaveBeenCalled();
  chat.dispose();
  expect(check).toThrow('CLAIM_LOST');
  await inbox.settle(id, { kind: 'reply', text: '旧回合结果' }, old.clientId);
  expect(host.receipts).toEqual([]);
  expect(isSharedChannelSession(old.id)).toBe(true);
  expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: old.id }]);
  expect(deliveries).toHaveLength(1);

  const lost = await successor.reply({ reply: { text: '接手完成', drop: true } });
  expect(lost.replies).toEqual([expect.any(String)]);
  await successor.stop();
  await lab.restart();
  const restored = await lab.desktop('two:b');
  expect(restored.pid).not.toBe(successor.pid);
  const result = await restored.reply({});
  expect(result.replies).toEqual(lost.replies);
  expect(result.received).toEqual([]);
  expect(result.snapshot.processing).toEqual([]);
  expect(result.snapshot.messages).toContainEqual(expect.objectContaining({ id, state: 'handled', outcome: 'replied', attempts: 2 }));
  const recovered = await readPeerInboxLocalState(path.join(lab.root, 'two-b', PEER_INBOX_LOCAL_STATE_FILE));
  expect(recovered.claims).toEqual({});
  expect(recovered.sessions[id]).toBe(active.received[0].id);
  const returned = await sender.reply({});
  expect(returned.received).toHaveLength(1);
  expect(returned.received[0]).toMatchObject({
    id: 'origin', text: '接手完成', handoff: { firstInput: false, sourcePlugin: { pluginId: 'olume-peer:' + successor.id + ':reply' } },
  });
  await sender.reply({ reply: { text: '不应形成连环回复', drop: false } });
  expect(await inbox.thread(id)).toMatchObject({ messages: [{ text: '桌面交接' }, { text: '接手完成' }] });
}, 30000);
