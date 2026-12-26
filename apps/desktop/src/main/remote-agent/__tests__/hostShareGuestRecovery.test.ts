// Copyright 2026 XD Inc. Apache-2.0。回环改编自 makecindy/cindy v0.1.206 test-support/share-directory-fixture.ts。
// #24993 / #24978，tier: unit。原装配测试给出固定回包，不能发现真实报文、权限和租约之间的不兼容。
// 单独启动三个 DeviceLink 客户端和临时中继。中止连续两次失败时，即使名单已更新也不能申请新名额。
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DeviceLinkClient, PROTOCOL_VERSION, PROVIDER_SHARE_RELAY_CAPABILITY, REMOTE_AGENT_CHANNEL,
  providerShareGuestPeer, providerShareHostPeer, type Envelope, type InvokePayload, type ProviderShareOwned,
} from '@cindy/device-link';
import { expect, it, onTestFinished } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { createHostOwnedShareSnapshot } from '../../../../../host/src/agent/provider-share-owned.js';
import type { HostShareExecutorLink } from '../../../../../host/src/agent/wave4/providerShareExecutorLinkContract.js';
import { createHostShareReconnect } from '../../../../../host/src/assembly/provider-share-reconnect.js';
import { createHostShareTaskExecutor } from '../../../../../host/src/assembly/provider-share-task-executor.js';
import { shareDirectoryFixture, until } from '../../../../../host/src/test-support/share-directory-fixture.js';
import { createRemoteAgentHost } from '../host/runHost';

const guest = providerShareGuestPeer('a', 'member-a', 'guest');
const target = { memberKey: 'share:a', providerId: 'anthropic', agentDeviceId: 'share:a', shareId: 'a' };

async function loopback() {
  const nonce = randomUUID();
  const sockets = new Map<string, WebSocket>();
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  onTestFinished(async () => {
    for (const socket of relay.clients) socket.terminate();
    await new Promise(resolve => relay.close(resolve));
  });
  await once(relay, 'listening');
  const addr = relay.address();
  if (!addr || typeof addr === 'string') throw new Error('缺少回环地址');
  const url = 'ws://127.0.0.1:' + addr.port;
  relay.on('connection', (socket, request) => {
    const id = ['guest', 'desk', 'exec-1'].find(name => request.headers.authorization === 'Bearer ' + nonce + name);
    if (!id) return socket.close(1008);
    sockets.set(id, socket);
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as Envelope;
      const v = PROTOCOL_VERSION;
      if (frame.kind === 'hello') {
        socket.send(JSON.stringify({ v, kind: 'hello-ack', payload: {
          serverProtocolVersion: v, deviceId: id, userId: id === 'guest' ? 'guest' : 'owner',
          capabilities: [PROVIDER_SHARE_RELAY_CAPABILITY],
        } }));
      } else if (frame.kind === 'ping') socket.send(JSON.stringify({ v, kind: 'pong' }));
      else if (frame.dst && frame.providerShare?.shareId === 'a') {
        // 身份只来自连接，不信任发送端声称的 src。
        const source = id === 'guest' ? { role: 'guest', memberId: 'member-a' } : { role: 'host' };
        sockets.get(frame.dst)?.send(JSON.stringify({ ...frame, src: id, providerShare: { ...frame.providerShare, source } }));
      }
    });
  });
  function client(id: string) {
    const link = new DeviceLinkClient({
      getWsUrl: () => url, getToken: async () => nonce + id,
      getHello: () => ({ deviceName: id, platform: 'darwin', appVersion: 'fixture', remoteControlEnabled: true, busy: false }),
      createWebSocket: (url, headers) => new WebSocket(url, { headers }),
    });
    onTestFinished(() => link.stop());
    link.start();
    return link;
  }
  const controller = client('guest');
  const desk = client('desk');
  const executor = client('exec-1');
  await Promise.all([controller, desk, executor].map(client => client.waitUntilOnline(4_000)));
  return { controller, desk, executor };
}

function guestPort(controller: DeviceLinkClient): HostShareExecutorLink {
  const stamp = (peer: string) => [controller.getConnectionEpoch(), controller.getPeerLinkGeneration(peer)].join('/');
  const connected = new Map<string, string>();
  return {
    connectionStamp: peer => controller.hasOnlineConnection() && connected.get(peer) === stamp(peer) ? stamp(peer) : null,
    async connect({ wirePeer }, signal) {
      if (connected.get(wirePeer) !== stamp(wirePeer)) {
        await controller.openLink(wirePeer, {
          controllerName: 'Guest', protocolVersion: PROTOCOL_VERSION, appVersion: 'fixture',
        }, 3_000, { preSend: () => signal.throwIfAborted() });
        connected.set(wirePeer, stamp(wirePeer));
      }
      return stamp(wirePeer);
    },
    send: (to, args, options) => controller.invoke(to.wirePeer, { channel: REMOTE_AGENT_CHANNEL, args }, 3_000, options),
    onPeerClosed: () => () => {},
  };
}

function serve(link: DeviceLinkClient, host: ReturnType<typeof createRemoteAgentHost>) {
  link.onFrame(frame => {
    if (frame.src !== guest || !frame.id) return;
    const id = frame.id;
    if (frame.kind === 'link-open') {
      link.sendLinkAccept(guest, id, { appVersion: 'fixture', allowlistHash: 'fixture' });
    } else if (frame.kind === 'invoke') {
      const payload = frame.payload as InvokePayload;
      if (payload.channel !== REMOTE_AGENT_CHANNEL) return;
      void host.handle(guest, payload.args[0]).then(
        result => link.sendInvokeResult(guest, id, { ok: true, result }),
        (error: Error) => link.sendInvokeResult(guest, id, { ok: false, error: { code: 'IPC_ERROR', message: error.message } }),
      );
    }
  });
}

function ownerAccess(desk: DeviceLinkClient, abort: (match: (peer: string) => boolean) => Promise<void>) {
  const joinedAt = '2026-12-01T00:00:00.000Z';
  const row: ProviderShareOwned = {
    shareId: 'a', hostDeviceId: 'desk', providerId: 'anthropic', providerLabel: '测试',
    createdAt: joinedAt, requests: [], members: [{
      memberId: 'member-a', displayName: '来宾', avatarUrl: null, region: 'global', status: 'active', joinedAt,
    }],
  };
  const snapshot = createHostOwnedShareSnapshot({
    listOwned: async () => [structuredClone(row)], ownerScopeKey: () => 'scope', ownerLifetime: () => 1,
    shareOwnerKey: () => 'owner', isAuthenticated: () => true, isBoundaryPending: () => false,
    isProfileHeld: () => false, profileHoldGeneration: () => 0, selfDeviceId: () => 'desk',
    remoteControlEnabled: () => true, providerRemote: () => true, memberReady: () => true,
  });
  const capture = (peer: string) => {
    const check = snapshot.guestAccess(peer);
    if (!('access' in check)) throw new Error('未授权');
    const revision = snapshot.revision();
    return { access: check.access, assertCurrent() { expect(snapshot.revision()).toBe(revision); } };
  };
  const retries = new Map<number, () => void>();
  let attempts = 0;
  const gate = createHostShareReconnect({
    guestAccess: snapshot.guestAccess, lastReadFinished: snapshot.lastReadFinished,
    complete: snapshot.complete, refresh: snapshot.refresh,
    captureGuest: capture, captureExecutionGuest: capture, accessStamp: () => String(snapshot.revision()),
  }, {
    relay: { online: () => desk.hasOnlineConnection(), onChanged: cb => desk.onStatusChange(cb) },
    effects: { async abortControllers(match) {
      if (++attempts <= 2) throw new Error('中止暂时失败');
      await abort(match);
    } },
    timers: {
      set(work, ms) { retries.set(ms, work); return ms; },
      clear(handle) { retries.delete(Number(handle)); },
    },
    warn() {},
  });
  onTestFinished(() => { gate.stop(); snapshot.stop(); });
  return { snapshot, gate, retries };
}

it('中止重试完成前拒绝新申请，随后固定原执行电脑续租并释放最后一代名额', async () => {
  const { controller, desk, executor } = await loopback();
  const directory = await shareDirectoryFixture({ after: onTestFinished }, 'desktop', [['a', 'desk']]);
  directory.list.reply({ rows: [{ shareId: 'a' }] });
  await directory.received.guest.refresh('start');
  directory.release();
  const root = mkdtempSync(join(tmpdir(), 'olume-guest-recovery-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const { snapshot, gate, retries } = ownerAccess(desk, match => owner.abortControllers(match));
  await snapshot.refresh('start');
  const before = gate.lifecycle.captureGuest(guest);
  const allocated: Array<{ preferred?: string; generation: string }> = [];
  const released: string[] = [];
  let retryRenewal = true;
  function serveHost(link: DeviceLinkClient, device: string): ReturnType<typeof createRemoteAgentHost> {
    const host = createRemoteAgentHost({
      runsRoot: join(root, device), captureOwner: () => 'owner', isOwnerCurrent: id => id === 'owner',
      controllerTrust: () => 'guest', isControllerAuthorized: peer => 'access' in gate.lifecycle.guestAccess(peer),
      isAgentAvailable: kind => kind === 'claude-code',
      startHosted: async () => { throw new Error('回环不启动真实模型'); },
      providerAccess: { resolve: async () => 'anthropic', isAllowed: () => false },
      bindGuestProviderRoute: async () => { throw new Error('回环不绑定真实路由'); },
      directGuestExecution: {
        ownerScope: () => 'owner',
        async allocate(peer, request) {
          if (device !== 'desk' || peer !== guest) throw new Error('申请发往了错误设备');
          if (request.preferredExecutorDeviceId && retryRenewal) {
            retryRenewal = false;
            throw new Error('[REMOTE_AGENT_UNAVAILABLE] 名额暂时无法续租');
          }
          const generation = randomUUID();
          allocated.push({ preferred: request.preferredExecutorDeviceId, generation });
          return { deviceId: 'exec-1', generation, leaseDurationMs: 30_000 };
        },
        async release(_peer, request) {
          if (device !== 'desk') throw new Error('释放发往了错误设备');
          released.push(request.generation);
        },
        status() {}, switch: async () => ({}), sessionAllowed: () => false, sessionDelegated: () => false,
        usage() {}, delegate: async () => false, forget: () => false,
      },
    });
    onTestFinished(() => host.dispose());
    serve(link, host);
    return host;
  }
  const owner = serveHost(desk, 'desk');
  serveHost(executor, 'exec-1');
  const link = guestPort(controller);
  const timers = new Map<number, () => void>();
  let now = Date.now();
  const task = createHostShareTaskExecutor({
    writable: () => !directory.received.profileHold.held, shareDirectory: () => directory.directory,
    link: () => link, sameRegion: () => true, now: () => now, monotonic: () => now,
    setTimer(ms, fire) {
      const due = now + ms;
      timers.set(due, fire);
      return () => { timers.delete(due); };
    },
  });
  onTestFinished(() => task.dispose());
  const handoff = () => task.handoff('s1', target, () => {}, new AbortController().signal,
    { agentKind: 'claude-code', model: 'model-a' });
  const authorization = () => task.authorization('s1', target.memberKey);
  const lastRead = snapshot.lastReadFinished();
  desk.stop();
  expect(before.assertCurrent).toThrow(/expired/);
  desk.start();
  await desk.waitUntilOnline(4_000);
  await until(() => snapshot.lastReadFinished() > lastRead && retries.has(1_000));
  expect(gate.reconnect.open()).toBe(false);
  await expect(handoff()).rejects.toThrow(/REMOTE_AGENT_UNAVAILABLE/);
  expect(allocated).toHaveLength(0);
  expect(authorization()).toBeNull();
  retries.get(1_000)!();
  await until(gate.reconnect.open);
  expect(before.assertCurrent).toThrow(/expired/);

  await handoff();
  const first = authorization();
  expect(first?.executorPeer).toBe(providerShareHostPeer('a', 'exec-1'));
  expect(first?.generation).toBe(allocated[0].generation);
  now += 20_000;
  timers.get(now)!();
  await until(() => timers.has(now + 5_000));
  expect(authorization()?.generation).toBe(first?.generation);
  now += 5_000;
  timers.get(now)!();
  await until(() => allocated.length === 2 && authorization()?.generation === allocated[1].generation);
  expect(allocated[1].preferred).toBe('exec-1');
  await task.release('s1', target);
  expect(released).toEqual([allocated[1].generation]);
  expect(authorization()).toBeNull();
  expect(first!.assertCurrent).toThrow();
  expect(timers.size).toBe(0);
});
