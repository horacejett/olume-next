import type { SetupActionScope } from './setupMigrationActionsCore.js';
import type { LockedPublication } from '../maker-host/override-settings-file.js';
import { randomUUID } from 'node:crypto';

import {
  SETUP_SNAPSHOT_VERSION,
  parseSetupSnapshot,
  parseSetupSnapshotRequest,
  setupSnapshotCapsVersion,
  type InvokeResultPayload,
  type SetupSnapshot,
  type SetupSnapshotCaps,
  type SetupSnapshotPlugin,
  type SetupSnapshotRequest,
} from '@cindy/device-link';

import type {
  SetupMigrationApplyResponse,
  SetupMigrationChecklistItem,
  SetupMigrationDismissRequest,
  SetupMigrationFirstRunGuide,
  SetupMigrationFirstRunGuideOptions,
  SetupMigrationPlan,
  SetupMigrationPreviewSummary,
  SetupMigrationSource,
  SetupMigrationState,
} from '../../shared/setupMigration.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import {
  buildSetupPlan,
  type SetupPlanInputs,
  type TargetCatalogFact,
  type TargetGhostFact,
} from './plan.js';
import type { SetupSettingsGroup } from './settingsGroups.js';
import { collectSetupSnapshot, type SetupSnapshotSourceDeps } from './snapshot.js';
import type { SetupPreviewSkill, TargetSkillFact } from './setupLocalSkillPortsCore.js';

const SNAPSHOT_CACHE_TTL_MS = 60_000;
const MAX_CACHED_SNAPSHOTS = 3;
const MAX_FIRST_SIGN_IN_SOURCES = 3;

export interface SetupDeviceFact {
  deviceId: string;
  name: string;
  platform: string;
  online: boolean;
  remoteControlEnabled: boolean;
  controlEnabled: boolean;
  isSelf: boolean;
  lastSeenAt: string | null;
}

export interface PersistedSetupMigrationState {
  lastRun: {
    sourceDeviceId?: string; sourceName: string; finishedAt: number; checklist: SetupMigrationChecklistItem[];
    applyReceipt?: string;
  } | null;
  suggestionDismissed: boolean;
  pendingMigrationOffer?: boolean;
}

export interface SetupMigrationServiceDeps {
  platform: string;
  now(): number;
  ownerKey(): string | null;
  listDevices(): Promise<SetupDeviceFact[]>;
  invokeRemote(deviceId: string, request: SetupSnapshotRequest): Promise<unknown>;
  targetGhosts(): TargetGhostFact[];
  catalog(plugins: SetupSnapshotPlugin[]): Promise<Map<string, TargetCatalogFact>>;
  marketNames(): Promise<Set<string>>;
  localSkills(wanted?: readonly SetupPreviewSkill[]): Promise<Map<string, TargetSkillFact>>;
  mcpIds(): Promise<Set<string>>;
  providerIds(): Promise<Set<string>>;
  builtinTools(): Promise<Map<string, { enabled: boolean; userSet: boolean }>>;
  access(): { remoteControlEnabled: boolean; keepAwake: boolean };
  builtinKeys(): ReadonlySet<string>;
  pluginSecretsComplete?(): ReadonlySet<string>;
  sshHostIds(): Promise<Set<string>>;
  connectedBuiltinOAuthIds?(): Promise<Set<string>>;
  settingsGroups: readonly SetupSettingsGroup[];
  readState(): PersistedSetupMigrationState;
  updateState?(edit: (current: PersistedSetupMigrationState) => PersistedSetupMigrationState | null,
    check: () => void, publishLocked?: LockedPublication): Promise<unknown>;
  writeState(next: PersistedSetupMigrationState): Promise<void>;
  checklistItemDone(item: SetupMigrationChecklistItem): boolean | null | Promise<boolean | null>;
  createChecklistDoneChecker?(): (item: SetupMigrationChecklistItem) => boolean | null | Promise<boolean | null>;
  looksNew(): Promise<boolean>;
  legacyMigrated(): boolean;
  source: SetupSnapshotSourceDeps;
}

export function isSetupMigrationSourceCandidate(device: SetupDeviceFact): boolean {
  return !device.isSelf && !isMobilePlatform(device.platform);
}

function isMobilePlatform(platform: string): boolean {
  return platform === 'ios' || platform === 'android';
}

export function isSetupSnapshotWorthMigrating(snapshot: SetupSnapshot): boolean {
  return (
    snapshot.plugins.some((plugin) => plugin.source === 'market' || plugin.source === 'custom-market')
    || snapshot.skills.length > 0
    || snapshot.providers.length > 0
    || (snapshot.hints.builtinOAuthProviders?.length ?? 0) > 0
    || snapshot.mcpServers.length > 0
    || snapshot.sshHosts.length > 0
    || snapshot.hints.builtinKeys.length > 0
    || snapshot.hints.imChannels.length > 0
  );
}

function summarizeSnapshot(source: SetupMigrationSource, snapshot: SetupSnapshot): SetupMigrationPreviewSummary {
  return {
    deviceId: source.deviceId,
    name: source.name,
    platform: source.platform,
    plugins: snapshot.plugins.filter((plugin) => plugin.source === 'market' || plugin.source === 'custom-market').length,
    skills: snapshot.skills.length,
    providers: snapshot.providers.length + (snapshot.hints.builtinOAuthProviders?.length ?? 0),
    mcpServers: snapshot.mcpServers.length,
    sshHosts: snapshot.sshHosts.length,
    settings: snapshot.settings.length,
  };
}

function toSource(device: SetupDeviceFact): SetupMigrationSource {
  const unavailable = !device.online
    ? 'offline'
    : !device.remoteControlEnabled
      ? 'remote-control-off'
      : !device.controlEnabled
        ? 'control-disabled'
        : undefined;
  return {
    deviceId: device.deviceId,
    name: device.name,
    platform: device.platform,
    online: device.online,
    lastSeenAt: device.lastSeenAt,
    ...(unavailable ? { unavailable } : {}),
  };
}

function setupError(code: Parameters<typeof createIpcError>[0], message: string): never {
  throw createIpcError(code, message);
}

export function unwrapSetupSnapshotReply(reply: InvokeResultPayload): unknown {
  if (reply.ok) return reply.result;
  const { code, message } = reply.error;
  if (code === 'IPC_ERROR' && message.startsWith('[SETUP_SOURCE_UNAVAILABLE]')) {
    setupError('SETUP_SOURCE_UNAVAILABLE', '无法读取来源电脑的设置。');
  }
  throw Object.assign(new Error('暂时无法读取设置。'), { code });
}

function snapshotReadError(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case 'CHANNEL_NOT_ALLOWED':
    case 'UNSUPPORTED_CAPABILITY':
      setupError('SETUP_SOURCE_OUTDATED', '请更新另一台电脑上的 OLUME。');
    case 'SETUP_LOCAL_CONNECTION_UNAVAILABLE':
      setupError(code, '本机连接失败，请稍后重试。');
    case 'DEVICE_OFFLINE':
    case 'INVOKE_TIMEOUT':
    case 'REMOTE_DISABLED':
    case 'ACCESS_REVOKED':
    case 'SETUP_SOURCE_UNAVAILABLE':
      setupError('SETUP_SOURCE_UNAVAILABLE', '无法读取另一台电脑的设置。');
    default:
      setupError('SETUP_READ_FAILED', '设置读取失败，请重试。');
  }
}

type Reader = Pick<SetupMigrationServiceDeps, 'now' | 'ownerKey' | 'listDevices' | 'invokeRemote'
  | 'readState' | 'legacyMigrated' | 'looksNew'> & (
    Pick<SetupMigrationServiceDeps, 'updateState' | 'writeState'> |
    Required<Pick<SetupMigrationServiceDeps, 'updateState'>>
  );

export function createSetupMigrationReader(deps: Reader) {
  const snapshotCache = new Map<string, { owner: string; snapshot: SetupSnapshot; expiresAt: number }>();

  const requireOwner = (): string => {
    const owner = deps.ownerKey();
    if (!owner) setupError('PRECONDITION_FAILED', '请先登录 OLUME。');
    return owner;
  };

  function requireCurrent(owner: string, check?: () => void) {
    check?.();
    if (deps.ownerKey() !== owner) setupError('SETUP_PLAN_EXPIRED', '登录账号已切换，请重新读取设置。');
  }
  async function updateState(edit: (state: PersistedSetupMigrationState) => PersistedSetupMigrationState | null, check: () => void) {
    check();
    if (deps.updateState) await deps.updateState(edit, check);
    else {
      const next = edit(deps.readState());
      if (next && 'writeState' in deps) await deps.writeState(next);
    }
  }

  const cacheSnapshot = (deviceId: string, owner: string, snapshot: SetupSnapshot) => {
    const now = deps.now();
    for (const [id, entry] of snapshotCache) {
      if (entry.expiresAt <= now || entry.owner !== owner) snapshotCache.delete(id);
    }
    snapshotCache.set(deviceId, { owner, snapshot, expiresAt: now + SNAPSHOT_CACHE_TTL_MS });
    while (snapshotCache.size > MAX_CACHED_SNAPSHOTS) {
      const oldest = snapshotCache.keys().next().value;
      if (oldest === undefined) break;
      snapshotCache.delete(oldest);
    }
  };

  const consumeCachedSnapshot = (deviceId: string, owner: string): SetupSnapshot | null => {
    const entry = snapshotCache.get(deviceId);
    snapshotCache.delete(deviceId);
    if (!entry || entry.owner !== owner || entry.expiresAt <= deps.now()) return null;
    return entry.snapshot;
  };

  async function readSnapshot(deviceId: string, check?: () => void): Promise<SetupSnapshot> {
    check?.();
    let caps: unknown;
    try {
      caps = await deps.invokeRemote(deviceId, { action: 'caps' });
    } catch (error) {
      snapshotReadError(error);
    }
    check?.();
    if (setupSnapshotCapsVersion(caps) < SETUP_SNAPSHOT_VERSION) {
      setupError('SETUP_SOURCE_OUTDATED', '请更新另一台电脑上的 OLUME。');
    }
    let raw: unknown;
    try {
      raw = await deps.invokeRemote(deviceId, { action: 'snapshot' });
    } catch (error) {
      snapshotReadError(error);
    }
    check?.();
    try {
      return parseSetupSnapshot(raw);
    } catch {
      setupError('SETUP_SNAPSHOT_INVALID', '无法识别另一台电脑发来的设置。');
    }
  }

  async function sources(check?: () => void): Promise<SetupMigrationSource[]> {
    const owner = requireOwner();
    check?.();
    const devices = await deps.listDevices();
    requireCurrent(owner, check);
    return devices
      .filter(isSetupMigrationSourceCandidate)
      .map(toSource)
      .sort((a, b) => {
        if (!a.unavailable !== !b.unavailable) return a.unavailable ? 1 : -1;
        return (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '');
      });
  }

  async function readPreview(deviceId: string, options?: { forceRefresh?: boolean }, scope?: SetupActionScope) {
    const owner = requireOwner();
    scope?.assertCurrent();
    const device = (await deps.listDevices()).find(
      (candidate) => candidate.deviceId === deviceId && isSetupMigrationSourceCandidate(candidate),
    );
    const check = () => requireCurrent(owner, scope?.assertCurrent);
    check();
    if (!device) setupError('NOT_FOUND', '当前账号下找不到这台电脑。');
    if (toSource(device).unavailable) {
      setupError('SETUP_SOURCE_UNAVAILABLE', '暂时无法从这台电脑迁移设置。');
    }
    if (options?.forceRefresh) snapshotCache.delete(deviceId);
    const cached = options?.forceRefresh ? null : consumeCachedSnapshot(deviceId, owner);
    const snapshot = cached ?? (await readSnapshot(deviceId, check));
    check();
    return { device, snapshot, owner };
  }

  async function probeOtherComputers(owner: string, check?: () => void): Promise<{
    allSources: SetupMigrationSource[];
    retrySources: SetupMigrationSource[];
    recommended: SetupMigrationPreviewSummary | null;
  }> {
    let allSources: SetupMigrationSource[] = [];
    const retrySources: SetupMigrationSource[] = [];
    try {
      allSources = await sources(check);
      const readableAll = allSources.filter((source) => !source.unavailable);
      const readableToProbe = readableAll.slice(0, MAX_FIRST_SIGN_IN_SOURCES);
      for (const source of allSources) {
        if (source.unavailable) retrySources.push(source);
      }
      retrySources.push(...readableAll.slice(MAX_FIRST_SIGN_IN_SOURCES));
      for (const source of readableToProbe) {
        let snapshot: SetupSnapshot;
        try {
          snapshot = await readSnapshot(source.deviceId, check);
          check?.();
        } catch (error) {
          check?.();
          const code = (error as { code?: unknown } | null)?.code;
          retrySources.push(code === 'SETUP_SOURCE_UNAVAILABLE' ? { ...source, unavailable: 'offline' } : source);
          continue;
        }
        if (deps.ownerKey() !== owner) return { allSources: [], retrySources: [], recommended: null };
        cacheSnapshot(source.deviceId, owner, snapshot);
        if (isSetupSnapshotWorthMigrating(snapshot)) {
          return { allSources, retrySources, recommended: summarizeSnapshot(source, snapshot) };
        }
      }
    } catch {
    }
    return { allSources, retrySources, recommended: null };
  }

  async function decideFirstRunGuide(options?: SetupMigrationFirstRunGuideOptions, scope?: SetupActionScope, committed?: () => void): Promise<SetupMigrationFirstRunGuide> {
    const hidden: SetupMigrationFirstRunGuide = { show: false, migration: false, legacyMigrated: false };
    const owner = deps.ownerKey();
    if (!owner) return hidden;
    const persisted = deps.readState();
    const revision = dismissRevision;
    const check = () => {
      requireCurrent(owner, scope?.assertCurrent);
      if (revision !== dismissRevision) setupError('SETUP_PLAN_EXPIRED', '迁移向导已关闭。');
    };
    const record = async (patch: Partial<PersistedSetupMigrationState>) => {
      let written = false;
      await updateState(current => {
        if (JSON.stringify(current) !== JSON.stringify(persisted)) setupError('SETUP_PLAN_EXPIRED', '迁移设置已更新，请重新打开向导。');
        written = true;
        return { ...current, ...patch };
      }, check);
      if (written) committed?.();
    };

    if (options?.recheck) {
      const { allSources, retrySources, recommended } = await probeOtherComputers(owner, check);
      check();
      if (deps.ownerKey() !== owner) return hidden;
      const migration = recommended !== null;
      const hasRetrySources = retrySources.length > 0;
      const hasOtherDesktops = migration || hasRetrySources;
      const reportedDesktops = migration ? allSources : retrySources;
      return {
        show: true,
        migration,
        legacyMigrated: deps.legacyMigrated(),
        hasOtherDesktops,
        ...(reportedDesktops.length > 0 ? { otherDesktops: reportedDesktops } : {}),
        recommendedSource: recommended,
      };
    }

    if (options?.pendingOnly) {
      if (!persisted.pendingMigrationOffer || persisted.lastRun) return hidden;
      if (!(await deps.looksNew())) {
        if (deps.ownerKey() === owner) {
          await record({ pendingMigrationOffer: false });
        }
        return hidden;
      }
      const { allSources, retrySources, recommended } = await probeOtherComputers(owner, check);
      check();
      if (deps.ownerKey() !== owner) return hidden;
      if (!recommended) {
        if (allSources.length > 0 && retrySources.length === 0) {
          await record({ pendingMigrationOffer: false });
        }
        return hidden;
      }
      return {
        show: true,
        migration: true,
        legacyMigrated: false,
        hasOtherDesktops: true,
        recommendedSource: recommended,
        otherDesktops: allSources,
      };
    }

    if (persisted.lastRun || persisted.suggestionDismissed) return hidden;
    const legacyMigrated = deps.legacyMigrated();
    if (!legacyMigrated && !(await deps.looksNew())) return hidden;
    const { allSources, retrySources, recommended } = await probeOtherComputers(owner, check);
      check();
    if (deps.ownerKey() !== owner) return hidden;
    const migration = recommended !== null;
    const hasRetrySources = retrySources.length > 0;
    const hasOtherDesktops = migration || hasRetrySources;
    const reportedDesktops = migration ? allSources : retrySources;
    await record({
      suggestionDismissed: true,
      pendingMigrationOffer: !migration && hasRetrySources,
    });
    return {
      show: true,
      migration,
      legacyMigrated,
      ...(hasOtherDesktops ? { hasOtherDesktops: true, otherDesktops: reportedDesktops } : {}),
      ...(recommended ? { recommendedSource: recommended } : {}),
    };
  }

  let dismissRevision = 0;
  const standalone = {};
  const firstRuns = new WeakMap<object, {
    key: string; committed: boolean; answer: Promise<SetupMigrationFirstRunGuide>;
  }>();

  function firstRunGuide(options?: SetupMigrationFirstRunGuideOptions, scope?: SetupActionScope, committed?: () => void): Promise<SetupMigrationFirstRunGuide> {
    const hidden = () => ({ show: false, migration: false, legacyMigrated: false });
    if (options?.recheck || options?.pendingOnly) return decideFirstRunGuide(options, scope, committed).catch(hidden);
    const document = scope?.document ?? standalone;
    const key = JSON.stringify([deps.ownerKey(), scope?.generation, dismissRevision]);
    let flight = firstRuns.get(document);
    if (!flight || flight.key !== key) {
      const fresh = { key, committed: false, answer: Promise.resolve<SetupMigrationFirstRunGuide>(hidden()) };
      fresh.answer = decideFirstRunGuide(undefined, scope, () => { fresh.committed = true; }).catch(hidden).finally(() => {
        if (firstRuns.get(document) === fresh) firstRuns.delete(document);
      });
      firstRuns.set(document, fresh);
      flight = fresh;
    }
    const selected = flight;
    return selected.answer.then(answer => { if (selected.committed) committed?.(); return answer; });
  }

  return { firstRunGuide, sources, readPreview, requireOwner, requireCurrent, updateState,
    invalidateGuide() { dismissRevision++; } };
}

export function mergeSetupChecklist(
  current: PersistedSetupMigrationState | null,
  sourceDeviceId: string,
  result: Pick<SetupMigrationApplyResponse, 'checklist' | 'results'>,
): SetupMigrationChecklistItem[] {
    const priorChecklist =
      current?.lastRun?.sourceDeviceId === sourceDeviceId
        ? current.lastRun.checklist
        : [];
    const succeededKeys = new Set(
      result.results.filter((entry) => entry.outcome === 'done').map((entry) => entry.key),
    );
    const mergedInput: SetupMigrationChecklistItem[] = [];
    const seenIds = new Set<string>();
    for (const item of result.checklist) {
      const prior = priorChecklist.find((candidate) => candidate.id === item.id);
      mergedInput.push(prior?.done && !item.done && !item.sshAddedUnverified ? { ...item, done: true } : item);
      seenIds.add(item.id);
    }
    for (const prior of priorChecklist) {
      if (seenIds.has(prior.id)) continue;
      if (prior.kind === 'ssh-host' && prior.ref && succeededKeys.has(`ssh:${prior.ref}`)) continue;
      if (prior.kind === 'skill-manual' && prior.ref && succeededKeys.has(`skill:${prior.ref}`)) continue;
      mergedInput.push(prior);
      seenIds.add(prior.id);
    }
  return mergedInput;
}

export function createSetupMigrationService(deps: SetupMigrationServiceDeps) {
  const { firstRunGuide, sources, readPreview, requireOwner, requireCurrent, updateState, invalidateGuide } =
    createSetupMigrationReader(deps);

  async function preview(
    deviceId: string,
    senderId: number,
    options?: { forceRefresh?: boolean },
    scope?: SetupActionScope,
  ): Promise<SetupMigrationPlan> {
    if (scope && scope.senderId !== senderId) setupError('SETUP_PLAN_EXPIRED', '请在原窗口重新读取设置。');
    const { device, snapshot, owner } = await readPreview(deviceId, options, scope);
    return buildPreview(device, snapshot, owner, senderId, scope);
  }

  async function buildPreview(device: Pick<SetupDeviceFact, 'deviceId' | 'name'>, snapshot: SetupSnapshot,
    owner: string, senderId: number, scope?: SetupActionScope,
    targetSkills?: SetupPlanInputs['localSkills']) {
    const check = () => requireCurrent(owner, scope?.assertCurrent);
    check();
    if (scope && scope.senderId !== senderId) setupError('SETUP_PLAN_EXPIRED', '请在原窗口重新读取设置。');
    const { deviceId } = device;
    const installable = snapshot.plugins.filter((plugin) => plugin.pluginId !== null);
    const [catalog, marketNames, localSkills, mcpIds, providerIds, builtinTools, sshHostIds, connectedBuiltinOAuthIds] = await Promise.all([
      deps.catalog(installable).catch(() => new Map<string, TargetCatalogFact>()),
      deps.marketNames().catch(() => new Set<string>()),
      targetSkills === undefined ? deps.localSkills(snapshot.skills).catch(() => null) : targetSkills,
      deps.mcpIds().catch(() => null),
      deps.providerIds().catch(() => null),
      deps.builtinTools().catch(() => new Map<string, { enabled: boolean; userSet: boolean }>()),
      snapshot.sshHosts.length > 0
        ? deps.sshHostIds().catch(() => new Set(snapshot.sshHosts.map((host) => host.id)))
        : Promise.resolve(new Set<string>()),
      deps.connectedBuiltinOAuthIds?.().catch(() => new Set<string>()) ?? Promise.resolve(new Set<string>()),
    ]);
    check();
    let builtinKeys: ReadonlySet<string>;
    try {
      builtinKeys = deps.builtinKeys();
    } catch {
      builtinKeys = new Set(snapshot.hints.builtinKeys);
    }
    let pluginSecretsComplete: ReadonlySet<string>;
    try {
      pluginSecretsComplete = deps.pluginSecretsComplete?.() ?? new Set<string>();
    } catch {
      pluginSecretsComplete = new Set<string>();
    }
    if (deps.ownerKey() !== owner) setupError('SETUP_PLAN_EXPIRED', '登录账号已切换，请重新读取设置。');
    const settings = deps.settingsGroups.map((group) => {
      check();
      let customized: Record<string, unknown> | null;
      try {
        customized = group.settings.readCustomized();
      } catch {
        customized = null;
      }
      return { id: group.id, platforms: group.platforms, samePlatformOnly: group.samePlatformOnly, customized };
    });
    const planId = randomUUID();
    const plan = buildSetupPlan({
      planId,
      now: deps.now(),
      platform: deps.platform,
      source: { deviceId, name: device.name },
      snapshot,
      ghosts: deps.targetGhosts(),
      catalog,
      marketNames,
      localSkills,
      settings,
      mcpIds,
      providerIds,
      builtinTools,
      access: deps.access(),
      builtinKeys,
      pluginSecretsComplete,
      sshHostIds,
      connectedBuiltinOAuthIds,
    });
    check();
    return plan;
  }

  async function evaluateChecklist(
    items: readonly SetupMigrationChecklistItem[],
  ): Promise<SetupMigrationChecklistItem[]> {
    if (items.length === 0 || items.every((item) => item.done)) return [...items];
    const check = deps.createChecklistDoneChecker?.() ?? deps.checklistItemDone;
    return Promise.all(
      items.map(async (item) => {
        if (item.done) return item;
        try {
          return (await check(item)) === true ? { ...item, done: true } : item;
        } catch {
          return item;
        }
      }),
    );
  }

  async function state(): Promise<SetupMigrationState> {
    const owner = deps.ownerKey();
    if (!owner) return { lastRun: null };
    const persisted = deps.readState();
    const lastRun = persisted.lastRun
      ? {
          sourceName: persisted.lastRun.sourceName,
          finishedAt: persisted.lastRun.finishedAt,
          checklist: await evaluateChecklist(persisted.lastRun.checklist),
        }
      : null;
    requireCurrent(owner);
    return {
      lastRun,
      ...(persisted.pendingMigrationOffer === true && !lastRun ? { pendingMigrationOffer: true } : {}),
    };
  }

  async function dismiss(request: SetupMigrationDismissRequest, scope?: SetupActionScope): Promise<SetupMigrationState> {
    const owner = requireOwner();
    const check = () => requireCurrent(owner, scope?.assertCurrent);
    check();
    invalidateGuide();
    await updateState(current => {
      if (request.kind === 'pending-offer') return { ...current, pendingMigrationOffer: false };
      if (request.kind === 'checklist') return { ...current, lastRun: null, suggestionDismissed: true, pendingMigrationOffer: false };
      if (!current.lastRun) return null;
      return { ...current, lastRun: { ...current.lastRun, checklist: current.lastRun.checklist.map(item =>
        item.id === request.id ? { ...item, done: true } : item) } };
    }, check);
    requireCurrent(owner, scope?.assertDelivery);
    const result = await state();
    requireCurrent(owner, scope?.assertDelivery);
    return result;
  }

  async function handleRemote(raw: unknown): Promise<SetupSnapshotCaps | SetupSnapshot> {
    const request = parseSetupSnapshotRequest(raw);
    if (request.action === 'caps') return { setupSnapshot: SETUP_SNAPSHOT_VERSION };
    const owner = requireOwner();
    const snapshot = await collectSetupSnapshot(deps.source, () => requireCurrent(owner));
    requireCurrent(owner);
    return snapshot;
  }

  return { buildPreview, legacyMigrated: deps.legacyMigrated, looksNew: deps.looksNew,
    sources, preview, refreshChecklist: evaluateChecklist, state, dismiss, firstRunGuide, handleRemote };
}

export type SetupMigrationService = ReturnType<typeof createSetupMigrationService>;
