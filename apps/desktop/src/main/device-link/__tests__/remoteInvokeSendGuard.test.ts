import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { DeviceLinkError, FILE_PEER_CHANNEL, type DeviceLinkClient } from '@cindy/device-link';
import { routeSessionPeers, type AgentNetSessionLinks } from '@cindy/agent-net';
import { ensureInvokeLinkReady, invokeWithClosedLinkRecovery } from '../linkRecovery';
import {
  expireProviderMetadataFreshness, invalidateProviderMetadataContinuity, invokeProviderMetadataContinuity,
} from '../providerMetadataContinuity';

const account = vi.hoisted(() => ({ owner: 'owner-a' }));
vi.mock('../../appSessionState.js', () => ({ activeOwnerScopeKey: () => account.owner, isAppSessionBoundaryPending: () => false }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: () => 'https://example.invalid' }));

// Run the production adapter with only its host dependencies injected, without
// importing Electron startup. The shared-client tests cover actual queue admission.
const source = ts.createSourceFile('index.ts', readFileSync(new URL('../index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const declarations = source.statements.filter((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && ['remoteInvoke', 'remoteInvokeLive', 'getRemoteLinkCloseEpoch'].includes(node.name?.text ?? ''));
const compiled = ts.transpileModule(declarations.map(node => node.getText(source).replace(/^export /, '')).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

type PeerInvoke = (peer: string, channel: string, args: unknown[]) => Promise<unknown>;

function loadRemoteInvoke(overrides: Record<string, unknown>) {
  const dependencies = {
    DeviceLinkError, FILE_PEER_CHANNEL, ensureInvokeLinkReady, invokeWithClosedLinkRecovery,
    invokeProviderMetadataContinuity, revokedByRemote: new Set<string>(),
    assertNotStandby: () => {},
    assertRemoteControlTargetEnabled: () => {},
    openLinkCloseEpochs: new Map<string, number>(),
    ensureOnlineForRequest: async () => {},
    isScopedPeer: () => false,
    tryPeerInvoke: async () => null,
    resolveRemoteInvokeTimeoutMs: () => undefined,
    openRemoteLink: vi.fn(),
    closeRemoteLink: vi.fn(),
    responsivenessTracker: null,
    ...overrides,
    client: { invoke: vi.fn(), needsLinkRecovery: () => false, ...(overrides.client as object) },
  };
  return new Function(...Object.keys(dependencies), compiled + '; return remoteInvoke;')(...Object.values(dependencies));
}

function loadBackgroundInvoke(overrides: Record<string, unknown>) {
  const declarations = source.statements.filter((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && ['remoteBackgroundInvoke', 'backgroundInvokeDevice'].includes(node.name?.text ?? ''));
  const backgroundCode = ts.transpileModule(declarations.map((node) => node.getText(source).replace(/^export /, '')).join(' '), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const dependencies = {
    resolveRemoteAgentTargetWhenReady: async (id: string) => id,
    parseProviderSharePeer: () => null,
    client: { isLinkReady: () => true },
    canUpgradeLinkedShareBackgroundLink: () => false,
    remoteInvoke: loadRemoteInvoke({}),
    openRemoteLink: vi.fn(),
    assertBackgroundLinkAccepted: () => {},
    snapshotSubscriptions: () => [],
    closeRemoteLink: vi.fn(),
    ...overrides,
  };
  return new Function(...Object.keys(dependencies), backgroundCode + '; return remoteBackgroundInvoke;')(...Object.values(dependencies));
}

it.each([false, true])('only reopens a ready background link after an eligible session upgrade (%s)', async (eligible) => {
  const openRemoteLink = vi.fn();
  const remoteInvoke = vi.fn(async () => ({ ok: true, result: null }));
  const send = loadBackgroundInvoke({
    parseProviderSharePeer: () => ({ role: 'host' }),
    isCrossRegionProviderShareTarget: () => false,
    canUpgradeLinkedShareBackgroundLink: (peer: string) => eligible && peer === 'host',
    openRemoteLink,
    remoteInvoke,
  });
  await send('host', 'provider-group:remote', []);
  expect(openRemoteLink).toHaveBeenCalledTimes(eligible ? 1 : 0);
  expect(remoteInvoke).toHaveBeenCalledTimes(1);
  if (eligible) expect(openRemoteLink).toHaveBeenCalledBefore(remoteInvoke);
});

it.each(['target resolution', 'link opening', 'online wait', 'reliable link recovery'])(
  'does not send an old account’s background request after account changes during %s', async (stage) => {
    let current = true;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const reached = vi.fn();
    const pause = async () => { reached(); await waiting; };
    const invoke = vi.fn<DeviceLinkClient['invoke']>(async (_peer, _payload, _timeout, options) => {
      options?.preSend?.();
      return { ok: true, result: null };
    });
    const remoteInvoke = loadRemoteInvoke({
      client: { invoke, needsLinkRecovery: () => stage === 'reliable link recovery' },
      openRemoteLink: pause,
      ensureOnlineForRequest: stage === 'online wait' ? pause : async () => {},
    });
    const remoteBackgroundInvoke = loadBackgroundInvoke({
      remoteInvoke,
      client: { isLinkReady: () => stage !== 'link opening' },
      openRemoteLink: pause,
      resolveRemoteAgentTargetWhenReady: async (id: string) => {
        if (stage === 'target resolution') await pause();
        return id;
      },
    });
    const changed = new Error('account changed');
    const pending = remoteBackgroundInvoke('host', 'provider-group:remote', [{ action: 'usage-part' }], {
      preSend: () => { if (!current) throw changed; },
    }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(reached).toHaveBeenCalledTimes(1));
    current = false;
    release();
    expect(await pending).toBe(changed);
    expect(invoke).not.toHaveBeenCalled();
  },
);

it.each(['caller cancelled', 'target disabled', 'link closed', 'still valid'])(
  'revalidates %s after the client queue and never reopens an explicitly closed link', async (change) => {
    let enabled = true;
    let current = true;
    const epochs = new Map<string, number>();
    const send = vi.fn();
    const reopen = vi.fn();
    let dispatch!: () => void;
    const invoke = vi.fn<DeviceLinkClient['invoke']>((_peer, _payload, _timeout, options) => new Promise((resolve, reject) => {
      dispatch = () => {
        try { options?.preSend?.(); send(); resolve({ ok: true, result: null }); }
        catch (error) { reject(error); }
      };
    }));
    const remoteInvoke = loadRemoteInvoke({
      assertRemoteControlTargetEnabled: () => { if (!enabled) throw new DeviceLinkError('REMOTE_DISABLED', 'disabled'); },
      openLinkCloseEpochs: epochs,
      client: { invoke },
      openRemoteLink: reopen,
    });
    const cancelled = new Error('caller cancelled');
    const pending = remoteInvoke('host', 'maker:send', [], {
      preSend: () => { if (!current) throw cancelled; },
    }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    if (change === 'caller cancelled') current = false;
    if (change === 'target disabled') enabled = false;
    if (change === 'link closed') epochs.set('host', 1);
    dispatch();
    const result = await pending;
    if (change === 'caller cancelled') expect(result).toBe(cancelled);
    if (change === 'target disabled') expect(result).toMatchObject({ code: 'REMOTE_DISABLED' });
    if (change === 'link closed') expect(result).toMatchObject({ code: 'LINK_NOT_OPEN' });
    if (change === 'still valid') expect(result).toEqual({ ok: true, result: null });
    expect(send).toHaveBeenCalledTimes(change === 'still valid' ? 1 : 0);
    expect(reopen).not.toHaveBeenCalled();
  },
);

it.each([false, true])('never reopens a link for late file cleanup (ready=%s)', async (ready) => {
  const online = vi.fn();
  const reopen = vi.fn();
  const invoke = vi.fn().mockRejectedValue(new DeviceLinkError('LINK_NOT_OPEN', 'closed'));
  const remoteInvoke = loadRemoteInvoke({
    ensureOnlineForRequest: online,
    client: { isLinkReady: () => ready, invoke },
    openRemoteLink: reopen,
  });
  await expect(remoteInvoke('host', FILE_PEER_CHANNEL, [{ action: 'close', connection: 'old' }]))
    .rejects.toMatchObject({ code: 'LINK_NOT_OPEN' });
  expect(invoke).toHaveBeenCalledTimes(ready ? 1 : 0);
  expect(online).not.toHaveBeenCalled();
  expect(reopen).not.toHaveBeenCalled();
});

// The direct connection keeps this invoke and calls it later from timers (idle close),
// where `void invoke(...).catch(() => {})` only absorbs rejections. A synchronous throw
// there escaped as an uncaughtException and shut the app down.
it('rejects instead of throwing when a stored direct-connection invoke outlives its caller', async () => {
  let current = true;
  let stored!: PeerInvoke;
  const remoteInvoke = loadRemoteInvoke({
    client: {
      invoke: vi.fn<DeviceLinkClient['invoke']>(async (_peer, _payload, _timeout, options) => {
        options?.preSend?.();
        return { ok: true, result: null };
      }),
    },
    tryPeerInvoke: async (_device: string, _channel: string, _args: unknown[], invoke: PeerInvoke) => {
      stored = invoke;
      return null;
    },
  });
  const stopped = new Error('DESKTOP_STOPPED');
  await remoteInvoke('host', 'remote-desktop', [], {
    preSend: () => { if (!current) throw stopped; },
  });
  current = false;
  let closing: Promise<unknown> | undefined;
  expect(() => { closing = stored('host', 'file-peer', [{ action: 'close' }]); }).not.toThrow();
  await expect(closing).rejects.toBe(stopped);
});

const withOpenLinkDecls = source.statements.filter((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && [
    'openRemoteLink', 'remoteInvoke', 'remoteInvokeLive', 'remoteBackgroundInvoke',
    'backgroundInvokeDevice', 'closeRemoteLink',
    'getRemoteLinkCloseEpoch', 'captureRemoteControlTargetAccess', 'ensureRemoteInboxLink',
  ].includes(node.name?.text ?? ''));
const withOpenLinkCode = ts.transpileModule(
  withOpenLinkDecls.map(node => node.getText(source).replace(/^export /, '')).join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

function loadOpenLinkAdapters(overrides: Record<string, unknown>) {
  const dependencies = {
    DeviceLinkError, FILE_PEER_CHANNEL, ensureInvokeLinkReady, invokeWithClosedLinkRecovery,
    invokeProviderMetadataContinuity, invalidateProviderMetadataContinuity,
    parseProviderSharePeer: () => null,
    activeOwnerScopeKey: () => 'owner', isAppSessionBoundaryPending: () => false,
    resolveRemoteAgentTargetWhenReady: async (id: string) => id,
    assertBackgroundLinkAccepted: () => {}, snapshotSubscriptions: () => [],
    assertNotStandby: () => {}, assertRemoteControlTargetEnabled: () => {},
    openLinkCloseEpochs: new Map<string, number>(),
    openLinkInFlight: new Map(), revokedByRemote: new Set<string>(),
    stopFilePeers: () => {}, invalidatePluginOauth: () => {},
    linkedShareUpgrade: null, transportTimeoutReopen: { cancel() {} }, cancelSubscriptionReplay: () => {},
    ensureOnlineForRequest: async () => {},
    isScopedPeer: () => false,
    tryPeerInvoke: async () => null,
    resolveRemoteInvokeTimeoutMs: () => undefined,
    canUpgradeLinkedShareBackgroundLink: () => false,
    linkOpenCapabilities: () => [],
    deviceName: () => 'test',
    app: { getVersion: () => '1.0.0' },
    CONTROLLER_CAPABILITIES: [],
    OPEN_LINK_OBSERVATION_CHANNEL: 'open-link',
    responsivenessTracker: null,
    ...overrides,
  };
  return new Function(
    ...Object.keys(dependencies),
    withOpenLinkCode + '; return { remoteBackgroundInvoke, closeRemoteLink, captureRemoteControlTargetAccess, ensureRemoteInboxLink };',
  )(...Object.values(dependencies)) as {
    captureRemoteControlTargetAccess: (id: string) => () => void;
    ensureRemoteInboxLink: (id: string, guard: () => void) => Promise<void>;
    remoteBackgroundInvoke: (
      deviceId: string,
      channel: string,
      args: unknown[],
      options?: { preSend?: () => void },
    ) => Promise<unknown>;
    closeRemoteLink: (deviceId: string) => void;
  };
}

it.each(['revoked', 'closed', 'account changed', 'valid'] as const)(
  'enforces preSend and closeEpoch across real routeSessionPeers sessionWait (%s)',
  async (outcome) => {
    const enteredSessionWait = Promise.withResolvers<void>();
    const releaseSessionWait = Promise.withResolvers<void>();
    let linkReady = false;
    const targetOpenLink = vi.fn(async (_dst: string, _payload: unknown, _timeout?: number, opts?: { preSend?: () => void }) => {
      opts?.preSend?.();
      linkReady = true;
      return { appVersion: '1', allowlistHash: 'h' };
    });
    const targetInvoke = vi.fn(async (_dst: string, _payload: unknown, _timeout?: number, opts?: { preSend?: () => void }) => {
      opts?.preSend?.();
      return { ok: true as const, result: { providers: [] } };
    });
    const sessionOpenLink = vi.fn(async (_dst: string, _payload: unknown, _timeout?: number, opts?: { preSend?: () => void }) => {
      opts?.preSend?.();
      linkReady = true;
      return { appVersion: '1', allowlistHash: 'h' };
    });

    const fakeTarget = {
      openLink: targetOpenLink,
      closeLink: vi.fn(),
      invoke: targetInvoke,
      isLinkReady: () => linkReady,
      needsLinkRecovery: () => false,
      hasPendingRequestsTo: () => false,
      isOutboundExplicitlyClosed: () => false,
      getPeerLinkGeneration: () => 1,
      getReliableSendQueueDepth: () => 0,
      hasReliableSendProgress: () => true,
      canSendPush: () => false,
      sendLinkAccept: vi.fn(),
      sendInvokeResult: vi.fn(),
      sendPush: vi.fn(),
      onFrame: () => () => {},
      onPeerRouteStateChanged: () => () => {},
      onPeerStreamAccepted: () => () => {},
      onInboundPeerReleased: () => () => {},
      onPeerSendProgress: () => () => {},
      onPresenceChanged: () => () => {},
      noteRemoteControlDisabled: vi.fn(),
      noteRemoteControlEnabled: vi.fn(),
      getPeerLinkSnapshots: () => [],
      start: vi.fn(),
      stop: vi.fn(),
      connectionFor: () => fakeTarget,
      crossAccountConnection: () => fakeTarget,
    } as unknown as DeviceLinkClient;

    const fakeLinks = {
      ownsOutbound: () => false,
      ownsInbound: () => false,
      knowsOutbound: () => false,
      ownsGeneration: () => false,
      ownsLinkOpen: () => false,
      ownsRequest: () => false,
      available: () => false,
      involves: () => true,
      sessionStreamId: () => undefined,
      sessionWait: () => {
        enteredSessionWait.resolve();
        return releaseSessionWait.promise;
      },
      openLink: sessionOpenLink,
      closeLink: vi.fn(),
      invoke: vi.fn(),
      isLinkReady: () => false,
      needsLinkRecovery: () => false,
      hasPendingRequestsTo: () => false,
      isOutboundExplicitlyClosed: () => false,
      getPeerLinkGeneration: () => 0,
      getReliableSendQueueDepth: () => 0,
      hasReliableSendProgress: () => true,
      canSendPush: () => false,
      sendLinkAccept: vi.fn(),
      sendInvokeResult: vi.fn(),
      sendPush: vi.fn(),
      noteDeviceLinkLink: vi.fn(),
      noteRemoteControlDisabled: vi.fn(),
      noteRemoteControlEnabled: vi.fn(),
      getPeerLinkSnapshots: () => [],
      onFrame: () => () => {},
      onPeerRouteStateChanged: () => () => {},
      onPeerStreamAccepted: () => () => {},
      onInboundPeerReleased: () => () => {},
      onPeerSendProgress: () => () => {},
      stop: vi.fn(),
    } as unknown as AgentNetSessionLinks;

    const routed = routeSessionPeers(fakeTarget, fakeLinks);
    let authorized = true;
    let owner = 'owner';
    const { remoteBackgroundInvoke, closeRemoteLink } = loadOpenLinkAdapters({
      client: routed,
      activeOwnerScopeKey: () => owner,
    });

    const pending = remoteBackgroundInvoke('peer-b', 'maker:provider:list', [], {
      preSend: () => { if (!authorized) throw new Error('PLUGIN_REVOKED'); },
    });

    await enteredSessionWait.promise;
    if (outcome === 'revoked') authorized = false;
    if (outcome === 'closed') closeRemoteLink('peer-b');
    if (outcome === 'account changed') owner = 'another';
    releaseSessionWait.resolve();

    if (outcome === 'valid') {
      await expect(pending).resolves.toEqual({ ok: true, result: { providers: [] } });
      expect(targetOpenLink).toHaveBeenCalledTimes(1);
      expect(targetInvoke).toHaveBeenCalledTimes(1);
    } else {
      const failure = { revoked: 'PLUGIN_REVOKED', closed: 'link closed', 'account changed': 'remote link target changed' };
      await expect(pending).rejects.toThrow(failure[outcome]);
      expect(sessionOpenLink).not.toHaveBeenCalled();
      expect(targetOpenLink).not.toHaveBeenCalled();
      expect(targetInvoke).not.toHaveBeenCalled();
    }
  },
);

it.each(['both-valid', 'first-revoked', 'both-revoked'] as const)(
  'shares one in-flight handshake across parallel cold-link directory reads (%s)',
  async (scenario) => {
    const enteredOnlineWait = Promise.withResolvers<void>();
    const releaseOnlineWait = Promise.withResolvers<void>();
    let linkReady = false;
    const openLink = vi.fn(async (_dst: string, _payload: unknown, _timeout?: number, opts?: { preSend?: () => void }) => {
      opts?.preSend?.();
      linkReady = true;
      return { appVersion: '1', allowlistHash: 'h' };
    });
    const invokedChannels: string[] = [];
    const invoke = vi.fn(async (_dst: string, payload: { channel: string }, _timeout?: number, opts?: { preSend?: () => void }) => {
      opts?.preSend?.();
      invokedChannels.push(payload.channel);
      return { ok: true as const, result: { channel: payload.channel } };
    });

    let waitCalls = 0;
    const { remoteBackgroundInvoke } = loadOpenLinkAdapters({
      ensureOnlineForRequest: async () => {
        waitCalls += 1;
        if (waitCalls === 1) {
          enteredOnlineWait.resolve();
          await releaseOnlineWait.promise;
        }
      },
      client: {
        openLink,
        invoke,
        closeLink: vi.fn(),
        isLinkReady: () => linkReady,
        needsLinkRecovery: () => false,
      },
    });

    let auth1 = true;
    let auth2 = true;
    const call1 = remoteBackgroundInvoke('peer-b', 'maker:provider:list', [], {
      preSend: () => { if (!auth1) throw new Error('CALLER_1_REVOKED'); },
    });
    const call2 = remoteBackgroundInvoke('peer-b', 'maker:plugin-engines:list', [], {
      preSend: () => { if (!auth2) throw new Error('CALLER_2_REVOKED'); },
    });

    await enteredOnlineWait.promise;
    if (scenario === 'first-revoked') auth1 = false;
    if (scenario === 'both-revoked') {
      auth1 = false;
      auth2 = false;
    }
    releaseOnlineWait.resolve();

    if (scenario === 'both-valid') {
      await expect(Promise.all([call1, call2])).resolves.toEqual([
        { ok: true, result: { channel: 'maker:provider:list' } },
        { ok: true, result: { channel: 'maker:plugin-engines:list' } },
      ]);
      expect(openLink).toHaveBeenCalledTimes(1);
      expect(invokedChannels.sort()).toEqual(['maker:plugin-engines:list', 'maker:provider:list']);
    } else if (scenario === 'first-revoked') {
      const [res1, res2] = await Promise.allSettled([call1, call2]);
      expect(res1.status).toBe('rejected');
      expect((res1 as PromiseRejectedResult).reason).toMatchObject({ message: 'CALLER_1_REVOKED' });
      expect(res2).toEqual({ status: 'fulfilled', value: { ok: true, result: { channel: 'maker:plugin-engines:list' } } });
      expect(openLink).toHaveBeenCalledTimes(1);
      expect(invokedChannels).toEqual(['maker:plugin-engines:list']);
    } else {
      const [res1, res2] = await Promise.allSettled([call1, call2]);
      expect(res1.status).toBe('rejected');
      expect(res2.status).toBe('rejected');
      expect(openLink).not.toHaveBeenCalled();
      expect(invokedChannels).toEqual([]);
    }
  },
);

it.each(['禁用', '撤权', '关闭', '重连', '离线', '链接换代', '等待恢复'] as const)(
  '收件箱首次发起时先建链，%s后旧请求和回执失效',
  async reason => {
    let epoch = 1;
    let generation = 0;
    let online = true;
    let enabled = true;
    let recovery = false;
    const revokedByRemote = new Set<string>();
    const openLinkCloseEpochs = new Map<string, number>();
    const connection = { getConnectionEpoch: () => epoch, getStatus: () => online ? 'online' : 'offline' };
    const client = {
      connectionFor: () => connection, isLinkReady: () => generation > 0,
      needsLinkRecovery: () => recovery, getPeerLinkGeneration: () => generation,
      hasActiveOutboundLink: () => generation > 0,
      openLink: vi.fn(async () => { generation++; return {}; }),
    };
    const { captureRemoteControlTargetAccess, ensureRemoteInboxLink } = loadOpenLinkAdapters({
      client, revokedByRemote, openLinkCloseEpochs,
      assertRemoteControlTargetEnabled: () => { if (!enabled) throw new Error('disabled'); },
    });
    const check = captureRemoteControlTargetAccess('mac');
    await ensureRemoteInboxLink('mac', check);
    await ensureRemoteInboxLink('mac', check);
    expect(client.openLink).toHaveBeenCalledOnce();
    if (reason === '禁用') enabled = false;
    if (reason === '撤权') revokedByRemote.add('mac');
    if (reason === '关闭') openLinkCloseEpochs.set('mac', 1);
    if (reason === '重连') epoch++;
    if (reason === '离线') online = false;
    if (reason === '链接换代') generation++;
    if (reason === '等待恢复') recovery = true;
    expect(check).toThrow();
    await expect(ensureRemoteInboxLink('mac', check)).rejects.toThrow();
    expect(client.openLink).toHaveBeenCalledOnce();
  },
);

it('refreshes a reconnecting catalog through live adapters and keeps a connected sibling untouched', async () => {
  invalidateProviderMetadataContinuity();
  const catalogs = new Map([['desk', 'old'], ['laptop', 'steady']]);
  const invoke = vi.fn(async (peer: string) => ({ ok: true, result: {
    providers: [{ id: catalogs.get(peer) }], providerContinuity: { stale: false, remainingMs: 30 * 60_000 },
  } }));
  const remoteInvoke = loadRemoteInvoke({ client: { invoke } });
  const background = loadBackgroundInvoke({ remoteInvoke, client: { isLinkReady: () => true } });
  const read = async (peer: string) => (await background(peer, 'maker:provider:list', [])).result.providers[0].id;
  expect(await read('desk')).toBe('old');
  expect(await read('laptop')).toBe('steady');
  catalogs.set('desk', 'new');
  expect(await read('desk')).toBe('old');
  expireProviderMetadataFreshness(undefined, ['laptop']);
  expect(await Promise.all([read('desk'), read('desk'), read('laptop')])).toEqual(['new', 'new', 'steady']);
  expect(invoke.mock.calls.map(([peer]) => peer)).toEqual(['desk', 'laptop', 'desk']);
});

it('does not cache a legacy response or serve a scoped peer from the ordinary catalog', async () => {
  invalidateProviderMetadataContinuity();
  let supportsContinuity = false;
  const invoke = vi.fn(async () => ({ ok: true, result: {
    providers: [{ id: 'test' }],
    ...(supportsContinuity ? { providerContinuity: { stale: false, remainingMs: 30 * 60_000 } } : {}),
  } }));
  const read = loadRemoteInvoke({ client: { invoke }, isScopedPeer: (id: string) => id === 'shared' });
  await read('desk', 'maker:provider:list', []);
  await read('desk', 'maker:provider:list', []);
  supportsContinuity = true;
  await read('shared', 'maker:provider:list', []);
  await read('shared', 'maker:provider:list', []);
  expect(invoke).toHaveBeenCalledTimes(4);
});

it.each(['revoked', 'disabled', 'standby', 'caller', 'account'] as const)(
  'does not return a remembered catalog or a delayed refresh after %s', async change => {
    invalidateProviderMetadataContinuity();
    const revokedByRemote = new Set<string>();
    let changed = false;
    const check = (kind: string) => { if (changed && kind === change) throw new Error('stopped'); };
    const catalog = { ok: true, result: {
      providers: [{ id: 'old' }], providerContinuity: { stale: false, remainingMs: 30 * 60_000 },
    } };
    let complete!: () => void;
    const invoke = vi.fn(async () => catalog).mockImplementationOnce(async () => catalog)
      .mockImplementationOnce(() => new Promise<typeof catalog>(resolve => { complete = () => resolve(catalog); }));
    const send = loadRemoteInvoke({ client: { invoke }, revokedByRemote,
      assertNotStandby: () => check('standby'), assertRemoteControlTargetEnabled: () => check('disabled') });
    const read = () => send('desk', 'maker:provider:list', [], { preSend: () => check('caller') });
    try {
      await read();
      expect((await read()).ok).toBe(true);
      expect(invoke).toHaveBeenCalledTimes(1);
      expireProviderMetadataFreshness('desk');
      const pending = read();
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
      changed = true;
      if (change === 'revoked') revokedByRemote.add('desk');
      if (change === 'account') account.owner = 'owner-b';
      complete();
      await expect(pending).rejects.toThrow();
      if (change === 'account') {
        await read();
        expect(invoke).toHaveBeenCalledTimes(3);
      } else {
        await expect(read()).rejects.toThrow();
        expect(invoke).toHaveBeenCalledTimes(2);
      }
    } finally { account.owner = 'owner-a'; invalidateProviderMetadataContinuity(); }
  },
);

it('discards a closed peer’s snapshot before re-opening and does not reuse it after a refusal', async () => {
  invalidateProviderMetadataContinuity();
  const snapshot = { ok: true, result: {
    providers: [{ id: 'old' }], providerContinuity: { stale: false, remainingMs: 30 * 60_000 },
  } };
  const denial = { ok: false, error: { code: 'PERMISSION_DENIED', message: 'Access revoked' } };
  const invoke = vi.fn().mockResolvedValueOnce(snapshot).mockResolvedValueOnce(denial)
    .mockRejectedValueOnce(new DeviceLinkError('NOT_CONNECTED', 'offline'));
  const closeLink = vi.fn();
  const { remoteBackgroundInvoke, closeRemoteLink } = loadOpenLinkAdapters({
    client: { invoke, closeLink, isLinkReady: () => true, needsLinkRecovery: () => false },
  });
  const read = () => remoteBackgroundInvoke('desk', 'maker:provider:list', []);
  await expect(read()).resolves.toMatchObject({ ok: true, result: { providers: [{ id: 'old' }] } });
  closeRemoteLink('desk');
  expect(closeLink).toHaveBeenCalledWith('desk', 'user');
  await expect(read()).resolves.toEqual(denial);
  await expect(read()).rejects.toThrow('offline');
  expect(invoke).toHaveBeenCalledTimes(3);
});
