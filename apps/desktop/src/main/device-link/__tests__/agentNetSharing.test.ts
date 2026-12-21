import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { dialog } from 'electron';
import { createDelegation, generateIdentity, createPrivateNetwork, verifyRequestProof } from '@cindy/agent-net-relay';
import { agentNetSharingSubject, type Delegation } from '@cindy/agent-net-protocol';
import { AgentNetClient } from '@cindy/agent-net-relay/client';
import { buildAgentNetSharingInvitation, parseAgentNetSharingInvitation } from '@cindy/agent-net';
import { RoutedDeviceLinkClient, sharedTaskGuestPeer, sharedTaskHostPeer } from '@cindy/device-link';
const state = vi.hoisted(() => ({ key: 'owner-a', pending: false, api: null as any,
  relay: null as any, config: null as any, allowLegacy: false, privateSharing: false,
  files: new Map<string, string>(), writes: [] as string[], http: vi.fn(), card: vi.fn(), agentNetEnabled: true, onlyEncrypted: false,
  relayConnected: true,
  sessionRoute: null as null | ((peer: string) => unknown),
  diagnostic: vi.fn(),
  scopedTarget: vi.fn(), selection: 'selected-private', listEndpoint: 'https://auth.example.test', officialBase: '', agentNetActive: true,
  generation: 0, projection: 0, relayBase: null as string | null,
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: state.diagnostic, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock('../../userDataPath.js', () => ({ getUserDataDir: () => '/unit-only-vault' }));
vi.mock('node:fs', () => ({ default: {
  existsSync: (file: string) => state.files.has(file), statSync: (file: string) => {
    if (!state.files.has(file)) throw Object.assign(new Error('File not found'), { code: 'ENOENT' });
    return { size: state.files.get(file)!.length };
  },
  readFileSync: (file: string) => state.files.get(file), mkdirSync() {},
  writeFileSync(file: string, data: string) { state.files.set(file, data); state.writes.push(file); },
  renameSync(from: string, to: string) { state.files.set(to, state.files.get(from)!); state.files.delete(from); },
  rmSync: (file: string) => state.files.delete(file),
} }));
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => ({}) }, dialog: { showSaveDialog: vi.fn() }, safeStorage: {
  encryptString: (value: string) => Buffer.from('unit-vault:' + value),
  decryptString: (value: Buffer) => {
    const text = value.toString();
    if (!text.startsWith('unit-vault:')) throw new Error('DPAPI_DECRYPT_FAILED');
    return text.slice('unit-vault:'.length);
  },
} }));
vi.mock('../../appSessionState.js', () => ({ activeOwnerScopeKey: () => state.key + ':' + state.generation + ':' + state.projection,
  getDataOwnerLifetime: () => state.generation, isAppSessionBoundaryPending: () => state.pending,
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: state.key, ownerGeneration: 1 }),
  ownerScopedUserDataPath: (file: string) => '/unit-only-vault/' + state.key + '/' + file,
  getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: state.key }) }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent() {} }));
vi.mock('../../provider-group/managementScope.js', () => ({ captureProviderManagementScope: () => () => {
  if (state.pending) throw new Error('owner changed');
} }));
vi.mock('../providerShareMemberNotes.js', () => ({ providerShareMemberNotes: { readStrict: async () => ({}) } }));
vi.mock('../../authManager.js', () => ({ getCurrentUserId: () => 'account-' + state.key, getDeviceId: () => 'self-device',
  getActiveAuthRealm: () => 'global',
  getAuthState: () => ({ isAuthenticated: true }) }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: (name: string) => name === 'deviceLinkApiBaseUrl' ? state.listEndpoint
  : name === 'agentNetApiBaseUrl' ? state.officialBase : 'https://auth.example.test' }));
vi.mock('../../serverApiClient.js', () => ({ serverApiFetch: state.card }));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: state.http }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => null }));
vi.mock('../../localDb/sharedTasks.js', () => ({ createSharedTaskJournal: () => ({ latest: async () => [] }) }));
vi.mock('../selfHostedRelayConfig.js', () => ({ secureStorageAvailable: () => true,
  readRelayConfig: () => state.config,
  relayDataPath: (area: string, file: string) => state.relayBase
    ? path.join(state.relayBase, area, file)
    : '/unit-only-vault/' + state.key + '/' + (area === 'agent-net' ? (file === 'sharing-v3.enc' ? file : 'sharing.enc') : area + '/' + file) }));
vi.mock('../selfHostedRelayRouting.js', () => ({ activeSelfHostedRelay: () => state.relay }));
vi.mock('../settings-store.js', () => ({ readDeviceLinkSettings: () => ({ agentNetEnabled: state.agentNetEnabled, remoteControlEnabled: true }) }));
vi.mock('../providerShareAvailability.js', () => ({ prepareShareAvailability: async () => null }));
vi.mock('../../maker-host/remote-provider-access-store.js', () => ({ isRemoteProviderInvocationAllowed: () => true }));
vi.mock('../../maker-host/pluginEngineRemoteUse.js', () => ({ isPluginEngineOfferedToGuests: () => true }));
vi.mock('../agentNetRuntime.js', () => ({ supportsPrivateAgentNetSharing: () => state.privateSharing, currentAgentNetClient: () => state.pending || !state.agentNetActive ? null : state.api,
  isAgentNetActive: () => state.agentNetEnabled && state.agentNetActive,
  agentNetRelayConnected: () => state.relayConnected,
  currentAgentNetScopedTarget: state.scopedTarget,
  outgoingAgentNetClient: () => state.api, outgoingAgentNetClientForRelay: () => { throw new Error('AGENT_NET_IDENTITY_MISMATCH'); },
  agentNetAllowsLegacy: () => state.allowLegacy, agentNetOnlyEncryptedByUser: () => state.onlyEncrypted, agentNetSelectionKey: () => state.selection, agentNetClientForRelay: () => null,
  openScopedAgentNetAppSocket: vi.fn(), setAgentNetScopedSessionRoute: (route: (peer: string) => unknown) => { state.sessionRoute = route; } }));
import { selectedAgentNetSharingRoute, rememberAgentNetSharingService, requestAgentNetSharing, joinAgentNetSharedTask, agentNetSharingRoute, stopAgentNetSharing, captureAgentNetSharingBoundaryClose, bindAgentNetSharing, listAgentNetSharedTasks, rememberAgentNetSharingHost, retireAgentNetSharingGuest, waitAgentNetProviderExecutorProof, checkAgentNetProviderExecutor, wakeAgentNetSharing, agentNetSharingVaultUnreadable, backupUnreadableAgentNetSharingVaults } from '../agentNetSharing.js';
import { openScopedAgentNetAppSocket } from '../agentNetRuntime.js';
const UNIT_CARD_SIGNATURE = 'unit-limited-identity-card';
function unitIdentityCard() {
  const iat = Math.floor(Date.now() / 1000), exp = iat + 300;
  return { card: ['e30', Buffer.from(JSON.stringify({ iat, exp })).toString('base64url'), UNIT_CARD_SIGNATURE].join('.'),
    expiresAt: new Date(exp * 1000).toISOString() };
}
import { sharingVaultFiles } from '../agentNetSharingVaultCore.js';
beforeEach(() => {
  vi.spyOn(sharingVaultFiles, 'read').mockImplementation((_root, file) => state.files.get(file) ?? null);
  vi.spyOn(sharingVaultFiles, 'publish').mockImplementation((_root, file, cipher, check) => {
    check();
    state.files.set(file, cipher);
    state.writes.push(file);
  });
  state.generation++;
  state.projection = 0;
  state.relayBase = null;
  state.key = 'owner-a'; state.pending = false; state.files.clear(); state.writes = [];
  state.relay = null; state.config = null; state.agentNetEnabled = true; state.onlyEncrypted = false; state.allowLegacy = false;
  state.relayConnected = true;
  state.privateSharing = false;
  state.selection = 'selected-private'; state.listEndpoint = 'https://auth.example.test'; state.officialBase = ''; state.agentNetActive = true;
  vi.mocked(dialog.showSaveDialog).mockReset().mockResolvedValue({ canceled: true, filePath: '' });
  state.http.mockReset(); state.card.mockReset();
  state.scopedTarget.mockReset();
  state.diagnostic.mockClear(); vi.mocked(openScopedAgentNetAppSocket).mockReset();
  const identity = generateIdentity('self-device'), { bootstrap } = createPrivateNetwork('Unit fixture', identity);
  state.api = new AgentNetClient('https://private.example.test', identity, bootstrap.ownerCertificate, bootstrap.rootPublicKey);
  state.card.mockImplementation(async () => unitIdentityCard());
});
afterEach(() => { stopAgentNetSharing(); vi.useRealTimers(); });

async function runningSharedTaskGuest(fail?: 'renew' | 'replace' | 'connect' | 'handshake' | Error, delay: { acquire?: number; connect?: number; replace?: number } = {}) {
  vi.useFakeTimers();
  const owner = generateIdentity('remote-host'), { bootstrap } = createPrivateNetwork('Remote test network', owner);
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'renewing-task', invitation: 'Q'.repeat(43),
    networkId: bootstrap.networkId, rootPublicKey: bootstrap.rootPublicKey, hostDeviceId: owner.deviceId, region: 'global' as const };
  let requests = 0;
  const grants: Delegation[] = [];
  let relayClosed: Parameters<typeof openScopedAgentNetAppSocket>[2];
  const wait = async (ms = 0) => { if (ms) await new Promise(resolve => setTimeout(resolve, ms)); };
  state.http.mockImplementation(async (url: string, options: RequestInit) => {
    if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'member', status: 'joined', created: true });
    if (!url.endsWith('/sharing/transport')) throw new Error('Unexpected test request');
    requests++;
    await wait(delay.acquire);
    if (requests === 2 && fail === 'renew') return Response.json({ error: { code: 'UNAVAILABLE' } }, { status: 503 });
    const body = JSON.parse(String(options.body));
    const guest = { deviceId: 'self-device', signingKey: body.signingKey, transportKey: body.transportKey } as typeof owner;
    const delegation = createDelegation(owner, bootstrap.ownerCertificate, { kind: 'shared-task', resourceId: receipt.resourceId,
      id: grants[0]?.id, guest, scope: { memberId: 'member', guestSubject: agentNetSharingSubject('account-owner-a', 'global', 'global'), memberVersion: 1 } });
    grants.push(delegation);
    return Response.json({ id: delegation.id, status: 'ready', networkId: receipt.networkId, rootPublicKey: receipt.rootPublicKey,
      certificate: bootstrap.ownerCertificate, delegation });
  });
  const socket = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0,
    replaceClient: vi.fn(async (_next?: AgentNetClient) => { await wait(delay.replace); }),
    send(raw: string) {
      const frame = JSON.parse(raw);
      if (frame.kind === 'hello') queueMicrotask(() => socket.emit('message', JSON.stringify({ v: 1, kind: 'hello-ack',
        payload: { serverProtocolVersion: 1, deviceId: 'self-device', userId: 'account-owner-a', capabilities: ['shared-task-v1'] } })));
      if (frame.kind === 'ping') queueMicrotask(() => socket.emit('message', JSON.stringify({ v: 1, kind: 'pong' })));
    },
    close() { socket.readyState = 3; socket.emit('close', 1000); },
    terminate() { socket.close(); },
  });
  if (fail === 'replace') socket.replaceClient.mockImplementationOnce(async () => { await wait(delay.replace); throw new Error('AGENT_NET_RENEW_TIMEOUT'); });
  vi.mocked(openScopedAgentNetAppSocket).mockImplementation(async (_api, _guard, onRelayClosed) => {
    relayClosed = onRelayClosed;
    await wait(delay.connect);
    if (fail instanceof Error) throw fail;
    if (fail === 'connect') { onRelayClosed?.(4410, 'access unavailable', undefined, _api.delegation); throw new Error('AGENT_NET_CLOSED_4410'); }
    if (fail === 'handshake') throw new Error('AGENT_NET_HANDSHAKE_TIMEOUT');
    setTimeout(() => socket.emit('open'), 0);
    return socket as unknown as Awaited<ReturnType<typeof openScopedAgentNetAppSocket>>;
  });
  await joinAgentNetSharedTask(buildAgentNetSharingInvitation(receipt, 'https://friend.example.test'), 'Guest');
  const options = { getWsUrl: () => 'wss://unused.example.test', getToken: async () => null,
    getHello: () => ({ deviceName: 'Guest', platform: 'test', appVersion: '1', remoteControlEnabled: false, busy: false }),
    createWebSocket: () => { throw new Error('PRIMARY_MUST_NOT_BE_REQUIRED'); } };
  const primary = new RoutedDeviceLinkClient(options), stop = bindAgentNetSharing(primary, options);
  const connection = primary.connectionFor(sharedTaskHostPeer(receipt.resourceId, owner.deviceId));
  connection.start();
  await vi.advanceTimersByTimeAsync((delay.acquire || delay.connect) ? (delay.acquire ?? 0) + (delay.connect ?? 0) + 1 : 0);
  expect(connection.getStatus()).toBe(fail === 'connect' || fail === 'handshake' || fail instanceof Error ? 'connecting' : 'online');
  return { socket, connection, stop, grants, relayClosed: (code: number, reason: string, grant = grants[0]) => relayClosed?.(code, reason, undefined, grant), requests: () => requests };
}

const sharingDiagnostics = () => state.diagnostic.mock.calls.map(([message]) => JSON.parse(String(message).slice('agent-net sharing diagnostic '.length)));

it.each([
  ['hello timeout', new Error('AGENT_NET_HANDSHAKE_TIMEOUT'), 'AGENT_NET_HANDSHAKE_TIMEOUT', undefined],
  ['upgrade refusal', new Error('AGENT_NET_UPGRADE_401'), 'AGENT_NET_UPGRADE_401', 401],
  ['nested upgrade failure', Object.assign(new Error('PRIVATE_TEXT', { cause: new Error('AGENT_NET_UPGRADE_503') }), { status: 401 }), 'AGENT_NET_UPGRADE_503', 503],
  ['status below range', new Error('AGENT_NET_UPGRADE_099'), 'OTHER', undefined],
  ['status above range', new Error('AGENT_NET_UPGRADE_600'), 'OTHER', undefined],
  ['private suffix', new Error('AGENT_NET_UPGRADE_401_PRIVATE_TOKEN'), 'OTHER', undefined],
  ['trailing newline', new Error('AGENT_NET_UPGRADE_401\n'), 'OTHER', undefined],
] as const)('preserves only safe worker connection failure categories (%s)', async (_label, error, code, status) => {
  const h = await runningSharedTaskGuest(error);
  try {
    const rows = sharingDiagnostics(), acquired = rows.find(row => row.stage === 'acquire' && row.outcome === 'ok');
    expect(rows).toContainEqual(expect.objectContaining({ stage: 'connect', outcome: 'failed',
      code, resource: acquired.resource, grant: acquired.grant }));
    expect(rows.find(row => row.stage === 'connect' && row.outcome === 'failed')?.status).toBe(status);
    expect(JSON.stringify(rows)).not.toContain('PRIVATE_');
    expect(rows.some(row => row.stage === 'relay-close')).toBe(false);
  } finally { h.connection.stop(); h.stop(); }
});

it('records the candidate connection credential when renewal is refused before commit', async () => {
  const h = await runningSharedTaskGuest();
  h.socket.replaceClient.mockImplementationOnce(async next => {
    h.relayClosed(4410, 'access unavailable', next!.delegation);
    throw new Error('AGENT_NET_CLOSED_4410');
  });
  try {
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(sharingDiagnostics()).toContainEqual(expect.objectContaining({ stage: 'relay-close', closeCode: 4410, remainingMs: 30 * 60_000 }));
    expect(sharingDiagnostics()).toContainEqual(expect.objectContaining({ stage: 'replace', outcome: 'failed',
      remainingMs: 30 * 60_000, activeRemainingMs: 60_000 }));
  } finally { h.connection.stop(); h.stop(); }
});

it('leaves the relay credential unknown when an older worker omits its snapshot', async () => {
  const h = await runningSharedTaskGuest();
  try {
    vi.mocked(openScopedAgentNetAppSocket).mock.calls[0][2]!(4410, 'access unavailable');
    expect(sharingDiagnostics().at(-1)).toMatchObject({ stage: 'relay-close', closeCode: 4410 });
    expect(sharingDiagnostics().at(-1)).not.toHaveProperty('grant');
  } finally { h.connection.stop(); h.stop(); }
});

it('records an initial relay rejection with its resource and grant before open resolves', async () => {
  const h = await runningSharedTaskGuest('connect');
  try {
    const rows = sharingDiagnostics(), acquired = rows.find(row => row.stage === 'acquire' && row.outcome === 'ok');
    expect(rows).toContainEqual(expect.objectContaining({ stage: 'relay-close', closeCode: 4410, serverReason: 'access unavailable',
      resource: acquired.resource, grant: acquired.grant }));
    expect(rows).toContainEqual(expect.objectContaining({ stage: 'connect', outcome: 'failed', code: 'AGENT_NET_CLOSED_4410' }));
  } finally { h.connection.stop(); h.stop(); }
});

it.each([undefined, 'replace'] as const)('times each sharing phase independently (failure=%s)', async failure => {
  const h = await runningSharedTaskGuest(failure, { acquire: 250, connect: 20, replace: 30 });
  try {
    expect(sharingDiagnostics()).toContainEqual(expect.objectContaining({ stage: 'acquire', outcome: 'ok', elapsedMs: 250 }));
    expect(sharingDiagnostics()).toContainEqual(expect.objectContaining({ stage: 'connect', outcome: 'ok', elapsedMs: 20 }));
    await vi.advanceTimersByTimeAsync(h.grants[0].expiresAt - Date.now() - 60_000 + 280);
    expect(sharingDiagnostics()).toContainEqual(expect.objectContaining({ stage: 'renew', outcome: 'ok', elapsedMs: 250 }));
    expect(sharingDiagnostics()).toContainEqual(expect.objectContaining({ stage: 'replace', outcome: failure ? 'failed' : 'ok', elapsedMs: 30 }));
  } finally { h.connection.stop(); h.stop(); }
});

it('renews an Agent-Net shared task twice without closing its running socket', async () => {
  const h = await runningSharedTaskGuest();
  try {
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(h.socket.replaceClient).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(h.socket.replaceClient).toHaveBeenCalledTimes(2);
    expect(h.requests()).toBe(3);
    expect(h.connection.getStatus()).toBe('online');
    expect(h.connection.getConnectionIssue()).toBeNull();
  } finally { h.connection.stop(); h.stop(); }
});

it.each(['renew', 'replace'] as const)('records a %s failure and keeps the five-second shared-task retry', async stage => {
  const h = await runningSharedTaskGuest(stage);
  try {
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    const records = state.diagnostic.mock.calls.map(([message]) => String(message));
    expect(records.some(line => line.includes(`"stage":"${stage}"`) && line.includes('"outcome":"failed"') && line.includes('"retryMs":5000'))).toBe(true);
    if (stage === 'renew') expect(records.some(line => line.includes('"status":503'))).toBe(true);
    else {
      expect(records.some(line => line.includes('"code":"AGENT_NET_RENEW_TIMEOUT"'))).toBe(true);
      const rows = sharingDiagnostics(), acquired = rows.find(row => row.stage === 'acquire' && row.outcome === 'ok');
      const renewed = rows.find(row => row.stage === 'renew' && row.outcome === 'ok');
      expect(renewed.grant).toBe(acquired.grant);
      expect(rows).toContainEqual(expect.objectContaining({ stage: 'replace', outcome: 'failed', grant: renewed.grant,
        remainingMs: 30 * 60_000, activeGrant: acquired.grant, activeRemainingMs: 60_000 }));
      h.relayClosed(4410, 'access unavailable');
      expect(sharingDiagnostics().at(-1)).toMatchObject({ stage: 'relay-close', grant: acquired.grant });
    }
    const before = h.socket.replaceClient.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4999);
    expect(h.socket.replaceClient).toHaveBeenCalledTimes(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.socket.replaceClient).toHaveBeenCalledTimes(before + 1);
    expect(h.connection.getStatus()).toBe('online');
    const text = JSON.stringify(state.diagnostic.mock.calls);
    expect(text).not.toMatch(/renewing-task|friend\.example|unit-limited-identity-card/);
  } finally { h.connection.stop(); h.stop(); }
});

it.each(['account', 'endpoint', 'selection'] as const)(
  'does not read another scope after a complete %s switch between proof ticks', async change => {
    vi.useFakeTimers();
    try {
      state.scopedTarget.mockReturnValue(null);
      const pending = Promise.allSettled([waitAgentNetProviderExecutorProof({
        shareId: 'rotating-share', memberId: 'member', guestDeviceId: 'guest', executorDeviceId: 'self-device',
      }, randomUUID())]);
      const reads = state.scopedTarget.mock.calls.length;
      if (change === 'account') state.key = 'owner-b';
      else if (change === 'endpoint') state.listEndpoint = 'https://other.example.test';
      else state.selection = 'other-relay';
      await vi.advanceTimersByTimeAsync(25);
      state.relayConnected = false;
      await vi.advanceTimersByTimeAsync(25);
      expect(await pending).toMatchObject([{ status: 'rejected', reason: { message: 'AGENT_NET_OWNER_CHANGED' } }]);
      expect(state.scopedTarget).toHaveBeenCalledTimes(reads);
    } finally {
      vi.useRealTimers();
    }
  },
);

it('keeps another paired desktop’s private task in the owner’s list', async () => {
  const route = { ...selectedAgentNetSharingRoute('shared-task')!, v: 3 as const };
  rememberAgentNetSharingService(route);
  state.http.mockImplementation(async (url: string, options: RequestInit) => {
    if (!url.endsWith('/private-sharing/shared-tasks')) return Response.json({ sharedTasks: [] });
    expect(new Headers(options.headers).get('x-agent-net-authorization')).toMatch(/^AgentNet /);
    return Response.json({ sharedTasks: [{
      sharedTaskId: 'other-task', hostDeviceId: 'other-device', ownerAccountId: state.api.certificate.subject,
    }] });
  });
  await expect(listAgentNetSharedTasks(vi.fn())).resolves.toMatchObject({
    sharedTasks: [{ sharedTaskId: 'other-task', hostDeviceId: 'other-device', ownerAccountId: 'account-owner-a' }],
  });
  expect(agentNetSharingRoute('shared-task', 'other-task')).toBeNull();
});

it('stores private routes outside the old sharing vault', () => {
  const route = selectedAgentNetSharingRoute('shared-task')!;
  rememberAgentNetSharingHost('shared-task', 'old-task', route);
  const legacyFile = '/unit-only-vault/owner-a/sharing.enc';
  const before = state.files.get(legacyFile);
  rememberAgentNetSharingHost('shared-task', 'private-task', { ...route, v: 3 });
  expect(state.files.get(legacyFile)).toBe(before);
  stopAgentNetSharing();
  expect(agentNetSharingRoute('shared-task', 'old-task')).toMatchObject({ v: 2 });
  expect(agentNetSharingRoute('shared-task', 'private-task')).toMatchObject({ v: 3 });
});

it('rejects a private invitation to the current member network', async () => {
  const { server, ...route } = selectedAgentNetSharingRoute('shared-task')!;
  const link = buildAgentNetSharingInvitation({
    ...route, v: 3, resourceId: 'other-task', hostDeviceId: 'other-device', invitation: 'Q'.repeat(43),
  }, server);
  state.http.mockResolvedValueOnce(Response.json({
    sharedTaskId: 'other-task', status: 'joined', memberId: 'guest-member', created: true,
  }));
  await expect(joinAgentNetSharedTask(link, 'Owner')).rejects.toThrow('SHARED_TASK_SELF_JOIN');
  expect(state.http).not.toHaveBeenCalled();
  expect(agentNetSharingRoute('shared-task', 'other-task')).toBeNull();
});
it('publishes the local relay external address while the owner uses its loopback member API', async () => {
  const old = state.api;
  state.api = new AgentNetClient('http://127.0.0.1:3348', old.identity, old.certificate, old.rootPublicKey);
  state.relay = { relayId: old.certificate.networkId.slice('private:'.length) };
  state.config = { active: { origin: 'host' }, host: { listenAll: false, port: 3348, externalUrl: 'https://home.example.test' } };
  const route = selectedAgentNetSharingRoute('provider-share')!;
  expect(route.server).toBe('https://home.example.test');
  const { server, ...receipt } = route;
  expect(parseAgentNetSharingInvitation(buildAgentNetSharingInvitation({ ...receipt, invitation: 'Q'.repeat(43) }, server))?.server)
    .toBe('https://home.example.test');
  state.http.mockResolvedValueOnce(Response.json({ shares: [] }));
  await requestAgentNetSharing(route, '/api/device-link/provider-shares', { method: 'GET' });
  expect(state.http.mock.calls[0][0]).toBe('http://127.0.0.1:3348/api/agent-net/sharing/provider-shares');
  state.config.host.externalUrl = null;
  expect(() => selectedAgentNetSharingRoute('shared-task')).toThrow('AGENT_NET_PUBLIC_SHARING_URL_REQUIRED');
});
function accountJoinedShare(shareId: string, memberId: string) {
  return { shareId, memberId, providerId: 'claude', providerLabel: 'Remote', hostDeviceId: 'remote-host', deviceName: 'Owner',
    owner: { displayName: 'Owner', avatarUrl: null, region: 'global' }, status: 'active', hostOnline: true, hostCapable: true };
}
function officialAccountServer(network: { networkId: string; rootPublicKey: string }, options: { memberships?: () => Response } = {}) {
  const reads: string[] = [];
  state.http.mockImplementation(async (url: string, init?: RequestInit) => {
    const { origin, pathname } = new URL(String(url));
    expect(origin).toBe('https://official.example.test');
    reads.push(pathname);
    const authorization = new Headers(init?.headers).get('authorization');
    if (pathname === '/api/agent-net/info') return Response.json({ features: ['provider-share-memberships-v1'] });
    if (pathname === '/api/agent-net/sharing/provider-shares/memberships') {
      expect(authorization).toMatch(/^AgentNetAccount /);
      return options.memberships?.() ?? Response.json({ memberships: [{ shareId: 'account-share', ...network }] });
    }
    expect(pathname).toBe('/api/agent-net/sharing/provider-shares/received');
    expect(authorization).toMatch(/^AgentNetIdentity /);
    return Response.json({ shares: [accountJoinedShare('account-share', 'account-member')] });
  });
  return { count: (suffix: string) => reads.filter(pathname => pathname.endsWith(suffix)).length };
}
it('sends a key-bound short-lived card to the private service and persists only via the secure vault', async () => {
  const route = selectedAgentNetSharingRoute('shared-task')!;
  rememberAgentNetSharingService(route);
  state.http.mockImplementation(async (url: string, options: RequestInit) => {
    expect(url).toBe(route.server + '/api/agent-net/sharing/shared-tasks');
    const headers = new Headers(options.headers), auth = headers.get('authorization')!;
    expect(auth.startsWith('AgentNetIdentity ')).toBe(true); expect(auth.includes('Bearer')).toBe(false);
    const envelope = JSON.parse(Buffer.from(auth.slice('AgentNetIdentity '.length), 'base64url').toString());
    expect(envelope.card.endsWith('.' + UNIT_CARD_SIGNATURE)).toBe(true);
    expect(verifyRequestProof(envelope.signingKey, envelope.proof, 'POST', '/api/agent-net/sharing/shared-tasks',
      Buffer.from(String(options.body)), Date.now())).toBe(true);
    expect(headers.get('x-agent-net-authorization')?.startsWith('AgentNet ')).toBe(true);
    return Response.json({ sharedTaskId: 'created-task', revision: 1 }, { status: 201 });
  });
  await expect(requestAgentNetSharing(route, '/api/device-link/shared-tasks', { method: 'POST', body: { sessionId: 'session', title: 'Unit' } }))
    .resolves.toMatchObject({ sharedTaskId: 'created-task' });
  expect(state.card).toHaveBeenCalledWith('/api/me/identity-card', expect.objectContaining({
    body: { audience: 'cindy-agent-net-sharing', purpose: 'network-session', nonce: expect.stringMatching(/^[a-f0-9]{64}$/) },
  }));
  expect(state.files.size).toBe(1);
  expect([...state.files.values()][0]).not.toContain(UNIT_CARD_SIGNATURE);
  expect(state.writes.every(file => file.startsWith('/unit-only-vault/owner-a/'))).toBe(true);
});
it('pins an explicit guest invitation and rejects a conflicting root before any second join', async () => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'guest-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  state.http.mockResolvedValue(Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true }));
  const link = buildAgentNetSharingInvitation(receipt, 'https://friend.example.test');
  await expect(joinAgentNetSharedTask(link, 'Guest')).resolves.toMatchObject({ memberId: 'guest-member' });
  const route = agentNetSharingRoute('shared-task', receipt.resourceId)!;
  expect(route.server).toBe('https://friend.example.test'); expect(route.rootPublicKey).toBe(receipt.rootPublicKey);
  state.api = null;
  const options = { getWsUrl: () => 'wss://unavailable.example.test', getToken: async () => null,
    getHello: () => ({ deviceName: 'Guest', platform: 'test', appVersion: '1', remoteControlEnabled: false, busy: false }),
    createWebSocket: () => { throw new Error('PRIMARY_MUST_NOT_BE_REQUIRED'); } };
  const primary = new RoutedDeviceLinkClient(options);
  const stop = bindAgentNetSharing(primary, options);
  expect(primary.connectionFor(sharedTaskHostPeer(receipt.resourceId, receipt.hostDeviceId))).not.toBe(primary);
  stop();
  const { bootstrap } = createPrivateNetwork('Other fixture', generateIdentity('different-host'));
  const conflict = buildAgentNetSharingInvitation({ ...receipt, rootPublicKey: bootstrap.rootPublicKey }, 'https://friend.example.test');
  await expect(joinAgentNetSharedTask(conflict, 'Guest')).rejects.toThrow('ROUTE_CONFLICT');
  expect(state.http).toHaveBeenCalledOnce();
});
const FRIEND_SHARING_ORIGIN = 'https://friend.example.test';

function isFriendSharingOrigin(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'https:' && parsed.origin === FRIEND_SHARING_ORIGIN;
}

it('routes fixture requests only to the exact HTTPS sharing origin', () => {
  expect(isFriendSharingOrigin(`${FRIEND_SHARING_ORIGIN}/api/device-link/shared-tasks`)).toBe(true);
  expect(isFriendSharingOrigin('https://friend.example.test:443/shared-tasks')).toBe(true);
  expect(isFriendSharingOrigin('https://friend.example.test:8443/shared-tasks')).toBe(false);
  expect(isFriendSharingOrigin('https://friend.example.test.local/shared-tasks')).toBe(false);
  expect(isFriendSharingOrigin('http://friend.example.test/shared-tasks')).toBe(false);
  expect(isFriendSharingOrigin(`blob:${FRIEND_SHARING_ORIGIN}/fixture`)).toBe(false);
  expect(isFriendSharingOrigin('/shared-tasks')).toBe(false);
});

it('does not reuse a previous guest listing after departure and readmission to the same task', async () => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'readmitted-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  const guestRow = { sharedTaskId: receipt.resourceId, sessionId: 'previous-session', hostDeviceId: receipt.hostDeviceId,
    ownerAccountId: 'remote-owner', title: 'Previous', revision: 1 };
  const invitation = buildAgentNetSharingInvitation(receipt, 'https://friend.example.test');
  let page: Record<string, unknown> = { sharedTasks: [guestRow] };
  state.http.mockImplementation(async (url: string) => {
    if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true });
    return Response.json(isFriendSharingOrigin(url) ? page : { sharedTasks: [] });
  });
  await joinAgentNetSharedTask(invitation, 'Guest');
  await expect(listAgentNetSharedTasks(vi.fn())).resolves.toMatchObject({ sharedTasks: [guestRow] });
  retireAgentNetSharingGuest('shared-task', receipt.resourceId);
  await joinAgentNetSharedTask(invitation, 'Guest');
  page = { sharedTasks: [], authorityIncomplete: true };
  await expect(listAgentNetSharedTasks(vi.fn())).resolves.toMatchObject({ sharedTasks: [], unavailableSharedTaskIds: [receipt.resourceId] });
  expect(agentNetSharingRoute('shared-task', receipt.resourceId)?.retired).toBe(false);
});
it.each([
  { late: 'the previous listing', lists: true },
  { late: 'a listing without the task', lists: false },
])('ignores $late that arrives after a quick departure and readmission to the same task', async ({ lists }) => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'quick-readmit-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  const guestRow = { sharedTaskId: receipt.resourceId, sessionId: 'previous-session', hostDeviceId: receipt.hostDeviceId,
    ownerAccountId: 'remote-owner', title: 'Previous', revision: 1 };
  const invitation = buildAgentNetSharingInvitation(receipt, 'https://friend.example.test');
  let page: Record<string, unknown> = { sharedTasks: [guestRow] };
  let held: PromiseWithResolvers<Response> | null = null;
  const started = Promise.withResolvers<void>();
  state.http.mockImplementation(async (url: string) => {
    if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true });
    if (!isFriendSharingOrigin(url)) return Response.json({ sharedTasks: [] });
    if (held && url.endsWith('/shared-tasks')) { const pending = held; held = null; started.resolve(); return pending.promise; }
    return Response.json(page);
  });
  const list = () => listAgentNetSharedTasks(vi.fn()) as Promise<{ sharedTasks: unknown[]; unavailableSharedTaskIds: string[] }>;
  await joinAgentNetSharedTask(invitation, 'Guest');
  await expect(list()).resolves.toMatchObject({ sharedTasks: [guestRow] });
  const response = Promise.withResolvers<Response>();
  held = response;
  const late = list();
  await started.promise;
  retireAgentNetSharingGuest('shared-task', receipt.resourceId);
  await joinAgentNetSharedTask(invitation, 'Guest');
  const readmitted = agentNetSharingRoute('shared-task', receipt.resourceId);
  expect(readmitted).toMatchObject({ memberId: 'guest-member', retired: false });
  response.resolve(Response.json({ sharedTasks: lists ? [guestRow] : [] }));
  await late;
  expect(agentNetSharingRoute('shared-task', receipt.resourceId)).toEqual(readmitted);

  page = { sharedTasks: [], authorityIncomplete: true };
  await expect(list()).resolves.toMatchObject({ sharedTasks: [], unavailableSharedTaskIds: [receipt.resourceId] });

  const current = { ...guestRow, sessionId: 'current-session', title: 'Current' };
  page = { sharedTasks: [current] };
  await expect(list()).resolves.toMatchObject({ sharedTasks: [current] });
  page = { sharedTasks: [], authorityIncomplete: true };
  await expect(list()).resolves.toMatchObject({ sharedTasks: [current], unavailableSharedTaskIds: [receipt.resourceId] });
  page = { sharedTasks: [] };
  await expect(list()).resolves.toMatchObject({ sharedTasks: [], unavailableSharedTaskIds: [] });
  expect(agentNetSharingRoute('shared-task', receipt.resourceId)?.retired).toBe(true);
});
it('identifies only the current guest host before the origin has ever listed the joined task', async () => {
  const receipt = { v: 3 as const, kind: 'shared-task' as const, resourceId: 'new-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  const invitation = buildAgentNetSharingInvitation(receipt, 'https://friend.example.test');
  const peer = sharedTaskHostPeer(receipt.resourceId, receipt.hostDeviceId);
  let incomplete = true;
  state.http.mockImplementation(async (url: string) => {
    if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'member', status: 'joined', created: true });
    if (isFriendSharingOrigin(url)) return Response.json({ sharedTasks: [], authorityIncomplete: incomplete });
    return Response.json({ sharedTasks: [], authorityIncomplete: true, unavailableSharedTaskIds: [receipt.resourceId] });
  });
  const list = () => listAgentNetSharedTasks(vi.fn());
  await joinAgentNetSharedTask(invitation, 'Guest');
  await expect(list()).resolves.toMatchObject({ sharedTasks: [], pendingGuestPeers: new Set([peer]) });
  incomplete = false;
  const confirmed = await list();
  expect(confirmed).not.toHaveProperty('pendingGuestPeers');
  expect(agentNetSharingRoute('shared-task', receipt.resourceId)?.retired).toBe(true);
  incomplete = true;
  await expect(list()).resolves.not.toHaveProperty('pendingGuestPeers');
  await joinAgentNetSharedTask(invitation, 'Guest');
  await expect(list()).resolves.toMatchObject({ sharedTasks: [], pendingGuestPeers: new Set([peer]) });
  retireAgentNetSharingGuest('shared-task', receipt.resourceId);
  await expect(list()).resolves.not.toHaveProperty('pendingGuestPeers');
});

it('keeps a joined guest task listed as unavailable while its origin returns an incomplete list, and retires it once a complete list omits it', async () => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'partial-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  const guestRow = { sharedTaskId: receipt.resourceId, sessionId: 'remote-session', hostDeviceId: receipt.hostDeviceId,
    ownerAccountId: 'remote-owner', title: 'Partial', revision: 1 };
  const hosted = selectedAgentNetSharingRoute('shared-task')!;
  rememberAgentNetSharingHost('shared-task', 'hosted-task', { ...hosted, server: 'https://friend.example.test', networkId: receipt.networkId });
  let page: Record<string, unknown> = { sharedTasks: [guestRow] };
  state.http.mockImplementation(async (url: string) => {
    if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true });
    if (isFriendSharingOrigin(url) && url.endsWith('/shared-tasks')) return Response.json(page);
    return Response.json({ sharedTasks: [] });
  });
  await joinAgentNetSharedTask(buildAgentNetSharingInvitation(receipt, 'https://friend.example.test'), 'Guest');
  await expect(listAgentNetSharedTasks(vi.fn())).resolves.toMatchObject({ sharedTasks: [guestRow] });

  page = { sharedTasks: [], unavailableSharedTaskIds: ['elsewhere-task'], authorityIncomplete: true };
  const partial = await listAgentNetSharedTasks(vi.fn()) as { sharedTasks: unknown[]; unavailableSharedTaskIds: string[]; authorityIncomplete?: true };
  expect(partial.authorityIncomplete).toBe(true);
  expect(partial.sharedTasks).toEqual([guestRow]);
  expect(new Set(partial.unavailableSharedTaskIds)).toEqual(new Set([receipt.resourceId, 'hosted-task', 'elsewhere-task']));
  expect(agentNetSharingRoute('shared-task', receipt.resourceId)).toMatchObject({ memberId: 'guest-member', retired: false });

  page = { sharedTasks: [guestRow] };
  const recovered = await listAgentNetSharedTasks(vi.fn()) as { sharedTasks: unknown[]; authorityIncomplete?: true };
  expect(recovered).toMatchObject({ sharedTasks: [guestRow], unavailableSharedTaskIds: [] });
  expect(recovered.authorityIncomplete).toBeUndefined();

  page = { sharedTasks: [] };
  const complete = await listAgentNetSharedTasks(vi.fn()) as { sharedTasks: unknown[]; authorityIncomplete?: true };
  expect(complete).toMatchObject({ sharedTasks: [], unavailableSharedTaskIds: [] });
  expect(complete.authorityIncomplete).toBeUndefined();
  expect(agentNetSharingRoute('shared-task', receipt.resourceId)?.retired).toBe(true);

  page = { sharedTasks: [], authorityIncomplete: true };
  const afterRetire = await listAgentNetSharedTasks(vi.fn()) as { sharedTasks: unknown[] };
  expect(afterRetire.sharedTasks).toEqual([]);
});
it('rebuilds a shared-task guest connection closed with 4410 once listed active and retires without reviving once omitted', async () => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'revive-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  const guestRow = { sharedTaskId: receipt.resourceId, sessionId: 'remote-session', hostDeviceId: receipt.hostDeviceId,
    ownerAccountId: 'remote-owner', title: 'Revive', revision: 1 };
  let page: Record<string, unknown> = { sharedTasks: [guestRow] };
  state.http.mockImplementation(async (url: string) => {
    if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true });
    if (isFriendSharingOrigin(url) && url.endsWith('/shared-tasks')) return Response.json(page);
    return Response.json({ sharedTasks: [] });
  });
  await joinAgentNetSharedTask(buildAgentNetSharingInvitation(receipt, 'https://friend.example.test'), 'Guest');
  const options = { getWsUrl: () => 'wss://unavailable.example.test', getToken: async () => null,
    getHello: () => ({ deviceName: 'Guest', platform: 'test', appVersion: '1', remoteControlEnabled: false, busy: false }),
    createWebSocket: () => { throw new Error('PRIMARY_MUST_NOT_BE_REQUIRED'); } };
  const primary = new RoutedDeviceLinkClient(options), stop = bindAgentNetSharing(primary, options);
  const peer = sharedTaskHostPeer(receipt.resourceId, receipt.hostDeviceId);
  try {
    const dead = primary.connectionFor(peer);
    expect(dead).not.toBe(primary);
    (dead as unknown as { setConnectionIssue(issue: unknown): void }).setConnectionIssue({ kind: 'device-removed', closeCode: 4410, at: Date.now() });

    page = { sharedTasks: [], authorityIncomplete: true };
    await listAgentNetSharedTasks(vi.fn());
    expect(primary.connectionFor(peer)).toBe(dead);
    expect(agentNetSharingRoute('shared-task', receipt.resourceId)?.retired).toBe(false);

    page = { sharedTasks: [guestRow] };
    await listAgentNetSharedTasks(vi.fn());
    const rebuilt = primary.connectionFor(peer);
    expect(rebuilt).not.toBe(dead);
    expect(rebuilt).not.toBe(primary);
    expect(rebuilt.getConnectionIssue()).toBeNull();

    (rebuilt as unknown as { setConnectionIssue(issue: unknown): void }).setConnectionIssue({ kind: 'device-removed', closeCode: 4410, at: Date.now() });
    page = { sharedTasks: [] };
    await listAgentNetSharedTasks(vi.fn());
    expect(agentNetSharingRoute('shared-task', receipt.resourceId)?.retired).toBe(true);
    const blocked = primary.connectionFor(peer);
    expect(blocked).not.toBe(rebuilt);
    expect(blocked).not.toBe(primary);
    expect(blocked.getStatus()).toBe('stopped');
  } finally {
    stop();
  }
});
it('defers reviving a 4410 shared-task guest connection until an active server Retry-After expires', async () => {
  vi.useFakeTimers();
  let primary: RoutedDeviceLinkClient | undefined;
  let stop: (() => void) | undefined;
  try {
    const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'revive-429-task', invitation: randomBytes(32).toString('base64url'),
      networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
    const guestRow = { sharedTaskId: receipt.resourceId, sessionId: 'remote-session', hostDeviceId: receipt.hostDeviceId,
      ownerAccountId: 'remote-owner', title: 'Revive 429', revision: 1 };
    state.http.mockImplementation(async (url: string) => {
      if (url.endsWith('/join')) return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true });
      if (url.endsWith('/sharing/transport')) return Response.json({ error: { code: 'TOO_MANY_REQUESTS' } }, { status: 429, headers: { 'retry-after': '180' } });
      if (isFriendSharingOrigin(url) && url.endsWith('/shared-tasks')) return Response.json({ sharedTasks: [guestRow] });
      return Response.json({ sharedTasks: [] });
    });
    await joinAgentNetSharedTask(buildAgentNetSharingInvitation(receipt, 'https://friend.example.test'), 'Guest');
    const options = { getWsUrl: () => 'wss://unavailable.example.test', getToken: async () => null,
      getHello: () => ({ deviceName: 'Guest', platform: 'test', appVersion: '1', remoteControlEnabled: false, busy: false }),
      createWebSocket: () => { throw new Error('PRIMARY_MUST_NOT_BE_REQUIRED'); } };
    primary = new RoutedDeviceLinkClient(options);
    stop = bindAgentNetSharing(primary, options);
    const peer = sharedTaskHostPeer(receipt.resourceId, receipt.hostDeviceId);
    const transportCalls = () => state.http.mock.calls.filter(([url]) => String(url).endsWith('/sharing/transport')).length;

    state.http.mockClear();
    primary.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(transportCalls()).toBe(1);

    const dead = primary.connectionFor(peer);
    expect(dead).not.toBe(primary);
    dead.stop();
    (dead as unknown as { setConnectionIssue(issue: unknown): void }).setConnectionIssue({ kind: 'device-removed', closeCode: 4410, at: Date.now() });

    await vi.advanceTimersByTimeAsync(30_000);
    await listAgentNetSharedTasks(vi.fn());
    await vi.advanceTimersByTimeAsync(10);
    expect(primary.connectionFor(peer)).toBe(dead);
    expect(transportCalls()).toBe(1);

    await vi.advanceTimersByTimeAsync(160_000);
    await listAgentNetSharedTasks(vi.fn());
    await vi.advanceTimersByTimeAsync(10);
    const rebuilt = primary.connectionFor(peer);
    expect(rebuilt).not.toBe(dead);
    expect(rebuilt).not.toBe(primary);
    expect(rebuilt.getConnectionIssue()).toBeNull();
    expect(transportCalls()).toBe(2);
  } finally {
    primary?.stop();
    stop?.();
    vi.useRealTimers();
  }
});
it('lets a cross-account session through only where the routed client accepts that resource', async () => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'left-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  state.http.mockResolvedValue(Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true }));
  await joinAgentNetSharedTask(buildAgentNetSharingInvitation(receipt, 'https://friend.example.test'), 'Guest');
  const options = { getWsUrl: () => 'wss://unavailable.example.test', getToken: async () => null,
    getHello: () => ({ deviceName: 'Guest', platform: 'test', appVersion: '1', remoteControlEnabled: false, busy: false }),
    createWebSocket: () => { throw new Error('PRIMARY_MUST_NOT_BE_REQUIRED'); } };
  const primary = new RoutedDeviceLinkClient(options), stop = bindAgentNetSharing(primary, options);
  const host = sharedTaskHostPeer(receipt.resourceId, receipt.hostDeviceId);
  const selected = selectedAgentNetSharingRoute('shared-task')!;
  rememberAgentNetSharingHost('shared-task', 'own-task', selected);
  rememberAgentNetSharingHost('shared-task', 'unreachable-task', { ...selected, networkId: 'private:other-relay' });
  const visitor = (task: string) => sharedTaskGuestPeer(task, 'guest-member', 'guest-device');
  expect(state.sessionRoute!(visitor('own-task'))).toBe('primary');
  expect(state.sessionRoute!(visitor('unreachable-task'))).toBeNull();
  expect(state.sessionRoute!(visitor('never-installed'))).toBe('primary');
  retireAgentNetSharingGuest('shared-task', receipt.resourceId);
  expect(primary.connectionFor(host)).not.toBe(primary);
  expect(state.sessionRoute!(host)).toBeNull();
  stop();
  expect(state.sessionRoute!(visitor('own-task'))).toBeNull();
});
it('discards a late join after an account boundary without writing into the next owner vault', async () => {
  const receipt = { v: 2 as const, kind: 'shared-task' as const, resourceId: 'late-task', invitation: randomBytes(32).toString('base64url'),
    networkId: 'private:remote', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'remote-host', region: 'global' as const };
  state.http.mockImplementation(async () => {
    state.key = 'owner-b';
    return Response.json({ sharedTaskId: receipt.resourceId, memberId: 'guest-member', status: 'joined', created: true });
  });
  await expect(joinAgentNetSharedTask(buildAgentNetSharingInvitation(receipt, 'https://friend.example.test'), 'Guest'))
    .rejects.toThrow('OWNER_CHANGED');
  expect(state.writes.every(file => file.startsWith('/unit-only-vault/owner-a/'))).toBe(true);
  expect([...state.files.keys()].some(file => file.includes('owner-b'))).toBe(false);
});
it('closes an already-hosted task through the old owner authority while the account boundary is pending', async () => {
  const route = selectedAgentNetSharingRoute('shared-task')!;
  rememberAgentNetSharingHost('shared-task', 'hosted-task', route);
  state.pending = true;
  const close = captureAgentNetSharingBoundaryClose('unit-outgoing-access', 'https://auth.example.test');
  state.http.mockResolvedValueOnce(Response.json({ sharedTaskId: 'hosted-task', status: 'closed' }));
  await expect(close('hosted-task')).resolves.toMatchObject({ status: 'closed' });
  expect(state.http.mock.calls.at(-1)?.[0]).toBe(route.server + '/api/agent-net/sharing/shared-tasks/hosted-task/close');
  expect(state.card.mock.calls.at(-1)?.[1]).toMatchObject({ token: 'unit-outgoing-access', skipAutoRefresh: true });
  stopAgentNetSharing();
  state.http.mockResolvedValueOnce(Response.json({ sharedTaskId: 'hosted-task', status: 'closed' }));
  await expect(captureAgentNetSharingBoundaryClose('unit-outgoing-access', 'https://auth.example.test')('hosted-task'))
    .resolves.toMatchObject({ status: 'closed' });
  expect(state.writes.every(file => file.startsWith('/unit-only-vault/owner-a/'))).toBe(true);
  const lan = { ...route, server: 'http://192.168.1.20:3348', resourceId: 'lan-task' };
  state.files.set('/unit-only-vault/owner-a/sharing.enc', Buffer.from('unit-vault:' + JSON.stringify(
    { version: 2, seed: randomBytes(32).toString('base64url'), routes: [lan] })).toString('base64'));
  state.http.mockResolvedValueOnce(Response.json({ sharedTaskId: 'lan-task', status: 'closed' }));
  await expect(captureAgentNetSharingBoundaryClose('unit-outgoing-access', 'https://auth.example.test')('lan-task'))
    .resolves.toMatchObject({ status: 'closed' });
  expect(state.http.mock.calls.at(-1)?.[0]).toBe(state.api.base + '/api/agent-net/sharing/shared-tasks/lan-task/close');
});
it('observes an outgoing committed create and closes it with captured credentials after the account changes', async () => {
  const route = selectedAgentNetSharingRoute('shared-task')!; rememberAgentNetSharingService(route);
  const close = captureAgentNetSharingBoundaryClose('unit-outgoing-access', 'https://auth.example.test');
  let started!: () => void, finish!: (response: Response) => void;
  const sent = new Promise<void>(resolve => { started = resolve; });
  state.http.mockImplementationOnce(() => { started(); return new Promise<Response>(resolve => { finish = resolve; }); });
  const observed = vi.fn();
  const create = requestAgentNetSharing(route, '/api/device-link/shared-tasks', { method: 'POST',
    body: { sessionId: 'session', title: 'Unit' }, observeResponse: observed });
  const rejected = expect(create).rejects.toThrow('OWNER_CHANGED');
  await sent; state.key = 'owner-b'; stopAgentNetSharing();
  finish(Response.json({ sharedTaskId: 'late-created', revision: 1 })); await rejected;
  expect(observed).toHaveBeenCalledWith({ sharedTaskId: 'late-created', revision: 1 });
  state.http.mockResolvedValueOnce(Response.json({ sharedTaskId: 'late-created', status: 'closed' }));
  await expect(close('late-created')).resolves.toMatchObject({ status: 'closed' });
  expect(state.http.mock.calls.at(-1)?.[0]).toBe(route.server + '/api/agent-net/sharing/shared-tasks/late-created/close');
  expect(state.card.mock.calls.at(-1)?.[1]).toMatchObject({ token: 'unit-outgoing-access',
    baseUrl: 'https://auth.example.test', skipAutoRefresh: true, skipSessionInvalidation: true });
  expect(state.writes.every(file => file.startsWith('/unit-only-vault/owner-a/'))).toBe(true);
});

it('backs off 404s on delegations/check exponentially without permanently blacklisting self-healing shares', async () => {
  vi.useFakeTimers();
  try {
    const input = { shareId: 'legacy-v1-share', memberId: 'member-1', guestDeviceId: 'guest-1', executorDeviceId: 'self-device' };
    let checkStatus = 404;
    const checkCalls = () => state.http.mock.calls.filter(([url]) => String(url).endsWith('/provider-shares/delegations/check')).length;
    state.http.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/provider-shares/delegations/check')) {
        if (checkStatus === 404) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
        return Response.json({ active: false });
      }
      return Response.json({ shares: [] });
    });

    await expect(checkAgentNetProviderExecutor(input)).resolves.toBeNull();
    expect(checkCalls()).toBe(1);
    vi.advanceTimersByTime(59_000);
    await expect(checkAgentNetProviderExecutor(input)).resolves.toBeNull();
    expect(checkCalls()).toBe(1);

    vi.advanceTimersByTime(1_000);
    await expect(checkAgentNetProviderExecutor(input)).resolves.toBeNull();
    expect(checkCalls()).toBe(2);
    vi.advanceTimersByTime(60_000);
    await expect(checkAgentNetProviderExecutor(input)).resolves.toBeNull();
    expect(checkCalls()).toBe(2);

    checkStatus = 200;
    vi.advanceTimersByTime(60_000);
    await expect(checkAgentNetProviderExecutor(input)).resolves.toBeNull();
    expect(checkCalls()).toBe(3);

    const route = selectedAgentNetSharingRoute('provider-share')!;
    rememberAgentNetSharingHost('provider-share', 'pinned-v2-share', route);
    const pinnedInput = { ...input, shareId: 'pinned-v2-share' };
    checkStatus = 404;
    const before = Date.now();
    await expect(checkAgentNetProviderExecutor(pinnedInput)).rejects.toMatchObject({ status: 404, retryAt: before + 60_000 });
    expect(checkCalls()).toBe(4);
    rememberAgentNetSharingHost('provider-share', 'pinned-v2-share', route);
    vi.advanceTimersByTime(10_000);
    await expect(checkAgentNetProviderExecutor(pinnedInput)).rejects.toMatchObject({ status: 404, retryAt: before + 60_000 });
    expect(checkCalls()).toBe(4);
    checkStatus = 200;
    wakeAgentNetSharing();
    await expect(checkAgentNetProviderExecutor(pinnedInput)).resolves.toEqual({ active: false });
    expect(checkCalls()).toBe(5);
  } finally {
    vi.useRealTimers();
  }
});

it('bounds transient renewal backoff by remaining lease lifetime so recovery before expiry still renews in time', async () => {
  const h = await runningSharedTaskGuest();
  try {
    const baseImpl = state.http.getMockImplementation()!;
    let failUntil = 0;
    state.http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/sharing/transport') && Date.now() < failUntil) {
        return Response.json({ error: { code: 'TEMPORARY_UNAVAILABLE' } }, { status: 503 });
      }
      return baseImpl(url, init);
    });

    const expiresAt = h.grants[0].expiresAt;
    const renewAt = expiresAt - 60_000;
    failUntil = renewAt + 46_000;
    await vi.advanceTimersByTimeAsync(renewAt - Date.now());
    await vi.advanceTimersByTimeAsync(59_000);
    expect(h.socket.replaceClient).toHaveBeenCalledTimes(1);
    expect(Date.now()).toBeLessThan(expiresAt);
  } finally {
    h.connection.stop();
    h.stop();
  }
});

it('does not flag or back up a decryptable sharing vault when runtime route validation fails', () => {
  stopAgentNetSharing();
  const v3Path = '/unit-only-vault/owner-a/sharing-v3.enc';
  const decryptableInvalidRoutePayload = Buffer.from('unit-vault:' + JSON.stringify({
    version: 3,
    seed: randomBytes(32).toString('base64url'),
    routes: [{
      role: 'host',
      category: 'provider-share',
      resourceId: 'lan-host-share',
      server: 'http://192.0.2.10:47820',
      networkId: 'private:lan-net',
      rootPublicKey: 'root-key',
      hostDeviceId: 'self-device',
      slot: 'inactive-host-slot',
      updatedAt: Date.now(),
    }],
  })).toString('base64');
  state.files.set(v3Path, decryptableInvalidRoutePayload);

  expect(() => agentNetSharingRoute('provider-share', 'lan-host-share')).toThrow('AGENT_NET_SHARING_VAULT_UNREADABLE');
  expect(agentNetSharingVaultUnreadable()).toBe(false);
  expect(backupUnreadableAgentNetSharingVaults()).toBe(0);
  expect(state.files.get(v3Path)).toBe(decryptableInvalidRoutePayload);
});

it('roots no-owner temp fallback vault reads under os.tmpdir() instead of getUserDataDir()', () => {
  stopAgentNetSharing();
  const tmpRoot = path.resolve(os.tmpdir());
  state.relayBase = path.join(tmpRoot, 'olume-no-session', String(process.pid), 'self-hosted-relay');
  const readSpy = vi.spyOn(sharingVaultFiles, 'read');
  readSpy.mockClear();

  expect(agentNetSharingRoute('provider-share', 'missing-share')).toBeNull();
  expect(readSpy).toHaveBeenCalledWith(tmpRoot, path.join(state.relayBase, 'agent-net', 'sharing-v2.enc'));
  expect(readSpy).toHaveBeenCalledWith(tmpRoot, path.join(state.relayBase, 'agent-net', 'sharing-v3.enc'));
});
