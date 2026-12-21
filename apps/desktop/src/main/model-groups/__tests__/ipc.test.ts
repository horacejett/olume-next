import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { canResumeAfterRuntimeFallback } from '../../maker-ipc/botCandidateRecovery';
import {
  bindCommittedGroupRoute, createLocalGroupInputs, matchesGroupInput, readLocalGroupFallbackCandidate,
  localRecoveryItem, manualGroupInput, readLocalGroupRecoveryOffer,
} from '../localRecovery';
import { readModelGroupSessionBinding } from '../sessionBindings';
import { runLocalGroupBeforeSend, type ReadLocalGroupSession } from '../localSession';
import { MODEL_GROUPS_IPC, modelGroupCandidateKey } from '../../../shared/modelGroups';
import type { AgentInputProjection } from '../../../shared/agentInputQueue';
import { registerLocalGroupSwitchOffers, registerModelGroupsIpc } from '../ipc';

const state = vi.hoisted(() => ({
  dir: '', owner: 'a', pending: false, remote: false, trusted: true,
  handlers: new Map<string, (event: unknown, data?: unknown) => unknown>(),
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn() }) }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown) => unknown) => state.handlers.set(channel, handler) },
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ dataOwnerId: state.owner }),
  activeOwnerScopeKey: () => state.owner,
  ownerScopedUserDataPath: (...parts: string[]) => path.join(state.dir, state.owner, ...parts),
  isAppSessionBoundaryPending: () => state.pending,
}));
vi.mock('../../device-link/invoke-context.js', () => ({ isDeviceLinkInvoke: () => state.remote }));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: () => { if (!state.trusted) throw new Error('not trusted'); },
}));
vi.mock('../../maker-host/bot-model-chain-settings-store.js', () => ({
  previewLocalBotModelGroup: async (id: string) => ({ outcome: 'unavailable', groupName: id, trace: [] }),
}));
vi.mock('../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info() {}, warn() {} }) },
}));

const read = () => state.handlers.get(MODEL_GROUPS_IPC.GET)!({});
const write = (input: unknown) => state.handlers.get(MODEL_GROUPS_IPC.SET)!({}, input);
const config = { routes: [{
  id: 'work', name: '工作', strategy: 'order',
  candidates: [{ agentKind: 'pi', providerId: 'local', model: 'test' }],
}] };

const primary = { agentKind: 'pi', providerId: 'local', model: 'test' } as const;
const backup = { ...primary, providerId: 'other', effort: 'high' };
const selection = { type: 'route', id: 'work' };
const active = {
  ...primary, status: 'active', source: 'desktop', effort: 'high', fastMode: false, contextWindow: 10000,
  contextTokens: 777, sdkSessionId: 'sdk', lastTurnEndedAt: Date.now(), scheduledModelBaseline: null,
  remoteHostId: null, agentDeviceId: null, orcaRole: null, orcaRemoteLead: null,
} as const;
const sessionId = 'session';
const bind = (extra = {}) => state.handlers.get(MODEL_GROUPS_IPC.BIND_SESSION)!({}, {
  sessionId, selection, route: primary, confirmBinding: true, ...extra,
});
const readRow = vi.fn<ReadLocalGroupSession>();
beforeEach(async () => {
  state.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-group-ipc-'));
  Object.assign(state, { owner: 'a', pending: false, remote: false, trusted: true });
  state.handlers.clear();
  readRow.mockReset().mockResolvedValue(active);
  registerModelGroupsIpc(readRow);
});

afterEach(async () => {
  await fs.rm(state.dir, { recursive: true, force: true });
});

describe('local model group settings IPC', () => {
  it('uses the same owner-scoped store for reads, updates and reset', async () => {
    expect(read()).toMatchObject({ routes: [] });
    await write(config);
    expect(read()).toMatchObject(config);
    state.owner = 'b';
    expect(read()).toMatchObject({ routes: [] });
    state.owner = 'a';
    expect(read()).toMatchObject(config);
    await write({ routes: [] });
    expect(read()).toMatchObject({ routes: [] });
  });

  it('preserves existing groups on malformed edits or unsupported source updates', async () => {
    await write(config);
    await expect(write({})).rejects.toThrow();
    await expect(write({ routes: [null] })).rejects.toThrow();
    await expect(write({ routes: [], sourceRouteEdits: [{ id: 'work', change: 'remove' }] })).rejects.toThrow();
    expect(read()).toMatchObject(config);
  });

  it('rejects live dispatches and remote selection through the local preview bridge', async () => {
    const resolve = state.handlers.get(MODEL_GROUPS_IPC.RESOLVE)!;
    const selection = { type: 'route', id: 'work' };
    await expect(resolve({}, { selection, dryRun: true })).resolves.toMatchObject({ groupName: 'work' });
    await expect(resolve({}, { selection })).rejects.toThrow();
    await expect(resolve({}, { selection: { ...selection, deviceId: 'other' }, dryRun: true })).rejects.toThrow();
    await expect(resolve({}, { selection, dryRun: true, sshHostId: 'other' })).rejects.toThrow();
  });

  it.each([{ owner: '' }, { remote: true }, { trusted: false }, { pending: true }])(
    'rejects a caller outside the active local owner %j', async (invalid) => {
      Object.assign(state, invalid);
      expect(read).toThrow();
      await expect(write(config)).rejects.toThrow();
      expect(await fs.readdir(state.dir)).toEqual([]);
    },
  );
});

describe('local desktop session binding and subsequent sends', () => {
  beforeEach(async () => { await write({ routes: [{ ...config.routes[0], candidates: [primary, backup] }] }); });
  it('persists the confirmed route, isolates owners and rechecks the owner across the DB read', async () => {
    const pickedKey = modelGroupCandidateKey(primary);
    await expect(bind()).resolves.toEqual({ deferred: false, sessionId, selection, pickedKey });
    expect(readModelGroupSessionBinding(sessionId)).toMatchObject({ selection, pickedKey });
    state.owner = 'b';
    expect(readModelGroupSessionBinding(sessionId)).toBeNull();
    state.owner = 'a';
    readRow.mockImplementationOnce(async () => { state.owner = 'b'; return active; });
    await expect(bind()).rejects.toThrow();
    expect(readModelGroupSessionBinding(sessionId)).toBeNull();
  });

  it('reads, reselects and detaches a local group without changing the task model', async () => {
    const get = () => state.handlers.get(MODEL_GROUPS_IPC.GET_SESSION_BINDING)!({}, { sessionId });
    const detach = () => state.handlers.get(MODEL_GROUPS_IPC.UNBIND_SESSION)!({}, { sessionId });
    const other = { ...selection, id: 'other' };
    await write({ routes: [...config.routes, { ...config.routes[0], id: 'other', name: '其他' }] });
    await bind();
    await expect(get()).resolves.toMatchObject({ selection, routeName: '工作' });
    await bind({ selection: other });
    await expect(get()).resolves.toMatchObject({ selection: other, routeName: '其他' });
    state.remote = true;
    await expect(detach()).rejects.toThrow();
    await expect(get()).rejects.toThrow();
    state.remote = false;
    readRow.mockResolvedValueOnce({ ...active, agentDeviceId: 'remote' });
    await expect(detach()).rejects.toThrow();
    await expect(get()).resolves.toMatchObject({ selection: other });
    await expect(detach()).resolves.toEqual({ unbound: true });
    await expect(get()).resolves.toBeNull();
    await expect(detach()).resolves.toEqual({ unbound: true });
  });

  it('rejects a different route, a different task source, a remote controller and a deleted group', async () => {
    await expect(bind({ route: backup })).rejects.toThrow();
    await expect(bind({ route: { ...primary, accountId: 'different' } })).rejects.toThrow();
    readRow.mockResolvedValueOnce({ ...active, source: 'bot' });
    await expect(bind()).rejects.toThrow();
    state.remote = true;
    await expect(bind()).rejects.toThrow();
    state.remote = false;
    await write({ routes: [] });
    await expect(bind()).rejects.toThrow();
    expect(readModelGroupSessionBinding(sessionId)).toBeNull();
  });

  function ports(off = false) {
    const apply = vi.fn<Parameters<typeof runLocalGroupBeforeSend>[1]['apply']>(async () => {
      readRow.mockResolvedValue({ ...active, providerId: backup.providerId });
      return 'applied';
    });
    const available: Parameters<typeof runLocalGroupBeforeSend>[1]['available'] = async (_, facts) => {
      for (const c of [primary, backup]) {
        facts.set(modelGroupCandidateKey(c), {
          available: c !== primary, modelName: c.model, sourceName: c.providerId, windows: null, contextWindow: 10000,
        });
      }
      return { routes: [{
        ...selection, strategy: 'order', name: '工作', candidates: [{ ...primary, off: true }, backup],
        ...(off ? { autoSwitch: false as const } : {}),
      }] };
    };
    return { read: readRow, apply, ready: () => true, available };
  }

  function fallbackPorts() {
    const deps = ports();
    const third = { ...backup, providerId: 'third' };
    const available = vi.fn<typeof deps.available>(async (owner, facts) => {
      const routes = await deps.available(owner, facts);
      routes.routes[0].candidates.push(third);
      facts.set(modelGroupCandidateKey(third), {
        available: true, modelName: third.model, sourceName: third.providerId, windows: null, contextWindow: 10000,
      });
      return routes;
    });
    deps.apply.mockImplementation(async target => {
      if (target.providerId === backup.providerId) throw new Error('source unavailable');
      readRow.mockResolvedValue({ ...active, providerId: target.providerId });
      return 'applied';
    });
    return { ...deps, available, third };
  }

  const current = { ...primary, effort: 'high', fastMode: false } as const;
  const dispatched = (attempt = 3, images = false) => {
    const inputs = createLocalGroupInputs();
    const opts = {};
    inputs.dispatched(sessionId, opts, 8);
    return inputs.recovery(sessionId, opts, attempt, images)!;
  };

  it('ties recovery to the dispatched input and gives transient errors two same-source attempts', async () => {
    await bind();
    const inputs = createLocalGroupInputs();
    const opts = {};
    inputs.dispatched(sessionId, opts, 8);
    expect(inputs.recovery(sessionId, {}, 3, false)).toBeUndefined();
    expect(inputs.recovery('other', opts, 3, false)).toBeUndefined();
    expect([1, 2, 3].map(n => inputs.recovery(sessionId, opts, n, false)?.retrySameSource)).toEqual([true, true, false]);
    inputs.clear(opts);
    expect(inputs.recovery(sessionId, opts, 3, false)).toBeUndefined();
    await write({ routes: [{ ...config.routes[0], candidates: [primary, backup], autoSwitch: false }] });
    expect(dispatched().retrySameSource).toBe(true);
  });

  it('excludes visited, image-incompatible, disabled and non-local sources from recovery', async () => {
    await bind();
    const input = dispatched();
    const { available, third } = fallbackPorts();
    await expect(readLocalGroupFallbackCandidate(input, current, [modelGroupCandidateKey(backup)], readRow, available))
      .resolves.toMatchObject(third);
    await expect(readLocalGroupFallbackCandidate(dispatched(3, true), current, [], readRow, available)).resolves.toBeNull();
    await expect(readLocalGroupFallbackCandidate(input, current, [], readRow, ports(true).available)).resolves.toBeNull();
    readRow.mockResolvedValueOnce({ ...active, agentDeviceId: 'remote' });
    await expect(readLocalGroupFallbackCandidate(input, current, [], readRow, available)).resolves.toBeNull();
    state.owner = 'b';
    expect(matchesGroupInput(input, 8)).toBe(false);
  });

  it('rechecks the group after acquiring the send lock when the candidate was removed', async () => {
    await bind();
    const input = dispatched();
    const selected = { ...current, providerId: backup.providerId };
    expect(matchesGroupInput(input, 8, selected)).toBe(true);
    await write(config);
    expect(matchesGroupInput(input, 8, selected)).toBe(false);
  });

  async function fallbackHarness(available = ports().available, visitedRoutes: string[] = []) {
    // 与发送事务回归相同，从注册入口提取真实事务，只替换模型、账号和锁的外部依赖。
    const source = ts.createSourceFile('register.ts',
      await fs.readFile(new URL('../../maker-ipc/register.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
    const init = ts.forEachChild(source, function visit(node): ts.Expression | undefined {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'maybeApplySessionRuntimeFallback') {
        return node.initializer;
      }
      return ts.forEachChild(node, visit);
    });
    if (!init) throw new Error('未找到会话恢复事务，无法执行回归用例');
    const applySessionRuntimeSelection = vi.fn(async () => ({ deferred: false, superseded: false }));
    const performSessionAgentSwitch = vi.fn(async () => ({ switched: true, engineReady: true }));
    const acceptSessionRuntimeMutation = vi.fn();
    const deps = {
      agentSwitchDeps: {}, agentSwitchPending: new Map(), performSessionAgentSwitch, acceptSessionRuntimeMutation,
      captureSessionRuntimeControlOwnerEpoch: () => 'a',
      sessionRuntimeControlOwnerEpochMatches: () => true,
      readSessionRuntimeProfiles: async () => ({ effective: current, control: { visitedRoutes, generation: 8 } }),
      canApplyAutomaticRuntimeSelection: () => true,
      hasExplicitSessionTaskModel: async () => false,
      readBotFallbackCandidate: async () => ({ isBot: false, candidate: null }),
      readProviderGroupBinding: () => null,
      readLocalGroupFallbackCandidate, readLocalGroupSession: readRow,
      availableLocalModelGroups: (owner: string, _: unknown, facts: Parameters<ReturnType<typeof ports>['available']>[1]) =>
        available(owner, facts),
      matchesGroupInput, maker: { getSession: () => null },
      withSendToSessionLock: async (_id: string, fn: () => Promise<unknown>) => fn(),
      applySessionRuntimeSelection, bindCommittedGroupRoute, runtimeSelectionRequiresModelWindowConfirmation: () => false,
      log: { info: vi.fn(), warn: vi.fn() },
    };
    const compiled = ts.transpileModule(`return (${init.getText(source)});`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    });
    const apply = new Function(...Object.keys(deps), compiled.outputText)(...Object.values(deps));
    return { apply, ...deps };
  }

  it.each(['ready', 'bootstrap-failed', 'not-committed', 'manual-selection'])(
    'hands off to a different local engine without repeating dispatch (%s)', async outcome => {
      const target = { ...backup, providerId: 'third', agentKind: 'cc' as const };
      await write({ routes: [{ ...config.routes[0], candidates: [primary, backup, target] }] });
      await bind();
      const available: ReturnType<typeof ports>['available'] = async (owner, facts) => {
        const routes = await ports().available(owner, facts);
        routes.routes[0].candidates.push(target);
        facts.set(modelGroupCandidateKey(target), {
          available: true, modelName: target.model, sourceName: target.providerId, windows: null, contextWindow: 10000,
        });
        return routes;
      };
      const input = dispatched();
      const visited = [modelGroupCandidateKey(backup)];
      const h = await fallbackHarness(available, visited);
      const candidate = await readLocalGroupFallbackCandidate(input, current, visited, readRow, available);
      expect(candidate).toMatchObject({ agentKind: 'claude-code', providerId: target.providerId });
      if (outcome === 'manual-selection') h.agentSwitchPending.set(sessionId, {});
      h.performSessionAgentSwitch.mockImplementationOnce(async () => {
        if (outcome !== 'not-committed') {
          readRow.mockResolvedValue({ ...active, agentKind: target.agentKind, providerId: target.providerId });
        }
        return { switched: true, engineReady: outcome !== 'bootstrap-failed' };
      });
      const result = await h.apply(sessionId, 3, 7, true, () => true, input);
      expect(canResumeAfterRuntimeFallback(true, result)).toBe(outcome === 'ready');
      expect(h.applySessionRuntimeSelection).not.toHaveBeenCalled();
      if (outcome === 'manual-selection') expect(h.performSessionAgentSwitch).not.toHaveBeenCalled();
      else expect(h.performSessionAgentSwitch).toHaveBeenCalledExactlyOnceWith({}, expect.objectContaining({
        targetAgentKind: 'claude-code', agentDeviceId: null, providerId: target.providerId, applyNow: true, configStaged: true,
      }));
      const committed = outcome === 'ready' || outcome === 'bootstrap-failed';
      expect(h.acceptSessionRuntimeMutation).toHaveBeenCalledTimes(committed ? 1 : 0);
      expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(committed ? target : primary));
    },
  );

  const failedTurn = () => ({
    error: 'quota', errorRetryText: 'retry-token',
    recovery: { kind: 'active-turn', item: { clientId: 'failed' } },
    pendingQueue: [],
  } as unknown as AgentInputProjection);

  it('applies the confirmed group source once, even with automatic switching disabled', async () => {
    await write({ routes: [{ ...config.routes[0], candidates: [primary, backup], autoSwitch: false }] });
    await bind();
    const projection = failedTurn();
    const input = manualGroupInput(sessionId, 8, projection)!;
    const available = ports(true).available;
    const offer = await readLocalGroupRecoveryOffer(input, current, [], readRow, available);
    expect(offer).toMatchObject({ ...backup, groupName: '工作', selection, crossEngine: false });
    const h = await fallbackHarness(available);
    const run = (manualOffer: typeof offer) => h.apply(sessionId, 1, 7, true, () => true, { ...input, manualOffer });
    expect((await run({ ...offer!, model: 'stale' })).outcome).toBe('exhausted');
    expect(h.applySessionRuntimeSelection).not.toHaveBeenCalled();
    h.applySessionRuntimeSelection.mockImplementationOnce(async () => {
      readRow.mockResolvedValue({ ...active, providerId: backup.providerId });
      return { deferred: false, superseded: false };
    });
    expect((await run(offer)).outcome).toBe('switched');
    expect((await run(offer)).outcome).toBe('superseded');
    expect(h.applySessionRuntimeSelection).toHaveBeenCalledTimes(1);
  });

  it('only offers the exact failed local task, never a stale queue, remote or automatic recovery', async () => {
    const failed = failedTurn();
    const item = localRecoveryItem(failed)!;
    expect(item.clientId).toBe('failed');
    expect(localRecoveryItem({ ...failed, error: null })).toBeUndefined();
    expect(localRecoveryItem({ ...failed, autoResumePending: { attempt: 1, maxAttempts: 3, sessionTotal: 1 } })).toBeUndefined();
    expect(localRecoveryItem({ ...failed, recovery: { kind: 'active-turn', item: { ...item, fromMobileClient: true } } })).toBeUndefined();
    const queued = { ...failed, pendingQueue: [item], recovery: { kind: 'queue-head' as const, clientId: 'newer' } };
    expect(localRecoveryItem(queued)).toBeUndefined();
    queued.recovery.clientId = item.clientId;
    expect(localRecoveryItem(queued)).toBe(item);
  });

  it('drops a late switch confirmation at the final retry IPC and leaves normal retry intact', async () => {
    const source = ts.createSourceFile('register.ts',
      await fs.readFile(new URL('../../maker-ipc/register.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
    const callback = ts.forEachChild(source, function visit(node): ts.Expression | undefined {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle'
        && node.arguments[0]?.getText(source) === 'MAKER_INVOKE.INPUT_RETRY_LAST_ERROR') return node.arguments[1];
      return ts.forEachChild(node, visit);
    });
    if (!callback) throw new Error('未找到重试入口');
    const projection = failedTurn();
    const retryLastError = vi.fn();
    const deps = {
      inputCoordinator: { getProjection: () => projection, retryLastError },
      assertRemoteInputControlBoundary: vi.fn(), isDeviceLinkInvoke: () => false, localRecoveryItem,
      requireSessionId: String, requireClientId: String,
    };
    const js = ts.transpileModule(`return (${callback.getText(source)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const retry = new Function(...Object.keys(deps), js.outputText)(...Object.values(deps));
    expect(await retry({}, sessionId, { confirmedRecoveryClientId: 'older' })).toBe(projection);
    expect(retryLastError).not.toHaveBeenCalled();
    await retry({}, sessionId, { confirmedRecoveryClientId: 'failed' });
    expect(retryLastError).toHaveBeenCalledExactlyOnceWith(sessionId);
    await retry({}, sessionId);
    expect(retryLastError).toHaveBeenCalledTimes(2);
  });

  it('rechecks trusted local access to both model group offer methods', async () => {
    await bind();
    const input = manualGroupInput(sessionId, 8, failedTurn())!;
    const offer = await readLocalGroupRecoveryOffer(input, current, [], readRow, ports().available);
    const read = vi.fn(async () => offer);
    const apply = vi.fn(async () => 'switched' as const);
    registerLocalGroupSwitchOffers(read, apply);
    const get = () => state.handlers.get(MODEL_GROUPS_IPC.SWITCH_OFFER)!({}, { sessionId });
    const commit = () => state.handlers.get(MODEL_GROUPS_IPC.APPLY_SWITCH_OFFER)!({}, { sessionId, offer });
    state.remote = true;
    await expect(get()).rejects.toThrow();
    await expect(commit()).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    state.remote = false;
    await expect(get()).resolves.toEqual(offer);
    await expect(commit()).resolves.toBe('switched');
    expect(apply).toHaveBeenCalledExactlyOnceWith(sessionId, offer, {});
  });

  it('allows continuing only after the runtime switch and DB readback, never after stop or manual changes', async () => {
    const { applySessionRuntimeSelection, apply } = await fallbackHarness();
    await bind();
    const input = dispatched();
    const run = (isCurrent = true) => apply(sessionId, 3, 7, true, () => isCurrent, input);
    expect((await apply(sessionId, 1, 5, false, () => true, dispatched(1))).outcome).toBe('unchanged');
    expect((await run(false)).outcome).toBe('superseded');
    expect(matchesGroupInput(input, 9)).toBe(false);
    expect(applySessionRuntimeSelection).not.toHaveBeenCalled();
    // runtime 接受但数据库仍是原来源，不能继续；切换排队等待也不能提前重发。
    expect(canResumeAfterRuntimeFallback(true, await run())).toBe(false);
    applySessionRuntimeSelection.mockResolvedValueOnce({ deferred: true, superseded: false });
    expect((await run()).outcome).toBe('failed');
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(primary));
    applySessionRuntimeSelection.mockImplementationOnce(async () => {
      readRow.mockResolvedValue({ ...active, providerId: backup.providerId });
      return { deferred: false, superseded: false };
    });
    expect((await run()).outcome).toBe('switched');
    expect(applySessionRuntimeSelection).toHaveBeenLastCalledWith(sessionId, backup.model, backup.providerId,
      expect.anything(), expect.objectContaining({ source: 'fallback', persistRoute: true, expectedGeneration: 8 }));
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(backup));
    expect((await run()).outcome).toBe('superseded');
    expect(applySessionRuntimeSelection).toHaveBeenCalledTimes(3);
  });

  it('skips excludedCandidateKeys and retries the next candidate when the first switch fails', async () => {
    await bind();
    const deps = fallbackPorts();
    await runLocalGroupBeforeSend(sessionId, deps);
    expect(deps.apply).toHaveBeenCalledTimes(2);
    expect(deps.apply).toHaveBeenNthCalledWith(1, expect.objectContaining(backup), 'pi');
    expect(deps.apply).toHaveBeenNthCalledWith(2, expect.objectContaining(deps.third), 'pi');
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(deps.third));
  });

  it.each(['cancelled', 'staged', 'superseded'])('stops trying sources when the first switch is %s', async outcome => {
    await bind();
    const deps = fallbackPorts();
    const controller = new AbortController();
    deps.apply.mockImplementationOnce(async () => {
      if (outcome === 'cancelled') {
        controller.abort();
        throw new Error('cancelled');
      }
      return outcome === 'staged' ? 'staged' : 'applied';
    });
    await runLocalGroupBeforeSend(sessionId, deps, { signal: controller.signal });
    expect(deps.apply).toHaveBeenCalledOnce();
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(primary));
  });

  it.each([{ providerId: 'manual' }, { sdkSessionId: 'replaced' }])('does not switch twice after a late failure following %o', async replacement => {
    await bind();
    const deps = fallbackPorts();
    deps.apply.mockImplementationOnce(async () => {
      readRow.mockResolvedValue({ ...active, ...replacement });
      throw new Error('late failure');
    });
    await expect(runLocalGroupBeforeSend(sessionId, deps)).rejects.toThrow('late failure');
    expect(deps.apply).toHaveBeenCalledOnce();
  });

  it('stops on exhaustion without revisiting a failed provider or binding it', async () => {
    await bind();
    const deps = fallbackPorts();
    deps.apply.mockRejectedValue(new Error('source unavailable'));
    await expect(runLocalGroupBeforeSend(sessionId, deps)).rejects.toThrow('source unavailable');
    expect(deps.apply.mock.calls.map(([route]) => route.providerId)).toEqual(['other', 'third']);
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(primary));
  });

  it('switches an unavailable primary on a later turn and commits the exact source only after a DB read-back', async () => {
    await bind();
    const deps = ports();
    await runLocalGroupBeforeSend(sessionId, deps);
    expect(deps.apply).toHaveBeenCalledWith(expect.objectContaining(backup), 'pi');
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(backup));
    await runLocalGroupBeforeSend(sessionId, deps);
    expect(deps.apply).toHaveBeenCalledOnce();
  });

  it('does not overwrite manual changes, pending work, scheduled overrides or an explicit auto-switch opt-out', async () => {
    await bind();
    const deps = ports();
    await runLocalGroupBeforeSend(sessionId, { ...deps, ready: () => false });
    readRow.mockResolvedValueOnce({ ...active, scheduledModelBaseline: 'temporary' });
    await runLocalGroupBeforeSend(sessionId, deps);
    await runLocalGroupBeforeSend(sessionId, { ...deps, available: ports(true).available });
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(primary));
    readRow.mockResolvedValueOnce({ ...active, providerId: 'manual' });
    await runLocalGroupBeforeSend(sessionId, deps);
    expect(readModelGroupSessionBinding(sessionId)).toBeNull();
    expect(deps.apply).not.toHaveBeenCalled();
  });

  it('uses the upstream vision branch for image turns and respects context compatibility', async () => {
    await bind();
    const deps = ports();
    const available: typeof deps.available = async (_, facts) => {
      for (const c of [primary, backup]) {
        facts.set(modelGroupCandidateKey(c), {
          available: true, modelName: c.model, sourceName: c.providerId, windows: null,
          contextWindow: 10000, acceptsImage: c === backup,
        });
      }
      return { routes: [{
        ...selection, strategy: 'order', name: '工作', candidates: [primary, backup],
        exceptions: [{ when: { type: 'image' }, use: 'vision' }],
      }] };
    };
    await runLocalGroupBeforeSend(sessionId, { ...deps, available });
    expect(deps.apply).not.toHaveBeenCalled();
    readRow.mockResolvedValueOnce({ ...active, contextTokens: 15000 });
    await runLocalGroupBeforeSend(sessionId, { ...deps, available }, { hasImages: true });
    expect(deps.apply).not.toHaveBeenCalled();
    await runLocalGroupBeforeSend(sessionId, { ...deps, available }, { hasImages: true });
    expect(deps.apply).toHaveBeenCalledWith(expect.objectContaining(backup), 'pi');
  });

  it('does not commit an unapplied switch or send on the next owner during a provider refresh', async () => {
    await bind();
    const deps = ports();
    deps.apply.mockResolvedValueOnce('staged').mockResolvedValueOnce('applied');
    await runLocalGroupBeforeSend(sessionId, deps);
    await runLocalGroupBeforeSend(sessionId, deps);
    expect(readModelGroupSessionBinding(sessionId)?.pickedKey).toBe(modelGroupCandidateKey(primary));
    await expect(runLocalGroupBeforeSend(sessionId, { ...deps, available: (...args) => {
      state.owner = 'b';
      return deps.available(...args);
    } })).rejects.toThrow();
    expect(deps.apply).toHaveBeenCalledTimes(2);
  });
});
