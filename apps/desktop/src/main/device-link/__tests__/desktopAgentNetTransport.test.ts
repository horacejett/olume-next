import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type DeviceLinkClientOptions, type Envelope, type WsLike } from '@cindy/device-link';
import type { DelegationRequest } from '@cindy/agent-net-protocol';
import { createDesktopNetworkClient, bindDesktopNetworkSharing } from '../desktopAgentNetTransport.js';
import { authorizeAgentNetSharingRequest, prepareAgentNetSharingPrimary } from '../agentNetSharingPolicy.js';

const state = vi.hoisted(() => ({
  active: false, legacy: true, privateRelay: false, owner: 'owner-a', boundary: false,
  ready: true, token: vi.fn(async () => 'account-token'), open: vi.fn(), bind: vi.fn(), stop: vi.fn(),
  resync: vi.fn(), authorize: vi.fn(async () => true), admission: vi.fn(), known: vi.fn(), refresh: vi.fn(), access: vi.fn(),
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => state.owner, isAppSessionBoundaryPending: () => state.boundary,
}));
vi.mock('../selfHostedRelayRouting.js', () => ({
  activeSelfHostedRelay: () => state.privateRelay ? { credential: 'relay-only' } : null,
}));
vi.mock('../selfHostedRelayFrameAuth.js', () => ({ currentRelayFrameAuth: () => null }));
vi.mock('../directLink.js', () => ({ desktopDirectRuntime: undefined }));
vi.mock('../agentNetRuntime.js', () => ({
  isAgentNetActive: () => state.active, agentNetAllowsLegacy: () => state.legacy,
  agentNetRequiresEncryption: () => !state.legacy, agentNetSelectionKey: () => String(state.privateRelay),
  agentNetShouldProbeLegacyPeer: () => false, agentNetShouldUseLegacyPeer: () => false,
  agentNetPrefersPrimary: () => true, agentNetTransportAttestation: () => undefined,
  agentNetTransportCapabilities: () => [], verifyAgentNetTransportAttestation: () => true,
  createAgentNetOrLegacySocket: state.open,
}));
vi.mock('../agentNetSharing.js', () => ({
  agentNetSharingRoute: state.known, bindAgentNetSharing: state.bind, stopAgentNetSharing: state.stop,
}));
vi.mock('../agentNetLinkedShares.js', () => ({ linkedProviderShareAdmission: state.admission }));
vi.mock('../providerShareHost.js', () => ({
  ownedProviderShareGuestAccess: state.access, refreshProviderShareHost: state.refresh,
}));
vi.mock('../sharedTaskRuntime.js', () => ({ authorizeSharedTaskTransportRequest: state.authorize, requestSharedTaskAuthoritySync: state.resync }));


type Handler = (...args: unknown[]) => void;

class FakeWs implements WsLike {
  sent: Envelope[] = [];
  bufferedAmount = 0;
  private handlers = new Map<string, Handler[]>();
  constructor(readonly url: string, readonly headers: Record<string, string>) {}
  send(data: string): void { this.sent.push(JSON.parse(data) as Envelope); }
  close(code?: number): void { this.emit('close', code ?? 1000); }
  terminate(): void {}
  on(event: string, cb: (...args: never[]) => void): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb as Handler]);
  }
  emit(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers.get(event) ?? []) cb(...args);
  }
  push(env: Envelope): void { this.emit('message', { toString: () => JSON.stringify(env) }); }
  ack(capabilities: string[] = []): void {
    this.emit('open');
    this.push({ v: PROTOCOL_VERSION, kind: 'hello-ack', payload: {
      serverProtocolVersion: PROTOCOL_VERSION, deviceId: 'dev-self', userId: 'u1', capabilities,
    } });
  }
}

const RELAY = 'wss://relay.example/ws';
const OFFICIAL = 'wss://official.example/ws';
function fixture() {
  const sockets: FakeWs[] = [];
  const options: Pick<DeviceLinkClientOptions, 'getHello' | 'createWebSocket'> = {
    getHello: () => ({ capabilities: [], deviceName: 'd', platform: 'test', appVersion: '1', remoteControlEnabled: true, busy: false }),
    createWebSocket: (url, headers) => {
      const socket = new FakeWs(url, headers);
      sockets.push(socket);
      return socket;
    },
  };
  const client = createDesktopNetworkClient(options, {
    getWsUrl: () => state.privateRelay ? RELAY : OFFICIAL, officialWsUrl: () => OFFICIAL,
    ready: async () => state.ready, accountToken: state.token,
  });
  return { client, sockets, options };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  Object.assign(state, { active: false, legacy: true, privateRelay: false, owner: 'owner-a', boundary: false, ready: true });
  state.open.mockImplementation(async (legacy, selected) => {
    selected(state.active);
    return state.active ? new FakeWs('local', {}) : legacy();
  });
  state.admission.mockReturnValue(null);
  state.known.mockReturnValue(true);
});
afterEach(() => { vi.useRealTimers(); });

it.each([false, true])('未启用新链路时只开原连接，自建模式 %s', async privateRelay => {
  state.privateRelay = privateRelay;
  const { client, sockets } = fixture();
  try {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe(privateRelay ? RELAY : OFFICIAL);
    expect(sockets[0].headers.authorization).toBe(privateRelay ? 'CindyRelay relay-only' : 'Bearer account-token');
    expect(state.token).toHaveBeenCalledTimes(privateRelay ? 0 : 1);
    sockets[0].ack();
    expect(client.getStatus()).toBe('online');
  } finally { client.stop(); }
});

it('仅加密时不向旧服务发账号令牌或本机节点标记', async () => {
  state.active = true;
  state.legacy = false;
  const { client, sockets } = fixture();
  try {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.open).toHaveBeenCalledTimes(1);
    expect(state.token).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
  } finally { client.stop(); }
});

it('自建模式兼容旧客户端时账号令牌仅发官方地址', async () => {
  state.active = true;
  state.privateRelay = true;
  const { client, sockets } = fixture();
  try {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets.map(s => [s.url, s.headers.authorization])).toEqual(expect.arrayContaining([
      [RELAY, 'CindyRelay relay-only'], [OFFICIAL, 'Bearer account-token'],
    ]));
    expect(sockets).toHaveLength(2);
  } finally { client.stop(); }
});

it('准入失败和刷新期间切换中继都不发送凭据', async () => {
  const { client, sockets } = fixture();
  try {
    state.ready = false;
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.open).not.toHaveBeenCalled();
    client.stop();
    state.ready = true;
    state.token.mockImplementationOnce(async () => { state.privateRelay = true; return 'account-token'; });
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(0);
  } finally { client.stop(); }
});

it('设备失去持有权、路由不存在或切换账号均撤销共享授权', async () => {
  state.active = true;
  let owns = true;
  const { client, options } = fixture();
  const stop = bindDesktopNetworkSharing(client, options, () => owns);
  const request: DelegationRequest = {
    id: 'req-1', kind: 'shared-task', resourceId: 'task', hostDeviceId: 'host-device',
    networkId: 'account:test', guestDeviceId: 'guest-device', guestSigningKey: 'k',
    guestTransportKey: 't', requestedAt: 1, expiresAt: 1000,
    scope: { memberId: 'member-1', guestSubject: 'guest-1', memberVersion: 1 },
  };
  try {
    expect(await authorizeAgentNetSharingRequest(request)).toBe(true);
    prepareAgentNetSharingPrimary({} as never);
    expect(state.resync).toHaveBeenCalledOnce();
    owns = false;
    prepareAgentNetSharingPrimary({} as never);
    expect(state.resync).toHaveBeenCalledOnce();
    expect(await authorizeAgentNetSharingRequest(request)).toBe(false);
    owns = true;
    state.known.mockReturnValueOnce(null);
    expect(await authorizeAgentNetSharingRequest(request)).toBe(false);
    state.authorize.mockImplementationOnce(async () => { state.owner = 'owner-b'; return true; });
    expect(await authorizeAgentNetSharingRequest(request)).toBe(false);
  } finally { stop(); }
  stop();
  expect(state.stop).toHaveBeenCalledOnce();
  expect(await authorizeAgentNetSharingRequest(request)).toBe(false);
});
