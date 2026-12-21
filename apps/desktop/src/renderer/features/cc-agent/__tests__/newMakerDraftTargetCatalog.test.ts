import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import type { Effort, ProviderView } from '@cindy/model-providers';
import * as taskDraft from '@/state/newMakerDraft';
import * as workdirMemory from '@/state/workdirModelMemory';
import { loadSshSessionModelSelection, SshModelSelectionError, workdirBuiltinSshModelPreference } from '../sshSessionModelSelection';
import { sshModel, sshProvider } from './sshModelFixtures';
import type { RemoteProjectTarget } from '@/components/new-chat/AddRemoteProjectDialog';
import type { AgentCapabilities } from '@/hooks/useAgentCapabilities';
import { parseDeviceProvidersPayload } from '@/hooks/useDeviceProviders';
import { extractIpcError } from '@/utils/ipcError';
import { dbToMakerAgentKind, normalizeDbAgentKind } from '../../../../shared/agentKindConversion';
import {
  resolveDeviceLinkDraftDefaults,
  type DeviceLinkDraftSelection,
  type RemoteDraftDefaults,
} from '../deviceLinkDraftDefaults';
import { isSameNewMakerDevice } from '../lib/newMakerRouteState';
import { rememberRemoteDraftDefaults } from '../remoteDraftDefaultsCache';

// Run the real async project-selection and target-transition callbacks. Only their
// React setters and IPC are replaced; catalog parsing and effort resolution stay real.
const source = ts.createSourceFile(
  'NewMakerDraftRoute.tsx',
  readFileSync(resolve(__dirname, '..', 'NewMakerDraftRoute.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const factories = new Map<string, (...args: unknown[]) => unknown>();
function compile<T>(
  id: string,
  find: (node: ts.Node) => ts.Node | undefined,
  bindings: Record<string, unknown>,
  src: ts.SourceFile = source,
  cache: Map<string, (...args: unknown[]) => unknown> = factories,
): T {
  const keys = Object.keys(bindings);
  const signature = JSON.stringify([id, ...keys]);
  let factory = cache.get(signature);
  if (!factory) {
    let expression: ts.Node | undefined;
    const visit = (node: ts.Node) => {
      expression ??= find(node);
      ts.forEachChild(node, visit);
    };
    visit(src);
    if (!expression) throw new Error(`Missing draft callback: ${id}`);
    const code = ts.transpileModule(`const callback = ${expression.getText(src)};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    factory = new Function(...keys, code + ';return callback;') as (...args: unknown[]) => unknown;
    cache.set(signature, factory);
  }
  return factory(...Object.values(bindings)) as T;
}
function callback<T>(name: string, bindings: Record<string, unknown>): T {
  return compile<T>(name, node => ts.isVariableDeclaration(node) && node.name.getText(source) === name
    && node.initializer && ts.isCallExpression(node.initializer)
    ? node.initializer.arguments[0]
    : undefined, { ...bindings });
}
function effect(marker: string, bindings: Record<string, unknown>): () => void {
  return compile<() => void>(marker, node => ts.isCallExpression(node) && node.expression.getText(source) === 'useEffect'
    && node.getText(source).includes(marker)
    ? node.arguments[0]
    : undefined, bindings);
}

function provider(id: string, efforts: Effort[]): ProviderView {
  return {
    id, name: id, source: 'user', connected: true,
    agents: ['pi'], auth: { method: 'none' },
    routing: { pi: { upstream: 'https://provider.invalid', authStrategy: 'none' } },
    models: { pi: [{
      id: 'shared-model', name: 'Shared model', contextWindow: 200_000,
      efforts, defaultEffort: efforts.at(-1) ?? null, effortsUnknown: false,
    }] },
  };
}

function selection(effort: Effort | null): DeviceLinkDraftSelection {
  return { model: 'shared-model', providerId: 'source', effort, fastMode: false, permissionMode: 'default' };
}

function harness(options: {
  sameDevice?: boolean;
  separateAgent?: boolean;
  previous?: DeviceLinkDraftSelection | null;
  targetEfforts?: Effort[];
} = {}) {
  let current = options.previous ?? null;
  const defaults: RemoteDraftDefaults = { ...selection('medium'), modelChosenByUser: true };
  // A second source makes the flat Pi effort intersection empty even though the
  // selected target source supports medium/high. It cannot replace source-level data.
  const capabilities: AgentCapabilities = {
    availableModels: [{
      id: 'shared-model', displayName: 'Shared model', contextWindow: 200_000,
      efforts: [], defaultEffort: null, effortsUnknown: false,
    }],
    hasFastMode: false, effortLevels: [],
    permissionModes: [{ id: 'default', displayName: 'Default' }],
  };
  const targetProviders = [provider('source', options.targetEfforts ?? ['medium', 'high']), provider('other', [])];
  const invoke = vi.fn(async (deviceId: string, channel: string): Promise<unknown> => {
    if (deviceId !== 'target-device') throw new Error('Unexpected device');
    switch (channel) {
      case 'maker:get-capabilities': return capabilities;
      case 'maker:provider:list': return { providers: targetProviders };
      case 'maker:get-new-maker-defaults': return defaults;
      default: throw new Error(`Unexpected channel: ${channel}`);
    }
  });
  const patchDraft = vi.fn();
  const setRemoteDraftState = vi.fn();
  const dlSeedKeyRef = { current: null as string | null };
  const bindings = {
    // These are target-machine POSIX paths, not local filesystem paths.
    draft: { vendor: 'pi', workingDir: '/remote/project' },
    effectiveDeviceLinkDeviceId: options.sameDevice ? 'target-device' : 'old-device',
    effectiveRemoteHostId: null,
    effectiveAgentDeviceId: options.separateAgent ? 'agent-device' : undefined,
    capabilityAgentKind: 'pi',
    agentCatalogProviders: [provider('source', ['low'])],
    isSameNewMakerDevice, normalizeDbAgentKind, resolveDeviceLinkDraftDefaults,
    parseDeviceProvidersPayload, extractIpcError, patchDraft, setRemoteDraftState,
    rememberRemoteDraftDefaults, wtPreferenceTransactionRef: { current: null },
    window: { electronAPI: { deviceLink: { invoke } } },
    setDlSel: (next: DeviceLinkDraftSelection | null | ((prev: DeviceLinkDraftSelection | null) => DeviceLinkDraftSelection | null)) => {
      current = typeof next === 'function' ? next(current) : next;
    },
    dlSeedKeyRef, dlSeedCapabilitiesRef: { current: null }, dlSeedDefaultsRef: { current: null },
    dlRuntimeTouchedRef: { current: true }, skipDefaultsRefetchRef: { current: false },
    wtBranchReadSeqRef: { current: 0 }, wtBranchWriteSeqRef: { current: 0 },
    wtBranchPreferenceSavingRef: { current: false }, wtBranchTargetRef: { current: null },
    wtBranchSyncRef: { current: null }, wtBranchPreferenceErrorRef: { current: false },
    wtPreferenceWriteSeqRef: { current: 0 }, wtPreferenceSavingRef: { current: false },
    stripProjectRelativeMentions: vi.fn(),
    evictDeviceCapabilities: vi.fn(), evictDeviceProviders: vi.fn(), evictDeviceGitSafetySettings: vi.fn(),
    prefetchDeviceCapabilities: vi.fn(), prefetchDeviceProviders: vi.fn(), prefetchDeviceGitSafetySettings: vi.fn(),
    setWtBranchPreferenceSaving: vi.fn(), setWtBranchSync: vi.fn(), setWtBranchPreferenceError: vi.fn(),
    setWtBaseRepo: vi.fn(), setWtSourceBranch: vi.fn(), setWtSupportsRecoveryKeyDiscard: vi.fn(),
    setWtConfirmedIneligible: vi.fn(), setWtPreferenceSaving: vi.fn(),
  };
  const applyDraftTarget = callback<(request: unknown) => void>('applyDraftTarget', bindings);
  const add = callback<(target: RemoteProjectTarget) => Promise<void>>('handleRemoteProjectAdded', { ...bindings, applyDraftTarget });
  return {
    invoke, patchDraft, setRemoteDraftState, defaults, dlSeedKeyRef,
    current: () => current,
    add: () => add({ kind: 'device-link', deviceId: 'target-device', deviceName: 'Target', path: '/remote/project' }),
  };
}

describe('remote project draft catalog ownership', () => {
  it('persists explicit SSH picker choices and restored tuning only for the active owner and host', () => {
    const workdirModelMemoryTarget = { workingDir: '/work', remoteHostId: 'studio' };
    const read = (remoteHostId = 'studio') => workdirMemory.getWorkdirModelChoice('/work', { remoteHostId });
    const rememberLocalWorkdirModelChoice = callback<(choice: workdirMemory.WorkdirModelChoice | null) => void>(
      'rememberLocalWorkdirModelChoice', {
        clearPendingLocalWorkdirModelRestore: vi.fn(),
        setWorkdirModelChoice: workdirMemory.setWorkdirModelChoice,
        dataOwnerId: 'alice', workdirModelMemoryTarget,
      },
    );
    const bindings = {
      workdirModelMemoryTarget, rememberLocalWorkdirModelChoice,
      buildBuiltinWorkdirModelChoice: workdirMemory.buildBuiltinWorkdirModelChoice,
      normalizeDbAgentKind, setDraftFavoriteAnchor: vi.fn(), switchVendor: vi.fn(),
      effectiveAgentDeviceId: null, isDeviceLinkDraft: false, usesDeviceCatalog: false,
      markDefaultTupleCustomized: vi.fn(), patchVendorPrefs: vi.fn(),
      patchVendorPrefsPreservingModelChoice: vi.fn(), clearDefaultTupleTuningCustomization: vi.fn(),
      hasAnyModelEngineOverride: () => false, hasAnyProviderModelOverride: () => false,
    };
    const select = callback<(selection: object) => void>('handleUnifiedDraftSelect', bindings);
    const selection = {
      vendor: 'pi', modelId: 'remote-model', providerId: 'source-pi',
      effort: 'medium', fast: false, favoriteUid: null,
    };
    workdirMemory.__resetForTest();
    try {
      workdirMemory.setWorkdirModelMemoryOwner('alice');
      select(selection);
      const saved = read();
      expect(saved).toMatchObject({ kind: 'builtin', model: 'remote-model', effort: 'medium' });
      expect(read('other-host')).toBeNull();
      expect(workdirMemory.getWorkdirModelChoice('/work')).toBeNull();

      const setRestoredWorkdirModel = vi.fn();
      const patchSshWorkdirChoice = callback<(patch: object) => boolean>('patchSshWorkdirChoice', {
        ...bindings, activeRestoredWorkdir: { kind: 'builtin', builtin: saved }, setRestoredWorkdirModel,
      });
      const effort = callback<(value: Effort) => void>('handleEffortDidChange', { ...bindings, patchSshWorkdirChoice });
      effort('high');
      expect(read()).toMatchObject({ effort: 'high', model: 'remote-model' });
      expect(setRestoredWorkdirModel).toHaveBeenCalledWith(expect.objectContaining({
        builtin: expect.objectContaining({ effort: 'high' }),
      }));
      expect(bindings.patchVendorPrefs).toHaveBeenCalledTimes(1);
      workdirMemory.setWorkdirModelMemoryOwner('bob');
      select(selection);
      expect(read()).toBeNull();
      workdirMemory.setWorkdirModelMemoryOwner('alice');
      expect(read()).toMatchObject({ effort: 'high' });
      select({ ...selection, resetToRecommended: true });
      expect(read()).toBeNull();
    } finally {
      workdirMemory.__resetForTest();
    }
  });

  it('keeps a pending SSH model restore when New task targets the same project again', () => {
    const target = { deviceId: null, remoteHostId: 'studio', workingDir: '/work' };
    const choice = { kind: 'builtin', vendor: 'pi', model: 'remote-model', providerId: 'source-pi', effort: 'high' };
    const pendingWorkdirRestoreRef = { current: null };
    const setPendingWorkdirModelRestore = vi.fn();
    const setRestoredWorkdirModel = vi.fn();
    const bindings = {
      ...workdirMemory, pendingWorkdirRestoreRef, setPendingWorkdirModelRestore, setRestoredWorkdirModel,
      dirPickBeforeSignatureRef: { current: null }, shownModelSignature: 'cc', setAlternateModel: vi.fn(),
      effectiveAgentDeviceId: null, isDeviceLinkDraft: false,
      getDataOwnerGeneration: () => ({ dataOwnerId: 'owner' }), isDataOwnerGenerationCurrent: () => true,
      getWorkdirModelChoice: () => choice,
      workdirModelSelectabilityContext: {
        availableAgentsLoaded: false, availableVendors: new Set(['cc', 'pi']),
        providers: [sshProvider('source-pi', [sshModel('remote-model')], 'pi')],
      },
    };
    const prepare = callback<(req: typeof target, flags: object) => void>('prepareWorkdirModelRestore', {
      ...bindings, clearPendingLocalWorkdirModelRestore: callback('clearPendingLocalWorkdirModelRestore', bindings),
    });
    prepare(target, { deviceChanged: true, workingDirChanged: true });
    expect(setPendingWorkdirModelRestore).toHaveBeenLastCalledWith(true);
    prepare(target, { deviceChanged: false, workingDirChanged: false });
    expect(setPendingWorkdirModelRestore).toHaveBeenLastCalledWith(true);
    bindings.workdirModelSelectabilityContext.availableAgentsLoaded = true;
    effect('const pending = pendingWorkdirRestoreRef.current', {
      ...bindings, effectiveWorkingDir: target.workingDir, effectiveRemoteHostId: target.remoteHostId,
      buildRestoredWorkdirChoicePlan: (_key: string, host: string, builtin: object) => ({ host, builtin }),
    })();
    expect(setRestoredWorkdirModel).toHaveBeenCalledWith({ host: target.remoteHostId, builtin: choice });
    expect(setPendingWorkdirModelRestore).toHaveBeenLastCalledWith(false);
  });

  function sshProject({
    currentHost = null, stored = 'remote-model', loaded = true, effort, preset, fromDevice = false, loadFailed = false,
    piRoute = 'enabled', restoring, restored = false, retryAvailableAgents, retrySshLocalAgents,
  }: {
    currentHost?: string | null; stored?: string | null; loaded?: boolean; effort?: Effort;
    preset?: Effort; fromDevice?: boolean; loadFailed?: boolean;
    piRoute?: 'enabled' | 'disabled' | 'missing';
    restoring?: { host: string; path: string };
    restored?: boolean; retryAvailableAgents?: () => void; retrySshLocalAgents?: () => void;
  }) {
    const localProviders = [
      sshProvider('source-cc', [sshModel('draft-model')], 'claude-code'),
      sshProvider('source-pi', [sshModel('remote-model')], 'pi'),
    ];
    if (piRoute === 'disabled') localProviders[1].routing.pi!.disabled = true;
    if (piRoute === 'missing') delete localProviders[1].routing.pi;
    const memory = stored ? { kind: 'builtin', vendor: 'pi', model: stored, providerId: 'source-pi', effort } : null;
    const getWorkdirModelChoice = vi.fn(() => memory);
    const setWorkdirModelChoice = vi.fn();
    const createSession = vi.fn(async () => ({ id: 'new-session' }));
    const setSessionRuntime = vi.fn();
    const pendingWorkdirRestoreRef = { current: null };
    if (restoring) {
      const prepare = callback<(req: object, flags: object) => void>('prepareWorkdirModelRestore', {
        ...workdirMemory, getWorkdirModelChoice, pendingWorkdirRestoreRef,
        getDataOwnerGeneration: () => ({ dataOwnerId: 'owner' }),
        workdirModelSelectabilityContext: { availableAgentsLoaded: false, availableVendors: new Set(['cc']), providers: localProviders },
        effectiveAgentDeviceId: null, isDeviceLinkDraft: false,
        clearPendingLocalWorkdirModelRestore: vi.fn(), setPendingWorkdirModelRestore: vi.fn(),
      });
      prepare({ deviceId: null, remoteHostId: restoring.host, workingDir: restoring.path },
        { deviceChanged: true, workingDirChanged: true });
      expect(pendingWorkdirRestoreRef.current).toMatchObject({ remoteHostId: restoring.host, choice: memory });
    }
    const add = callback<(target: RemoteProjectTarget) => Promise<void>>('handleRemoteProjectAdded', {
      pendingWorkdirRestoreRef,
      ...workdirMemory, normalizeDbAgentKind, dbToMakerAgentKind, getWorkdirModelChoice, setWorkdirModelChoice,
      loadSshSessionModelSelection, SshModelSelectionError, workdirBuiltinSshModelPreference,
      resolveBuiltinVendorPermissionMode: taskDraft.resolveBuiltinVendorPermissionMode,
      draft: { vendor: restored ? 'pi' : 'cc', workingDir: '/work' }, draftModelChosenByUser: true,
      activeRestoredWorkdir: restored ? { builtin: memory } : null,
      effectiveRemoteHostId: currentHost, effectiveWorkingDir: '/work', effectiveAgentDeviceId: null,
      workdirModelSelectabilityContext: {
        availableVendors: new Set(['cc', 'pi']), availableAgentsLoaded: loaded, providers: localProviders,
      },
      localProviders, localProvidersLoading: false, localProvidersLoadFailed: loadFailed,
      capabilityAgentKind: restored ? 'pi' : 'claude-code', draftInitialModel: restored ? stored : 'draft-model',
      chatInitialProviderId: restored ? 'source-pi' : 'source-cc',
      draftInitialEffort: restored ? effort : 'low', effectiveFastMode: false, getProviderModelEffort: () => preset,
      getDataOwnerGeneration: () => ({ dataOwnerId: 'owner' }), isDataOwnerGenerationCurrent: () => true,
      isDeviceLinkDraft: fromDevice, usesDeviceCatalog: fromDevice,
      retryAvailableAgents, retrySshLocalAgents,
      sshLocalVendors: new Set(['cc']), sshLocalAgentsLoaded: loaded, getComposerDraft: () => null, NEW_MAKER_DRAFT_KEY: 'new',
      chatInitialPermissionMode: 'acceptEdits', effectivePlanMode: false, effectiveCollab: { enabled: false },
      createSession, rememberCreatedTaskWorkspace: vi.fn(), carryDraftFavoriteAnchorToSession: vi.fn(),
      makerChatStore: { setSessionRuntime }, setAlternateModel: vi.fn(), resetDraftWorkspaceAfterSend: vi.fn(),
      navigate: vi.fn(), log: { error: vi.fn() },
    });
    return {
      add: () => add({ kind: 'ssh', hostId: 'target-host', path: '/work' }),
      createSession, setSessionRuntime, setWorkdirModelChoice,
    };
  }

  it.each([
    { currentHost: null, stored: 'remote-model', expected: 'pi' },
    { currentHost: 'other-host', stored: 'remote-model', expected: 'pi' },
    { currentHost: 'target-host', stored: 'remote-model', expected: 'cc' },
    { currentHost: null, stored: 'retired-model', expected: 'cc' },
    { currentHost: null, stored: null, expected: 'cc' },
  ] as const)('adds an SSH project from $currentHost with $stored without saving automatic defaults', async ({
    currentHost, stored, expected,
  }) => {
    const { add, createSession, setSessionRuntime, setWorkdirModelChoice } = sshProject({ currentHost, stored });
    await add();
    expect(createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      remoteHostId: 'target-host', workingDir: '/work', agentKind: expected,
      model: expected === 'pi' ? 'remote-model' : 'draft-model',
      providerId: expected === 'pi' ? 'source-pi' : 'source-cc',
      permissionMode: expected === 'pi' ? 'ask' : 'acceptEdits',
    }));
    expect(setSessionRuntime).toHaveBeenCalledWith('new-session', expect.objectContaining({
      remoteHostId: 'target-host', agentKind: dbToMakerAgentKind(expected),
    }));
    expect(setWorkdirModelChoice).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'missing'] as const)('keeps the current SSH engine when the saved Pi route is %s', async (piRoute) => {
    const h = sshProject({ piRoute });
    await h.add();
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      remoteHostId: 'target-host', agentKind: 'cc', providerId: 'source-cc', model: 'draft-model',
    }));
    expect(h.setSessionRuntime).toHaveBeenCalledWith('new-session', expect.objectContaining({
      remoteHostId: 'target-host', agentKind: 'claude-code',
    }));
    expect(h.setWorkdirModelChoice).not.toHaveBeenCalled();
  });

  it('keeps direct SSH creation pending while the remembered engine roster loads and retries with Pi', async () => {
    const loading = sshProject({ loaded: false });
    await expect(loading.add()).rejects.toMatchObject({ reason: 'catalog-loading' });
    expect(loading.createSession).not.toHaveBeenCalled();
    expect(loading.setSessionRuntime).not.toHaveBeenCalled();
    expect(loading.setWorkdirModelChoice).not.toHaveBeenCalled();
    const ready = sshProject({});
    await ready.add();
    expect(ready.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentKind: 'pi', model: 'remote-model',
    }));
  });

  it.each([false, true])('retries only the failed local SSH roster when using a device catalog is %s', async (fromDevice) => {
    const retryAvailableAgents = vi.fn();
    const retrySshLocalAgents = vi.fn();
    const h = sshProject({ loaded: false, fromDevice, retryAvailableAgents, retrySshLocalAgents });
    await expect(h.add()).rejects.toMatchObject({ reason: 'catalog-error' });
    expect(retryAvailableAgents).toHaveBeenCalledTimes(fromDevice ? 0 : 1);
    expect(retrySshLocalAgents).toHaveBeenCalledTimes(fromDevice ? 1 : 0);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.setSessionRuntime).not.toHaveBeenCalled();
    expect(h.setWorkdirModelChoice).not.toHaveBeenCalled();
  });

  it('keeps a pending SSH-local lookup separate from a failed device lookup', async () => {
    const retryAvailableAgents = vi.fn();
    const h = sshProject({ loaded: false, fromDevice: true, retryAvailableAgents });
    await expect(h.add()).rejects.toMatchObject({ reason: 'catalog-loading' });
    expect(retryAvailableAgents).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('retains provider failure while checking an unresolved SSH engine roster', async () => {
    const h = sshProject({ loaded: false, loadFailed: true });
    await expect(h.add()).rejects.toMatchObject({ reason: 'catalog-error' });
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('waits for the SSH project restore instead of reusing a manual model from the previous project', async () => {
    const target = { currentHost: 'target-host', restoring: { host: 'target-host', path: '/work/' } };
    const loading = sshProject({ ...target, loaded: false });
    await expect(loading.add()).rejects.toMatchObject({ reason: 'catalog-loading' });
    expect(loading.createSession).not.toHaveBeenCalled();
    expect(loading.setSessionRuntime).not.toHaveBeenCalled();
    expect(loading.setWorkdirModelChoice).not.toHaveBeenCalled();
    const ready = sshProject(target);
    await ready.add();
    expect(ready.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      remoteHostId: 'target-host', workingDir: '/work', agentKind: 'pi', model: 'remote-model',
    }));
  });

  it.each([
    { host: 'other-host', path: '/work' },
    { host: 'target-host', path: '/other' },
  ])('ignores a pending restore for a different SSH project at $host:$path', async (restoring) => {
    const h = sshProject({ currentHost: 'target-host', loaded: false, restoring });
    await h.add();
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentKind: 'cc' }));
  });

  it.each([
    { effort: 'high', preset: 'low', expected: 'high' },
    { effort: 'low', preset: 'high', expected: 'low' },
    { effort: undefined, preset: 'low', expected: 'low' },
  ] as const)('keeps the restored SSH project effort $effort on retry over preset $preset', async (choice) => {
    const h = sshProject({ ...choice, currentHost: 'target-host', restored: true });
    await h.add();
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      remoteHostId: 'target-host', workingDir: '/work', agentKind: 'pi', model: 'remote-model',
      providerId: 'source-pi', effort: choice.expected,
    }));
    expect(h.setWorkdirModelChoice).not.toHaveBeenCalled();
  });

  it('can create with the current manual SSH choice while the saved engine roster loads', async () => {
    const h = sshProject({ currentHost: 'target-host', loaded: false });
    await h.add();
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentKind: 'cc' }));
  });

  it('checks the local engine roster for direct SSH creation from Device Link', async () => {
    const h = sshProject({ fromDevice: true });
    await h.add();
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentKind: 'cc', model: 'draft-model',
    }));
  });

  it.each([
    { effort: 'high', preset: 'low', expected: 'high' },
    { effort: 'low', preset: 'high', expected: 'low' },
    { effort: undefined, preset: 'low', expected: 'low' },
  ] as const)('creates SSH tasks with project effort $effort and model preset $preset', async ({
    effort, preset, expected,
  }) => {
    const h = sshProject({ effort, preset });
    await h.add();
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentKind: 'pi', model: 'remote-model', effort: expected,
    }));
  });

  it.each([false, true])('seeds the new task device using its source-level efforts (previous separate Agent: %s)', async (separateAgent) => {
    const h = harness({ separateAgent, previous: selection('low') });
    await h.add();
    expect(h.current()).toEqual(selection('medium'));
    expect(h.dlSeedKeyRef.current).toBe('target-device:pi');
    expect(h.patchDraft).toHaveBeenCalledWith(expect.objectContaining({ deviceLinkDeviceId: 'target-device' }));
  });

  it.each([false, true])('clears effort when the target source explicitly has no efforts (same device: %s)', async (sameDevice) => {
    const h = harness({ sameDevice, previous: selection('low'), targetEfforts: [] });
    await h.add();
    expect(h.current()).toEqual(selection(null));
  });

  it('recalibrates a preserved empty selection when the same source gains effort levels', async () => {
    const h = harness({ sameDevice: true, previous: selection(null) });
    await h.add();
    expect(h.current()).toEqual(selection('high'));
  });

  it('seeds from the fresh catalog when the same device has no prior selection', async () => {
    const h = harness({ sameDevice: true });
    await h.add();
    expect(h.current()).toEqual(selection('medium'));
  });

  it('does not overwrite a separate Agent selection when refreshing the same task device', async () => {
    const previous = selection('low');
    const h = harness({ sameDevice: true, separateAgent: true, previous });
    await h.add();
    expect(h.current()).toBe(previous);
    expect(h.setRemoteDraftState).toHaveBeenCalledWith({ status: 'ready', value: h.defaults });
  });

  it('leaves the current draft intact if the target provider response is malformed', async () => {
    const previous = selection('low');
    const h = harness({ previous });
    h.invoke.mockImplementation(async (_device, channel) => channel === 'maker:provider:list' ? null : {});
    await expect(h.add()).rejects.toThrow('Invalid provider list response');
    expect(h.current()).toBe(previous);
    expect(h.patchDraft).not.toHaveBeenCalled();
    expect(h.setRemoteDraftState).not.toHaveBeenCalled();
  });
});
