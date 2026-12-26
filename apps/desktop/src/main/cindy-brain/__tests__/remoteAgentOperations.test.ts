import { DeviceLinkError, parseRemoteActionInvokeRequest } from '@cindy/device-link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemotePluginManagement, type RemotePluginManagementDeps } from '../remotePluginManagement';
import { GHOST_PIPE_CALL_MAX_TOTAL_MS, ghostInstallApprovalToken, type GhostPipeToolCall, type InstalledGhost } from '../../../shared/ghost';
import { installedGhostStoragePart } from '../../../shared/pluginIdentity';
import type { PluginManagementReceipt } from '../../../shared/pluginManagement';
import { createRemotePluginAgent } from '../../mcp-integrations/remotePluginAgent';
import { executePluginSettings } from '../agentPluginManagement';
import { bindAgentPluginUninstall, createAgentPluginUninstallPreparer } from '../agentPluginUninstall';
import { GhostPipeDispatcher } from '../pipeDispatcher';

vi.mock('node:timers/promises', async (load) => ({
  ...await load<typeof import('node:timers/promises')>(),
  setTimeout: async () => undefined,
}));

function operationIdFrom(result: Record<string, unknown>): string {
  if (typeof result.operation_id !== 'string') throw new Error('Expected a remote operation ID');
  return result.operation_id;
}

function fixture() {
  let owner = 'owner-a',
    epoch = 0;
  const revoked = new Set<string>();
  const ghosts: InstalledGhost[] = [null, 'org-acme'].map((namespace) => ({
    manifest: {
      schemaVersion: 3,
      minCindyVersion: '0.1.61',
      id: 'weather',
      name: 'Weather',
      version: '1.0.0',
      kind: 'chip',
      entry: 'main.js',
    },
    dir: namespace ? '/test/_ns/org-acme/weather' : '/test/weather',
    namespace,
    namespaceState: 'confirmed',
    enabled: true,
    approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
  }));
  const deps: RemotePluginManagementDeps & {
    market: NonNullable<RemotePluginManagementDeps['market']>;
  } = {
    list: () => ghosts,
    capture: (peer) => {
      const start = owner,
        generation = epoch;
      return () => owner === start && generation === epoch && !revoked.has(peer);
    },
    captureReceipt: (peer) => {
      const start = owner;
      return () => owner === start && !revoked.has(peer);
    },
    market: {
      snapshot: vi.fn(async () => ({
        items: [],
        unavailableReason: null,
        customSourceNames: [],
        unavailableCustomSourceNames: [],
      })),
      detail: vi.fn(async () => ({}) as never),
      install: vi.fn(async () => ({ ghost: ghosts[0] })),
    },
    setEnabled: vi.fn(async (id, enabled, _approval, current) => {
      current();
      ghosts.find((g) => installedGhostStoragePart(g) === id)!.enabled = enabled;
    }),
    uninstall: vi.fn(async (id, _approval, current) => {
      current();
      ghosts.splice(
        ghosts.findIndex((g) => installedGhostStoragePart(g) === id),
        1,
      );
    }),
  };
  const service = new RemotePluginManagement(deps);
  const invoke = async (
    action: string,
    input: Record<string, unknown>,
    peer = 'desktop-a',
    target?: string,
  ) =>
    (
      await service.invoke(peer, {
        collectionId: 'plugins',
        actionId: `management:${action}`,
        input,
        client: { protocolVersion: 1, primitives: ['action'] },
        ...(target ? { resourceRef: { collectionId: 'plugins', kind: 'plugin', id: target } } : {}),
      })
    ).result as PluginManagementReceipt;
  const begin = (kind: string, id: string, index = 0, peer?: string) =>
    invoke(
      'begin',
      {
        operationId: id,
        kind,
        expectedInstalledApproval: ghostInstallApprovalToken(ghosts[index].approval),
      },
      peer,
      installedGhostStoragePart(ghosts[index]),
    );
  return {
    deps,
    service,
    ghosts,
    invoke,
    begin,
    revoke: (peer: string) => revoked.add(peer),
    disconnect: () => epoch++,
    switchOwner: () => {
      owner = 'owner-b';
    },
  };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('remote Agent uninstall', () => {
  function uninstallFixture() {
    const f = fixture();
    f.deps.prepareAgentPluginUninstall = createAgentPluginUninstallPreparer(
      f.deps.list,
      ghost => bindAgentPluginUninstall(ghost, id => f.ghosts.find(item => installedGhostStoragePart(item) === id),
        f.deps.uninstall),
    );
    let loseAnswer = false;
    const transport = vi.fn<Parameters<typeof createRemotePluginAgent>[0]['invoke']>(async (device, _channel, args, guards) => {
      expect(device).toBe('desktop-b');
      const request = parseRemoteActionInvokeRequest(args[0]);
      if (!request) throw new Error('Invalid device request');
      guards.preSend();
      guards.beforeDispatch?.();
      const result = await f.service.invoke('desktop-a', request);
      if (loseAnswer && request.actionId === 'management:answer') {
        const error = new DeviceLinkError('INVOKE_TIMEOUT', 'response lost');
        error.inFlight = true;
        throw error;
      }
      return { ok: true, result: structuredClone(result) };
    });
    const remote = createRemotePluginAgent({ device: 'desktop-b', assertCurrent: () => {}, invoke: transport });
    return { ...f, remote, transport, loseAnswer: () => { loseAnswer = true; } };
  }

  it('returns exact candidates and refuses a protected or absent installation before asking', async () => {
    const f = uninstallFixture();
    f.ghosts[0].builtin = true;
    const confirm = vi.fn(async () => true);
    await expect(f.remote.uninstall({ ghostId: 'weather' }, confirm)).resolves.toMatchObject({
      ok: false, errorCode: 'GHOST_AMBIGUOUS',
      candidates: [{ namespace: null, instance_id: 'weather' }, { namespace: 'org-acme', instance_id: '_ns__org-acme__weather' }],
    });
    await expect(f.remote.uninstall({ ghostId: 'weather', namespace: null }, confirm))
      .resolves.toMatchObject({ ok: false, errorCode: 'GHOST_PROTECTED' });
    await expect(f.remote.uninstall({ ghostId: 'weather', namespace: 'other' }, confirm))
      .resolves.toMatchObject({ ok: false, errorCode: 'GHOST_NOT_FOUND' });
    expect(confirm).not.toHaveBeenCalled();
    expect(f.deps.uninstall).not.toHaveBeenCalled();
  });

  it('negotiates support before sending any uninstall request to older targets', async () => {
    const f = uninstallFixture();
    delete f.deps.prepareAgentPluginUninstall;
    const confirm = vi.fn(async () => true);
    await expect(f.remote.uninstall({ ghostId: 'weather' }, confirm))
      .resolves.toMatchObject({ ok: false, errorCode: 'REMOTE_UNSUPPORTED' });
    expect(f.transport).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    expect(f.deps.uninstall).not.toHaveBeenCalled();
  });

  it('waits for the bound confirmation and rejects a replacement at the same version', async () => {
    const f = uninstallFixture();
    const [root, org] = f.ghosts;
    org.enabled = false;
    const target = { ghostId: 'weather', instanceId: installedGhostStoragePart(org) };
    const declined = await f.remote.uninstall(target, async (_signal, confirmed) => {
      expect(confirmed).toMatchObject({ namespace: 'org-acme', installed_version: '1.0.0' });
      expect(f.deps.uninstall).not.toHaveBeenCalled();
      return false;
    });
    expect(declined).toMatchObject({ ok: false, errorCode: 'MUTATION_CANCELLED' });
    expect(f.ghosts).toEqual([root, org]);
    const stale = await f.remote.uninstall(target, async () => {
      org.approval = { state: 'approved', revision: '00000000-0000-4000-8000-000000000002' };
      return true;
    });
    expect(stale).toMatchObject({ ok: false, errorCode: 'PRECONDITION_FAILED' });
    expect(f.ghosts).toEqual([root, org]);
  });

  it('recovers a committed uninstall from its original receipt after losing the answer response', async () => {
    const f = uninstallFixture();
    const [root, org] = f.ghosts;
    const id = installedGhostStoragePart(org);
    f.loseAnswer();
    const reply = await f.remote.uninstall({ ghostId: 'weather', namespace: 'org-acme' }, async () => true);
    expect(reply).toMatchObject({ ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN' });
    const operationId = operationIdFrom(reply);
    await f.service.drain();
    expect(f.ghosts).toEqual([root]);
    expect(f.deps.uninstall).toHaveBeenCalledExactlyOnceWith(id, ghostInstallApprovalToken(org.approval), expect.any(Function));
    await expect(f.remote.inspectOperation(operationId)).resolves.toMatchObject({
      ok: true, phase: 'succeeded', status: 'uninstalled', namespace: 'org-acme', instance_id: id,
    });
    await expect(f.invoke('operation', { operationId }, 'desktop-c')).rejects.toThrow();
    expect(f.transport.mock.calls.flatMap(([, , args]) =>
      parseRemoteActionInvokeRequest(args[0])?.actionId ?? [])).not.toContain('management:cancel');
  });
});

it('routes a declared setting to the exact remote instance and reads back the applied value', async () => {
  const f = fixture();
  const [localCopy, orgCopy] = f.ghosts;
  orgCopy.manifest.agentSettings = [{ key: 'digest', scope: 'device', readTool: 'read_digest', updateTool: 'update_digest' }];
  orgCopy.manifest.tools = [
    { name: 'read_digest', description: 'Read digest' },
    { name: 'update_digest', description: 'Update digest' },
  ];
  let value = 'initial';
  let revision = 'r1';
  let competingWrite = false;
  const call = vi.fn(async (request: { tool: string; args: Record<string, unknown> }) => {
    if (request.tool === 'update_digest') {
      if (competingWrite) { revision = 'r3'; value = 'CHANGED_IN_SETTINGS'; }
      if (request.args.revision !== revision) return { ok: true as const, result: { ok: false, errorCode: 'SETTING_REVISION_CHANGED' } };
      value = String(request.args.value).toUpperCase();
      revision = 'r2';
      return { ok: true as const, result: { ok: true, value, revision } };
    }
    return { ok: true as const, result: { value, revision } };
  });
  const execute = vi.fn<NonNullable<RemotePluginManagementDeps['agentOperation']>>(async (ghost, request, current) => {
    expect(ghost).toBe(orgCopy);
    if (request.kind === 'inspect') return { ok: true };
    if (request.kind !== 'settings') throw new Error('Expected a settings operation');
    return executePluginSettings(ghost, request.operation, current, call);
  });
  f.deps.agentOperation = execute;
  let loseNextWriteReply = false;
  const transport = vi.fn<Parameters<typeof createRemotePluginAgent>[0]['invoke']>(async (device, _channel, args, options) => {
    expect(device).toBe('desktop-b');
    options.preSend();
    const request = args[0] as Parameters<typeof f.service.invoke>[1];
    const result = await f.service.invoke('desktop-a', request);
    if (loseNextWriteReply && request.actionId === 'management:begin') {
      loseNextWriteReply = false;
      const error = new DeviceLinkError('INVOKE_TIMEOUT', 'response lost');
      error.inFlight = true;
      throw error;
    }
    return { ok: true, result };
  });
  const device = createRemotePluginAgent({ device: 'desktop-b', assertCurrent: () => {}, invoke: transport });
  const target = { ghostId: 'weather', namespace: 'org-acme' };
  expect(await device.plugin(target, { kind: 'settings', operation: { action: 'list' } }))
    .toMatchObject({ ok: true, settings: [{ key: 'digest', writable: true }] });
  expect(call).not.toHaveBeenCalled();
  expect(await device.plugin(target, { kind: 'settings', operation: { action: 'update', key: 'undeclared', value: 'new', revision: 'r1' } }))
    .toMatchObject({ ok: false, errorCode: 'SETTING_NOT_DECLARED' });
  expect(call).not.toHaveBeenCalled();
  loseNextWriteReply = true;
  const unknown = await device.plugin(target, { kind: 'settings', operation: { action: 'update', key: 'digest', value: 'new', revision: 'r1' } });
  expect(unknown).toMatchObject({ ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN', reason: 'INVOKE_TIMEOUT' });
  await f.service.drain();
  const committed = await device.inspectOperation(operationIdFrom(unknown));
  expect(committed).toMatchObject({ ok: true, key: 'digest', scope: 'device', value: 'NEW', revision: 'r2' });
  expect(call.mock.calls.map(([request]) => request.args)).toEqual([{ key: 'digest' }, { key: 'digest', value: 'new', revision: 'r1' }]);
  expect(await device.plugin(target, { kind: 'settings', operation: { action: 'update', key: 'digest', value: 'stale', revision: 'r1' } }))
    .toMatchObject({ ok: false, errorCode: 'SETTING_REVISION_CHANGED' });
  competingWrite = true;
  expect(await device.plugin(target, { kind: 'settings', operation: { action: 'update', key: 'digest', value: 'would overwrite', revision: 'r2' } }))
    .toMatchObject({ ok: false, errorCode: 'SETTING_REVISION_CHANGED' });
  expect(value).toBe('CHANGED_IN_SETTINGS');
  expect(localCopy.manifest.agentSettings).toBeUndefined();
});

it.each([
  { mode: 'local', completion: 'commit' }, { mode: 'remote', completion: 'commit' },
  { mode: 'local', completion: 'timeout' }, { mode: 'remote', completion: 'timeout' },
  { mode: 'local', completion: 'held-commit' }, { mode: 'remote', completion: 'held-commit' },
])('tracks a slow $mode settings write until its normal $completion outcome', async ({ mode, completion }) => {
  const f = fixture();
  const ghost = f.ghosts[1];
  ghost.manifest.agentSettings = [{ key: 'digest', scope: 'device', readTool: 'read_digest', updateTool: 'update_digest' }];
  ghost.manifest.tools = [{ name: 'read_digest', description: 'Read' }, { name: 'update_digest', description: 'Update' }];
  const instance = installedGhostStoragePart(ghost);
  const pending: { write?: GhostPipeToolCall } = {};
  const dispatcher = new GhostPipeDispatcher({
    getGhost: id => id === instance ? ghost : null, runtimeStateOf: () => 'running',
    spawn: async () => ({ ok: true }),
    sendToGhost: (id, call) => {
      if (call.tool === 'read_digest') dispatcher.handleToolResult(id, {
        type: 'tool-result', callId: call.callId, ok: true, result: { value: 'before', revision: 'r1' },
      });
      else pending.write = call;
      return true;
    },
  });
  const call = dispatcher.callGhostTool.bind(dispatcher);
  const operation = { action: 'update', key: 'digest', value: 'saved', revision: 'r1' } as const;
  f.deps.agentOperation = async (target, request, current, canRetainCommit) => request.kind === 'settings'
    ? executePluginSettings(target, request.operation, current, call, canRetainCommit) : { ok: true };
  const local = mode === 'local' ? executePluginSettings(ghost, operation, () => true, call) : null;
  if (mode === 'remote') await f.invoke('begin', {
    operationId: 'slow-settings-write', kind: 'agent-write', expectedInstalledApproval: ghostInstallApprovalToken(ghost.approval),
    agentRequest: { kind: 'settings', operation },
  }, 'desktop-a', instance);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(pending.write).toBeDefined();
  expect(dispatcher.pendingCount()).toBe(1);
  if (mode === 'remote') {
    expect(await f.invoke('operation', { operationId: 'slow-settings-write' })).toMatchObject({ phase: 'running' });
    f.disconnect();
  }
  if (completion === 'held-commit') {
    dispatcher.holdCall(instance, pending.write!.callId, GHOST_PIPE_CALL_MAX_TOTAL_MS);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    if (mode === 'remote')
      expect(await f.invoke('operation', { operationId: 'slow-settings-write' })).toMatchObject({ phase: 'running' });
  }
  if (completion !== 'timeout') {
    expect(dispatcher.handleToolResult(instance, { type: 'tool-result', callId: pending.write!.callId,
      ok: true, result: { ok: true, value: 'saved', revision: 'r2' } })).toMatchObject({ accepted: true });
  } else await vi.advanceTimersByTimeAsync(330_000);
  const value = completion !== 'timeout' ? { ok: true, value: 'saved', revision: 'r2' } : { ok: false, errorCode: 'TIMEOUT' };
  if (local) expect(await local).toMatchObject(value);
  else {
    await f.service.drain();
    expect(await f.invoke('operation', { operationId: 'slow-settings-write' })).toMatchObject({
      phase: completion !== 'timeout' ? 'succeeded' : 'failed', value,
    });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await expect(f.invoke('operation', { operationId: 'slow-settings-write' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  expect(dispatcher.pendingCount()).toBe(0);
});

it.each([
  { loseReply: false, loaded: true },
  { loseReply: true, loaded: true },
  { loseReply: true, loaded: false },
  { loseReply: false, loaded: true, runningEngineTurnCount: 2, approved: true },
  { loseReply: false, loaded: true, runningEngineTurnCount: 2, approved: false },
])('binds the remote update result to loseReply=$loseReply, loaded=$loaded, runningEngineTurnCount=$runningEngineTurnCount and approved=$approved', async ({ loseReply, loaded, runningEngineTurnCount, approved = true }) => {
  const f = fixture();
  const [publicCopy, orgCopy] = f.ghosts;
  f.deps.agentOperation = async (ghost, request) => {
    if (!loaded && request.kind === 'inspect' && request.observeRuntime) throw new Error('Runtime unavailable');
    return { ok: true, installed_version: ghost.manifest.version,
      loaded_version: ghost.manifest.version === '2.0.0' ? '2.0.0' : null };
  };
  f.deps.market.detail = async () => ({
    pluginId: 'market-org-weather', ghostId: 'weather', namespace: 'org-acme', releaseId: 'release-2',
    version: '2.0.0', installState: 'update-available', manifest: { ...orgCopy.manifest, version: '2.0.0' },
  } as Awaited<ReturnType<typeof f.deps.market.detail>>);
  f.deps.market.install = vi.fn(async (_id, options, prompt, assertCurrent) => {
    assertCurrent();
    const accepted = await prompt({
      initiator: 'user', origin: 'market',
      ...(runningEngineTurnCount === undefined ? {} : { runningEngineTurnCount }),
      facts: { kind: 'update', ghostId: 'weather', name: 'Weather', version: '2.0.0',
        previousVersion: '1.0.0', added: [], removed: [], unchangedCount: 0, builtinOauthClientChanged: false },
    });
    if (!accepted) throw Object.assign(new Error('Update cancelled'), { code: 'MUTATION_CANCELLED' });
    expect(options.expectedInstalledApproval).toBe(ghostInstallApprovalToken(orgCopy.approval));
    orgCopy.manifest = { ...orgCopy.manifest, version: '2.0.0' };
    return { ghost: orgCopy };
  });
  let dropCompletion = loseReply;
  const answers: unknown[] = [];
  const options: Parameters<typeof createRemotePluginAgent>[0] = {
    device: 'desktop-b', assertCurrent: () => {},
    invoke: async (device, _channel, args, options) => {
      expect(device).toBe('desktop-b');
      options.preSend();
      const request = parseRemoteActionInvokeRequest(args[0]);
      if (!request) throw new Error('Invalid device resource request');
      if (request.actionId === 'management:answer') answers.push(request.input);
      const result = await f.service.invoke('desktop-a', request);
      if (dropCompletion && (result.result as PluginManagementReceipt)?.phase === 'succeeded') {
        dropCompletion = false;
        const error = new DeviceLinkError('INVOKE_TIMEOUT', 'receipt response lost');
        error.inFlight = true;
        throw error;
      }
      return { ok: true, result };
    },
  };
  const remote = createRemotePluginAgent(options);
  const consent = vi.fn<Parameters<typeof remote.update>[1]>(async () => approved);
  const bound = { ghostId: 'weather', namespace: 'org-acme', pluginId: 'market-org-weather', releaseId: 'release-2' };
  expect(await remote.update({ ...bound, namespace: null }, consent)).toMatchObject({ ok: false, errorCode: 'PRECONDITION_FAILED' });
  expect(f.deps.market.install).not.toHaveBeenCalled();
  const result = await remote.update(bound, consent);
  expect(consent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ initiator: 'agent' }));
  expect(consent.mock.calls[0][0].runningEngineTurnCount).toBe(runningEngineTurnCount);
  expect(answers).toEqual([{
    operationId: operationIdFrom(result), requestId: expect.any(String), confirmed: approved,
    ...(approved && runningEngineTurnCount ? { interruptEngineTurns: true } : {}),
  }]);
  if (!approved) {
    expect(result).toMatchObject({ ok: false, errorCode: 'MUTATION_CANCELLED' });
    expect(orgCopy.manifest.version).toBe('1.0.0');
    return;
  }
  if (loseReply) {
    expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN', reason: 'INVOKE_TIMEOUT' });
    orgCopy.manifest = { ...orgCopy.manifest, version: '3.0.0' };
    f.disconnect();
  }
  const receipt = loseReply ? await createRemotePluginAgent(options).inspectOperation(operationIdFrom(result)) : result;
  expect(receipt).toMatchObject({
    ok: true, status: 'update-committed', ghost_id: 'weather', namespace: 'org-acme',
    plugin_id: 'market-org-weather', release_id: 'release-2',
    previous_version: '1.0.0', installed_version: '2.0.0', loaded_version: loaded ? '2.0.0' : null,
  });
  expect(f.deps.market.install).toHaveBeenCalledOnce();
  expect(publicCopy.manifest.version).toBe('1.0.0');
});

it.each(['owner', 'controller', 'plugin'] as const)('binds settings receipts to the original %s', async change => {
  const f = fixture();
  const ghost = f.ghosts[0];
  const id = installedGhostStoragePart(ghost);
  const operationId = 'change-digest';
  const write = {
    kind: 'agent-write', operationId, expectedInstalledApproval: ghostInstallApprovalToken(ghost.approval),
    agentRequest: { kind: 'settings', operation: { action: 'update', key: 'digest', value: 'new', revision: 'r1' } },
  };
  const update = vi.fn(async () => ({ ok: true, value: 'new', revision: 'r2' }));
  f.deps.agentOperation = update;
  await f.invoke('begin', write, 'desktop-a', id);
  await f.service.drain();
  expect(await f.invoke('begin', write, 'desktop-a', id)).toMatchObject({ phase: 'succeeded' });
  await expect(f.invoke('begin', { ...write, agentRequest: { ...write.agentRequest,
    operation: { ...write.agentRequest.operation, value: 'overwritten' } } }, 'desktop-a', id)).rejects.toThrow();
  expect(update).toHaveBeenCalledOnce();
  await expect(f.invoke('operation', { operationId }, 'desktop-b')).rejects.toThrow();
  if (change === 'owner') f.switchOwner();
  if (change === 'controller') f.revoke('desktop-a');
  if (change === 'plugin') ghost.enabled = false;
  await expect(f.invoke('operation', { operationId })).rejects.toThrow();
});

it('reads back the chosen host and its existing schedule through the device resource protocol', async () => {
  const f = fixture();
  const orgCopy = f.ghosts[1];
  let deviceId = 'desktop-a';
  let revision = 5;
  const operation = vi.fn<NonNullable<RemotePluginManagementDeps['agentOperation']>>(async (ghost, request, current) => {
    expect(ghost).toBe(orgCopy);
    expect(current()).toBe(true);
    if (request.kind === 'inspect') return { ok: true };
    if (request.kind !== 'automation-host') throw new Error('Expected an automation host operation');
    if (request.operation.action === 'select') {
      if (request.operation.revision !== revision) return { ok: false, errorCode: 'HOST_CHOICE_CHANGED' };
      deviceId = 'desktop-b';
      revision += 1;
    }
    return { ok: true, deviceId, revision, schedules: [{ id: 'morning', status: 'active' }] };
  });
  f.deps.agentOperation = operation;
  const remote = createRemotePluginAgent({
    device: 'desktop-b', assertCurrent: () => {},
    invoke: async (target, channel, args, options) => {
      options.preSend();
      expect(target).toBe('desktop-b');
      expect(channel).toBe('maker:remote-resources:invoke');
      const request = parseRemoteActionInvokeRequest(args[0]);
      if (!request) throw new Error('Invalid device resource request');
      return { ok: true, result: await f.service.invoke('desktop-a', request) };
    },
  });
  const target = { ghostId: 'weather', namespace: 'org-acme' };
  const before = await remote.plugin(target, { kind: 'automation-host', operation: { action: 'read' } });
  expect(before).toMatchObject({ ok: true, deviceId: 'desktop-a', revision: 5 });
  expect(await remote.plugin(target, { kind: 'automation-host', operation: { action: 'select', revision: 4 } }, async () => true))
    .toMatchObject({ ok: false, errorCode: 'HOST_CHOICE_CHANGED' });
  expect(await remote.plugin(target, { kind: 'automation-host', operation: { action: 'select', revision: 5 } }, async () => true))
    .toMatchObject({ ok: true, deviceId: 'desktop-b', revision: 6, schedules: [{ id: 'morning', status: 'active' }] });
  expect(await remote.plugin(target, { kind: 'automation-host', operation: { action: 'select', revision: 6 } }, async () => {
    f.revoke('desktop-a');
    return true;
  }))
    .toMatchObject({ ok: false });
  expect(operation).toHaveBeenCalledTimes(6);
});

it.each(['confirmation', 'queued answer'])('releases abandoned automation host confirmation after stopping during %s', async stoppedDuring => {
  const f = fixture();
  f.deps.agentOperation = vi.fn(async (_ghost, request) => ({ ok: true, selected: request.kind === 'automation-host' }));
  const target = { ghostId: 'weather', namespace: 'org-acme' };
  const request = { kind: 'automation-host', operation: { action: 'select', revision: 5 } } as const;
  let stopOnDispatch: AbortController | undefined;
  const invoke: Parameters<typeof createRemotePluginAgent>[0]['invoke'] = async (_device, _channel, args, options) => {
    const request = args[0] as Parameters<typeof f.service.invoke>[1];
    if (request.actionId === 'management:answer') stopOnDispatch?.abort();
    options.preSend();
    options.beforeDispatch?.();
    return { ok: true, result: await f.service.invoke('desktop-a', request) };
  };
  const abandoned: string[] = [];
  for (let i = 0; i < 8; i++) {
    const stop = new AbortController();
    stopOnDispatch = stoppedDuring === 'queued answer' ? stop : undefined;
    const remoteOptions = {
      device: 'desktop-b', invoke, signal: stop.signal,
      assertCurrent: () => stop.signal.throwIfAborted(),
      assertCleanupCurrent: () => {},
    };
    const remote = createRemotePluginAgent(remoteOptions);
    const result = await remote.plugin(target, request, async () => {
      if (stoppedDuring === 'queued answer') return true;
      stop.abort();
      return false;
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN' });
    abandoned.push(operationIdFrom(result));
  }
  stopOnDispatch = undefined;
  const remote = createRemotePluginAgent({ device: 'desktop-b', invoke, assertCurrent: () => {} });
  expect(await remote.plugin(target, request, async () => true)).toMatchObject({ ok: true, selected: true });
  for (const operationId of abandoned) {
    expect(await f.invoke('operation', { operationId })).toMatchObject({ phase: 'cancelled' });
  }
});

it('expires an abandoned automation host confirmation on the execution device', async () => {
  const f = fixture();
  f.deps.agentOperation = vi.fn(async () => ({ ok: true }));
  const ghost = f.ghosts[1];
  const operationId = 'abandoned-automation-host';
  const receipt = await f.invoke('begin', {
    kind: 'agent-write', operationId, expectedInstalledApproval: ghostInstallApprovalToken(ghost.approval),
    agentRequest: { kind: 'automation-host', operation: { action: 'select', revision: 5 } },
  }, undefined, installedGhostStoragePart(ghost));
  expect(receipt.phase).toBe('confirmation');

  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(await f.invoke('operation', { operationId })).toMatchObject({ phase: 'cancelled' });
  await expect(f.invoke('answer', { operationId, requestId: receipt.writeConfirmationId, confirmed: true }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(f.deps.agentOperation).not.toHaveBeenCalled();
});

it('preserves an in-flight host selection when the positive answer response is lost', async () => {
  const f = fixture();
  let complete!: () => void;
  const selecting = new Promise<void>(resolve => { complete = resolve; });
  f.deps.agentOperation = async (_ghost, request, current) => {
    if (request.kind === 'inspect') return { ok: true };
    await selecting;
    return current() ? { ok: true, deviceId: 'desktop-b' } : { ok: false, errorCode: 'MUTATION_CANCELLED' };
  };
  const remote = createRemotePluginAgent({
    device: 'desktop-b', assertCurrent: () => {},
    invoke: async (_device, _channel, args, options) => {
      options.preSend();
      options.beforeDispatch?.();
      const request = args[0] as Parameters<typeof f.service.invoke>[1];
      const result = await f.service.invoke('desktop-a', request);
      if (request.actionId === 'management:answer') {
        const error = new DeviceLinkError('INVOKE_TIMEOUT', 'answer response lost');
        error.inFlight = true;
        throw error;
      }
      return { ok: true, result };
    },
  });
  const result = await remote.plugin({ ghostId: 'weather', namespace: 'org-acme' },
    { kind: 'automation-host', operation: { action: 'select', revision: 5 } }, async () => true);
  complete();
  await f.service.drain();
  expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN' });
  expect(await remote.inspectOperation(operationIdFrom(result))).toMatchObject({ ok: true, deviceId: 'desktop-b' });
});
