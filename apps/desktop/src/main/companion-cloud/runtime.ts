/**
 * Background sync and home changes owned by one Chat Server instance (one account +
 * endpoint). Started only when the server announces companion homes; background
 * failures are logged and retried, never surfaced to chat.
 */
import type {
  CompanionCindyCopy,
  CompanionLocalOnly,
  CompanionMergeResult,
  CompanionTranscriptMessage,
  CompanionCloudActionResult,
  CompanionHomeChoices,
  CompanionSwitchOptions,
  CompanionTranscriptPage,
  CompanionTransferTarget,
} from '../../shared/companionCloud.js';
import type { DeviceLinkDeviceView } from '../../shared/deviceLinkIpc.js';
import { isMobilePlatform } from '@cindy/maker-shared/device-list';
import type { CompanionHomeRegistry } from './homes.js';
import { materializeCompanion, rebuildPending, type CompanionHistoryAttachment, type CompanionMaterializeHost, type CompanionMaterializeResult, type CompanionRoomDownload } from './materialize.js';
import { createCompanionMirror, type CompanionMediaUpload, type CompanionMirrorCursor, type CompanionMirrorRow } from './mirror.js';
import type { CompanionCloudSyncSetting } from '../../shared/companionCloudSync.js';
import {
  createRoomScanFailureReporter, readAllRoomMessages, readCompanionRoomHistory, searchCompanionRooms,
  transcriptPageOf, type CompanionRoomHistoryResult, type CompanionRoomSearchFilter, type CompanionRoomSearchResult,
} from './room.js';
import { isCindyCompanion, mergeCompanionsInto, readProfileSnapshot } from './merge.js';
import { importCloudHistory } from './materialize.js';
import { COMPANION_INSTALL_KEY, deleteCompanion, readRetirementInstall, readCompanionDeletionMarker, validInstallId, type CompanionDeletionDisposition } from './retirement.js';
import type { CompanionBotState, CompanionCloudState } from './state.js';
import { chatRejection, errorCode, isUnreachable, type CompanionApi, type CompanionLog } from './types.js';
import { COMPANION_PROFILE_KEY, COMPANION_READ_INCOMPLETE, COMPANION_VALUE_TOO_LARGE, createCompanionUploader, isCompanionProfileSnapshot, type CompanionPreferenceValue } from './uploader.js';

/** Electron/database side of the feature, wired in register.ts. */
export interface CompanionCloudHost {
  homes: CompanionHomeRegistry;
  writeCloudSync?: (botId: string, enabled: boolean, at: number, assertCurrent: () => void) => Promise<void>;
  readCloudSync?: () => Promise<Map<string, CompanionCloudSyncSetting>>;
  /** 已核对云端处置，仅做保留预检，回调不能据此授权本机删除。 */
  onRetiredCopy?: (botId: string, disposition: CompanionDeletionDisposition, assertCurrent: () => void) => Promise<void>;
  openState: (endpoint: string, humanActorId: string, current: () => boolean) => CompanionCloudState;
  readValues: (botId: string) => Promise<CompanionPreferenceValue[]>;
  /** The companion's main task; null when it has none yet. Throws when it cannot be told (conflicting links). */
  canonicalSession: (botId: string) => Promise<string | null>;
  /** 仅记录迁出时还在生成的回复 ID，不读取或保存正文。 */
  pendingReplyClientId?: (sessionId: string) => string | undefined;
  rowsAfter: (sessionId: string, cursor: CompanionMirrorCursor, limit: number) => Promise<CompanionMirrorRow[]>;
  latestRows: (sessionId: string, limit: number, options?: { excludeClientIdPrefix?: string }) => Promise<CompanionMirrorRow[]>;
  /** Hand a room message to the companion's canonical Session as an ordinary user message. */
  deliverToCanonical: (botId: string, text: string, clientId: string) => Promise<{ ok: true } | { ok: false; errorCode: string }>;
  /** Local profile, memory, skill or canonical message change of a companion. */
  onLocalChange?: (listener: (botId: string) => void) => () => void;
  /** Local side of taking a companion over; absent disables take-over and auto-materialize. */
  materializer?: Omit<CompanionMaterializeHost, 'latestRows'>;
  /** The owner's devices from device-link. */
  listDevices?: () => Promise<DeviceLinkDeviceView[]>;
  /** Does that computer's Cindy support cloud companions (`maker:companion-cloud:caps`)? */
  probeCompanionCloud?: (deviceId: string) => Promise<boolean>;
  /**
   * Ask a companion's home on another computer (device-link): its cloud-companion version (0 when
   * it cannot be reached), the computers it can hand the companion to, and the hand-over itself.
   */
  homeLink?: {
    version: (deviceId: string) => Promise<number>;
    targets: (deviceId: string) => Promise<CompanionTransferTarget[]>;
    handOver: (deviceId: string, botId: string, targetDeviceId: string, options?: CompanionSwitchOptions) => Promise<CompanionCloudActionResult>;
    /** Ask the kept Cindy's home to merge the other copies into it. */
    merge?: (deviceId: string, keepBotId: string, fromBotIds: string[]) => Promise<CompanionMergeResult>;
    /** Ask a copy's home to send everything it has not sent yet (before a merge reads the cloud). */
    flush?: (deviceId: string, botId: string) => Promise<CompanionCloudActionResult>;
  };
  /** Stop every running or queued turn of the companion (its main task, group lanes, delegations). */
  stopBotTurns?: (botId: string) => Promise<void>;
  /** A turn is running (or queued) in any of the companion's tasks (main task, group lanes, delegations). */
  isBotBusy?: (botId: string) => Promise<boolean>;
  /** Random id of this Cindy installation (per userData); absent disables the install guard. */
  installationId?: () => string;
  /** Owner-scoped persisted shadow set (demotion survives restarts, an offline server and a disabled feature). */
  shadows?: { read: () => string[]; write: (ids: string[]) => void };
}

export interface CompanionCloudBot { botId: string; actorId: string; name: string }
/** Live actor record owned by chatServer.ts; home changes are written back in place. */
export interface CompanionRuntimeActor {
  id: string; kind: string; externalId: string; name: string; avatar?: string | null; homeDeviceId?: string | null;
  /** Retired in the cloud (deleted on its home); ignored everywhere. */
  disabled?: boolean;
  deleteDisposition?: CompanionDeletionDisposition | null;
}

export interface CompanionCloudRuntime {
  readonly state: CompanionCloudState;
  kickUploads: (botId?: string) => void;
  kickMirror: (botId?: string) => void;
  roomIdFor: (botId: string) => string | null;
  isDirectRoom: (roomId: string) => boolean;
  /** One full upload + mirror pass (tests and explicit refresh). */
  syncNow: () => Promise<void>;
  /** Demote local copies homed elsewhere and materialize companions handed to this computer. */
  reconcile: (localProfiles: Array<{ id: string; status: string }>) => void;
  takeOver: (botId: string) => Promise<CompanionCloudActionResult>;
  transfer: (botId: string, targetDeviceId: string, options?: CompanionSwitchOptions) => Promise<CompanionCloudActionResult>;
  transferTargets: () => Promise<CompanionTransferTarget[]>;
  /** Where the companion can move, seen from this computer (any computer, not only its home). */
  homeChoices: (botId: string) => Promise<CompanionHomeChoices>;
  /** Move the companion to `targetDeviceId` from any computer: hand over here, ask its home, or take over. */
  switchHome: (botId: string, targetDeviceId: string, options?: CompanionSwitchOptions) => Promise<CompanionCloudActionResult>;
  searchOtherRooms: (query: string, options: { teammateId?: string; excludeBotId?: string; filter?: CompanionRoomSearchFilter }) => Promise<CompanionRoomSearchResult>;
  searchOwnRoom: (botId: string, query: string, filter?: CompanionRoomSearchFilter) => Promise<CompanionRoomSearchResult | null>;
  readOwnRoomHistory: (botId: string, before?: string) => Promise<CompanionRoomHistoryResult | null>;
  isLocalOnly: (botId: string) => boolean;
  localOnly: () => CompanionLocalOnly[];
  setCloudSync: (botId: string, enabled: boolean) => Promise<CompanionCloudActionResult>;
  transcript: (botId: string, before?: string) => Promise<CompanionTranscriptPage>;
  /** The copies of Cindy in the cloud when there is more than one (otherwise empty). */
  cindyCopies: () => Promise<CompanionCindyCopy[]>;
  /** Merge the other copies into `keepBotId`, on its home (here, or asked over device-link). */
  mergeCindy: (keepBotId: string, fromBotIds: string[]) => Promise<CompanionMergeResult>;
  /** The same merge, asked by another computer: only when this computer runs the kept copy. */
  mergeCindyHere: (keepBotId: string, fromBotIds: string[]) => Promise<CompanionMergeResult>;
  /** Before a merge on another computer: send everything of a companion homed here to the server. */
  flushHere: (botId: string) => Promise<CompanionCloudActionResult>;
  /** One of the files in the companion's room, brought to this computer. */
  attachment: (botId: string, mediaId: string) => Promise<CompanionHistoryAttachment>;
  /** 本机删除后申请停用云端主体。重试沿用已确认的归属，冲突后停止。 */
  retire: (botId: string, options?: { keepLocalProject: boolean }) => Promise<void>;
  /** Demoted here, or homed on this device but owned by another Cindy installation. */
  isShadowed: (botId: string) => boolean;
  /** This installation is confirmed to run the companion (always true without an install guard). */
  installConfirmed: (botId: string, actorId?: string) => boolean;
  /** Every shadowed local companion id (persisted by the caller). */
  shadowIds: () => string[];
  dispose: () => void;
}

/**
 * Bot preference naming the installation (and its device) that runs the companion. Another
 * installation on the same device defers to it; a record from another device means the
 * companion was handed here.
 */
export { COMPANION_INSTALL_KEY };
const INSTALL_RECHECK_MS = 2 * 60_000;

let active: CompanionCloudRuntime | null = null;
/** The running sync of the current account, or null when the feature is off. */
export function activeCompanionCloud(): CompanionCloudRuntime | null { return active; }

type Only = Set<string> | null | undefined;
const union = (left: Only, right: Set<string> | null): Only =>
  left === null || right === null ? null : new Set([...(left ?? []), ...right]);

export { isUnreachable };

function actionFailure(error: unknown, fallback: 'FAILED' | 'OFFLINE' = 'FAILED'): CompanionCloudActionResult {
  const conflict = chatRejection(error, 409, 'HOME_DEVICE_CONFLICT');
  if (conflict) return { ok: false, code: 'HOME_CONFLICT', homeDeviceId: typeof conflict.homeDeviceId === 'string' ? conflict.homeDeviceId : null };
  return { ok: false, code: isUnreachable(error) ? 'OFFLINE' : fallback };
}

const AUTO_RETRY_MS = 60_000;
/** How long a whole room read serves "load older" in the cloud conversation view. */
const TRANSCRIPT_CACHE_MS = 5 * 60_000;
/** How long a companion's profile snapshot answers "is this a copy of Cindy". */
const PROFILE_CACHE_MS = 5 * 60_000;

/** Home versions that accept a hand-over request from another computer (device-link caps). */
const REMOTE_HAND_OVER_VERSION = 2;
/** How long a move waits for the companion to finish its turn (the device-link budget is larger). */
export const COMPANION_BUSY_WAIT_MS = 4 * 60_000;
/** After asking the turn to stop, how long it may take to settle. */
const COMPANION_STOP_SETTLE_MS = 30_000;
const BUSY_POLL_MS = 2_000;

/** The home has uploaded the profile snapshot a take-over builds the companion from. */
export function hasProfileSnapshot(rows: unknown): boolean {
  const row = (Array.isArray(rows) ? rows : []).find((candidate: { key?: unknown }) => candidate?.key === COMPANION_PROFILE_KEY) as { value?: unknown } | undefined;
  return isCompanionProfileSnapshot(row?.value);
}

/** Same computers Orca may run work on (orcaRemoteWorkers.isExecutionDeviceCandidate). */
export function isCompanionTransferTarget(device: DeviceLinkDeviceView): boolean {
  return device.online && device.remoteControlEnabled && device.controlEnabled && !device.isSelf && !isMobilePlatform(device.platform);
}

export function startCompanionCloud(input: {
  api: CompanionApi;
  host: CompanionCloudHost;
  endpoint: string;
  humanActorId: string;
  selfDeviceId?: string;
  current: () => boolean;
  /** 均由当前 /me 明确协商，主力归属本身不授予安装条件能力。 */
  installRetirement?: () => boolean;
  deleteDisposition?: () => boolean;
  /** Active local companions whose home is this computer (and not demoted). */
  bots: () => CompanionCloudBot[];
  /** A local companion the owner paused: not synced or moved, and a merge asks to resume it first. */
  paused?: (botId: string) => boolean;
  cloudSync?: {
    read(botId: string): CompanionCloudSyncSetting;
    set(botId: string, setting: CompanionCloudSyncSetting): void;
    offIds(): string[];
  };
  drainActorRegistration?: () => Promise<void>;
  hasLocalProfile?: (botId: string) => boolean;
  /** The account's actors as last read by register(). */
  actors?: () => CompanionRuntimeActor[];
  /** Re-read actors now (forced register). */
  refresh?: () => Promise<void>;
  /** Publish the registry snapshot after a local home change. */
  publish?: () => void;
  /** Publish the companions' actor name and avatar now (they sync outside the preferences). */
  syncProfile?: (botId: string) => Promise<void>;
  /** Room files (chatServerMedia): the mirror uploads the owner's attachments; readers download them. */
  media?: { upload: CompanionMediaUpload; download: CompanionRoomDownload };
  log?: CompanionLog;
  uploadIntervalMs?: number;
  mirrorIntervalMs?: number;
  /** Run a first pass shortly after start (default). Harnesses drive passes explicitly. */
  initialKick?: boolean;
}): CompanionCloudRuntime {
  const state = input.host.openState(input.endpoint, input.humanActorId, input.current);
  const uploader = createCompanionUploader({ api: input.api, state, readValues: input.host.readValues, log: input.log,
    beginSync: (botId, actorId) => syncFence(botId, actorId).assertCurrent,
    confirmHome: async (_botId, actorId) => {
      const actors = await input.api<CompanionRuntimeActor[]>('/actors');
      return actors.some(actor => actor.id === actorId && !actor.disabled && actor.homeDeviceId === input.selfDeviceId);
    },
    onLostHome: () => { void input.refresh?.().catch(() => undefined); },
  });
  // 迁出后停止排队中的上传，迟到的回执也不能推进镜像游标。
  function mirrorFor(assertCurrent: () => void) {
    const api: CompanionApi = async <T>(route: string, method?: string, data?: unknown, actorId?: string) => {
      assertCurrent();
      const value = await input.api<T>(route, method, data, actorId);
      assertCurrent();
      return value;
    };
    const upload = input.media?.upload;
    return createCompanionMirror({ api, state: { ...state, update(...args) { assertCurrent(); return state.update(...args); } },
      humanActorId: () => input.humanActorId, syncSince: botId => input.cloudSync?.read(botId).since,
      canonicalSession: input.host.canonicalSession, rowsAfter: input.host.rowsAfter, latestRows: input.host.latestRows,
      ...(upload ? { uploadMedia: (...args: Parameters<CompanionMediaUpload>) => { assertCurrent(); return upload(...args); } } : {}),
      ...(input.log ? { log: input.log } : {}) });
  }
  let disposed = false;
  const live = () => !disposed && input.current();
  const aborts = new AbortController();
  /** Writes started by this account stop as soon as it is no longer current. */
  const fence = {
    assertCurrent: () => { if (!live()) throw new Error('OWNER_CHANGED'); },
    signal: aborts.signal,
  };
  // Install guard: which bots this installation runs ('mine'), another install on this device
  // runs ('other'), or another computer ran before handing them here ('handed').
  type InstallOwner = 'mine' | 'other' | 'handed';
  const installs = new Map<string, { owner: InstallOwner | 'pending'; checkedAt: number; revision?: number }>();
  const installId = input.host.installationId?.();
  const installOwner = (botId: string) => installId ? installs.get(botId)?.owner : 'mine';
  const switchingSync = new Set<string>();
  const localOnly = (botId: string) => switchingSync.has(botId) || input.cloudSync?.read(botId).off === true;
  const pick = (only: Set<string> | null) => input.bots()
    .filter(bot => !localOnly(bot.botId) && (!only || only.has(bot.botId)) && installOwner(bot.botId) === 'mine');
  const actorOf = (botId: string) => (input.actors?.() ?? []).find(a => a.kind === 'bot' && !a.disabled && !localOnly(a.externalId) && (a.externalId === botId || a.id === botId));
  const publish = () => { if (live()) input.publish?.(); };

  function activeActor(botId: string) {
    const matches = input.actors?.().filter(a => a.kind === 'bot' && !a.disabled && a.externalId === botId);
    return matches?.length === 1 ? matches[0] : undefined;
  }

  function loop(run: (only: Set<string> | null) => Promise<void>, intervalMs: number, debounceMs: number) {
    let busy: Promise<void> | undefined;
    let queued: Only;
    let kicked: Only;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const hold = (work: Promise<unknown>): Promise<void> => {
      busy = work.then(() => undefined, () => undefined).finally(() => {
        busy = undefined;
        const next = queued; queued = undefined;
        if (next !== undefined) void fire(next);
      });
      return busy;
    };
    const fire = (only: Set<string> | null): Promise<void> => {
      if (!live()) return Promise.resolve();
      if (busy) { queued = union(queued, only); return busy; }
      return hold(run(only).catch(error => { input.log?.warn('Companion sync cycle failed', { code: errorCode(error) }); }));
    };
    const interval = setInterval(() => { void fire(null); }, intervalMs);
    interval.unref?.();
    return {
      run: () => fire(null),
      /** Run `task` once the cycle in flight is done; cycles started meanwhile wait for it. */
      async exclusive<T>(task: () => Promise<T>): Promise<T> {
        while (busy) await busy;
        const result = task();
        void hold(result);
        return result;
      },
      kick(botId?: string) {
        kicked = union(kicked, botId === undefined ? null : new Set([botId]));
        clearTimeout(debounce);
        debounce = setTimeout(() => { const only = kicked ?? null; kicked = undefined; void fire(only); }, debounceMs);
        debounce.unref?.();
      },
      dispose() { clearInterval(interval); clearTimeout(debounce); },
    };
  }

  const uploads = loop(async only => {
    // A first-upgrade burst is spread over cycles; continue soon when the budget ran out.
    if (await uploader.syncAll(pick(only))) uploads.kick();
  }, input.uploadIntervalMs ?? 60_000, 15_000);
  const mirrors = loop(async only => {
    for (const bot of pick(only)) {
      if (!live()) return;
      try {
        const guard = syncFence(bot.botId, bot.actorId);
        if (state.bot(bot.botId)?.pendingRebuild && input.host.materializer) {
          const sessionId = await input.host.canonicalSession(bot.botId);
          if (sessionId) await rebuildPending({ state, host: input.host.materializer, botId: bot.botId, actorId: bot.actorId, sessionId, fence: guard });
        }
        await mirrorFor(guard.assertCurrent).syncBot(bot.botId, bot.actorId, bot.name);
      } catch (error) { input.log?.warn('Companion conversation mirror will retry', { actorId: bot.actorId, code: errorCode(error) }); }
    }
  }, input.mirrorIntervalMs ?? 15_000, 2_000);
  const unsubscribe = input.host.onLocalChange?.(botId => { mirrors.kick(botId); uploads.kick(botId); });

  /** Profile snapshots of companion actors (to find the copies of Cindy), read at most every few minutes. */
  const profiles = new Map<string, { at: number; value: unknown }>();
  const profileOf = async (actorId: string) => {
    const cached = profiles.get(actorId);
    if (cached && Date.now() - cached.at < PROFILE_CACHE_MS) return cached.value;
    const value = await readProfileSnapshot(input.api, actorId);
    profiles.set(actorId, { at: Date.now(), value });
    return value;
  };

  /** Merge here (this computer runs the kept copy). */
  async function mergeHere(keepBotId: string, fromBotIds: string[]): Promise<CompanionMergeResult> {
    // A paused copy (kept or merged) is not synced: say so instead of failing part way.
    if (input.paused?.(keepBotId)) return { ok: false, code: 'PAUSED' };
    const keep = pick(null).find(bot => bot.botId === keepBotId);
    const keepActor = actorOf(keepBotId);
    const materializer = input.host.materializer;
    if (!keep || !keepActor || !materializer) return { ok: false, code: 'FAILED' };
    const copies = await runtime.cindyCopies();
    const from = fromBotIds.flatMap(botId => {
      const actor = actorOf(botId);
      return actor && botId !== keepBotId && copies.some(copy => copy.botId === botId) ? [actor] : [];
    });
    if (!from.length || !copies.some(copy => copy.botId === keepBotId)) return { ok: false, code: 'FAILED' };
    const roomOf = (actor: { id: string; externalId: string; name: string }) => {
      const current = actorOf(actor.externalId);
      if (!current || current.id !== actor.id) throw new Error('COMPANION_HOME_CHANGED');
      return mirrorFor(bind(current).assertCurrent).ensureRoom(actor.externalId, actor.id, actor.name);
    };
    // The merge reads the cloud: each copy's own computer first sends what it has not sent yet
    // (conversation backlog, a memory just edited). A busy copy waits; a failed sync stops the merge.
    for (const actor of from) {
      const synced = await syncCopy(actor);
      if (!synced.ok) return synced as CompanionMergeResult;
    }
    const devices = await input.host.listDevices?.().catch(() => []) ?? [];
    const labelled = from.map(actor => ({ ...actor, label: devices.find(device => device.deviceId === actor.homeDeviceId)?.name?.trim() || '' }));
    try {
      const summary = await mergeCompanionsInto({ api: input.api, host: materializer, keep: keepActor, from: labelled, humanActorId: input.humanActorId,
        roomOf, fence, ...(input.media ? { media: input.media } : {}), ...(input.log ? { log: input.log } : {}),
        beforeRetire: async () => {
          for (const actor of from) {
            const synced = await syncCopy(actor);
            if (!synced.ok) throw Object.assign(new Error(synced.code), { companionResult: synced });
          }
        },
        importHistory: async () => {
          // Without its task here the merged conversation would never reach the kept Cindy: fail,
          // so the copies stay active and the merge can run again.
          const sessionId = await input.host.canonicalSession(keepBotId);
          if (!sessionId) throw new Error('COMPANION_TASK_UNAVAILABLE');
          const guard = syncFence(keepBotId, keepActor.id);
          const inserted = await importCloudHistory({ api: input.api, host: materializer, sessionId, botActorId: keepActor.id,
            beforeFirstInsert: () => state.update(keepBotId, keepActor.id, entry => { entry.pendingRebuild = true; }),
            roomId: await roomOf(keepActor), fence: guard, ...(input.media ? { download: input.media.download } : {}), ...(input.log ? { log: input.log } : {}) });
          // 合并期间保留的副本仍在运行，后台可能已消费首次写入前的重建标记。
          guard.assertCurrent();
          if (inserted && !state.bot(keepBotId)?.pendingRebuild) {
            state.update(keepBotId, keepActor.id, entry => { entry.pendingRebuild = true; });
          }
        } });
      for (const actor of from) actor.disabled = true;
      input.log?.info?.('BOT copies merged', { actorId: keepActor.id, merged: summary.merged, messages: summary.messages });
      await input.refresh?.().catch(() => undefined);
      publish(); mirrors.kick(keepBotId); uploads.kick(keepBotId);
      return { ok: true, ...summary };
    } catch (error) {
      input.log?.warn('Merging BOT copies will need another try', { code: errorCode(error) });
      await input.refresh?.().catch(() => undefined);
      publish();
      // A copy that got busy (or could not send) right before retiring: say why, as before the merge.
      const settled = (error as { companionResult?: CompanionCloudActionResult } | null)?.companionResult;
      return (settled ?? actionFailure(error)) as CompanionMergeResult;
    }
  }

  /** The last whole read of each room for the cloud conversation view. */
  const transcripts = new Map<string, { at: number; messages: CompanionTranscriptMessage[] }>();

  // One materialize per companion at a time; take-over and automatic runs share it.
  const materializing = new Set<string>();
  const autoRetryAt = new Map<string, number>();

  // 只有云端主体和主力都未变时才复用这轮结果。迁出再迁回也必须使旧请求失效。
  const reportRoomScanFailure = createRoomScanFailureReporter(input.log);
  const ROOM_HISTORY_CACHE_MS = 30_000;
  const roomHistoryCache = new Map<string, {
    at: number;
    before: string | undefined;
    result: Extract<CompanionRoomHistoryResult, { failed: null }>;
  }>();
  const roomHistoryInFlight = new Map<string, {
    before: string | undefined;
    result: Promise<CompanionRoomHistoryResult | null>;
  }>();
  let roomHistoryGeneration = 0;
  const invalidateRoomHistory = (actorId?: string) => {
    roomHistoryGeneration += 1;
    if (!actorId) {
      roomHistoryCache.clear();
      roomHistoryInFlight.clear();
      return;
    }
    roomHistoryCache.delete(actorId);
    roomHistoryInFlight.delete(actorId);
  };

  const bindings = new Map<string, { id: string; home: string | null }>();
  const takingOver = new Set<string>();
  const autoPending = new Set<string>();
  function invalidateBinding(botId: string) {
    const previous = bindings.get(botId);
    if (previous) invalidateRoomHistory(previous.id);
    bindings.delete(botId);
    installs.delete(botId);
    autoPending.delete(botId);
    autoRetryAt.delete(botId);
    autoRetryAt.delete(`retire:${botId}`);
  }

  function bind(actor: CompanionRuntimeActor) {
    const { id, externalId: botId } = actor;
    const home = actor.homeDeviceId ?? null;
    let binding = bindings.get(botId);
    if (!binding || binding.id !== id || binding.home !== home) {
      invalidateBinding(botId);
      binding = { id, home };
      bindings.set(botId, binding);
    }
    const current = () => {
      if (!live() || localOnly(botId) || bindings.get(botId) !== binding) return false;
      const active = activeActor(botId);
      return active?.id === id && (active.homeDeviceId ?? null) === home;
    };
    return {
      current, signal: fence.signal,
      assertCurrent: () => { if (!current()) throw new Error('COMPANION_HOME_CHANGED'); },
    };
  }

  // CAS 成功可能晚于同一变更的 /actors 刷新。只接受这一次从原主力到目标的迁移。
  const moves = new Map<string, { id: string; from: string | null; to: string; arrived: boolean }>();
  async function moveHome(actor: CompanionRuntimeActor, target: string, guard: ReturnType<typeof bind>) {
    const { id, externalId: botId } = actor;
    guard.assertCurrent();
    if (moves.has(botId)) throw new Error('COMPANION_MOVE_BUSY');
    const move = { id, from: actor.homeDeviceId ?? null, to: target, arrived: false };
    moves.set(botId, move);
    try {
      await input.api(`/actors/${id}`, 'PATCH', { homeDeviceId: target, expectedHomeDeviceId: move.from });
      const current = activeActor(botId);
      if (!live() || moves.get(botId) !== move || current?.id !== id
        || !(guard.current() || (move.arrived && current.homeDeviceId === target))) return null;
      current.homeDeviceId = target;
      invalidateBinding(botId);
      return current;
    } finally {
      if (moves.get(botId) === move) moves.delete(botId);
    }
  }

  // 查房间时复用镜像的主体与主力电脑校验。换号、交接或停用后舍弃在途结果。
  function historyRoom(botId: string) {
    if (!live() || localOnly(botId) || input.paused?.(botId)) return null;
    const actor = activeActor(botId);
    if (!actor?.homeDeviceId) return null;
    const binding = bind(actor);
    const current = () => binding.current() && !input.paused?.(botId);
    return {
      id: actor.id, externalId: botId, name: actor.name, current,
      room: () => mirrorFor(binding.assertCurrent).ensureRoom(botId, actor.id, actor.name),
    };
  }

  function syncFence(botId: string, actorId: string) {
    const actor = actorOf(botId);
    if (localOnly(botId)) throw new Error('NOT_ENABLED');
    if (!input.actors) return fence;
    if (!actor || actor.id !== actorId || actor.homeDeviceId !== input.selfDeviceId) throw new Error('NOT_HOME');
    const binding = bind(actor);
    const assertCurrent = () => {
      binding.assertCurrent();
      if (installOwner(botId) !== 'mine' || state.isDemoted(botId)) throw new Error('NOT_HOME');
    };
    assertCurrent();
    return { assertCurrent, signal: fence.signal };
  }

  function materialize(actor: CompanionRuntimeActor, binding: ReturnType<typeof bind>): Promise<CompanionMaterializeResult> {
    const materializer = input.host.materializer;
    if (!materializer) return Promise.reject(new Error('MATERIALIZE_UNAVAILABLE'));
    const botId = actor.externalId;
    binding.assertCurrent();
    if (materializing.has(botId)) throw new Error('MATERIALIZE_BUSY');
    materializing.add(botId);
    return materializeCompanion({ api: input.api, state, log: input.log, fence: binding, onDemoted: publish, host: { ...materializer, latestRows: input.host.latestRows },
      ...(input.media ? { download: input.media.download } : {}),
      actor: { id: actor.id, externalId: botId, name: actor.name, avatar: actor.avatar ?? null },
      roomId: () => mirrorFor(binding.assertCurrent).ensureRoom(botId, actor.id, actor.name) })
      .finally(() => { materializing.delete(botId); });
  }

  /**
   * Record that this installation runs the companion. `check` only claims an empty record;
   * `handed` (automatic take-over) also replaces another computer's record, never another
   * installation's claim on this computer; `takeover` (the user's explicit take-over) replaces any.
   */
  async function claimInstall(actor: CompanionRuntimeActor, mode: 'check' | 'handed' | 'takeover', binding: ReturnType<typeof bind>): Promise<InstallOwner> {
    binding.assertCurrent();
    if (!installId) return 'mine';
    const botId = actor.externalId;
    const guarded = input.installRetirement?.() === true;
    if (guarded && !validInstallId(installId)) throw new Error('INSTALLATION_ID_INVALID');
    const known = installs.get(botId);
    const attempt = { owner: known?.owner ?? 'pending' as const, checkedAt: Date.now(), revision: known?.revision };
    installs.set(botId, attempt);
    function assertCurrent() {
      binding.assertCurrent();
      if (installs.get(botId) !== attempt || (mode === 'check' && retiring.has(botId))) throw new Error('INSTALL_CHECK_REPLACED');
    }
    const rows = await input.api<Array<{ key: string; value: unknown; revision: number }>>('/preferences', 'GET', undefined, actor.id);
    assertCurrent();
    const row = (Array.isArray(rows) ? rows : []).find(candidate => candidate.key === COMPANION_INSTALL_KEY);
    const record = row?.value && typeof row.value === 'object' ? row.value as { installationId?: unknown; deviceId?: unknown } : {};
    let revision = row?.revision;
    const current = record.installationId;
    const handedFromOtherDevice = typeof record.deviceId === 'string'
      && !!input.selfDeviceId
      && record.deviceId !== input.selfDeviceId;
    if (guarded && (!Array.isArray(rows) || rows.filter(item => item.key === COMPANION_INSTALL_KEY).length > 1
      || (row && (!Number.isSafeInteger(revision) || !revision || revision < 1 || !validInstallId(current))))) {
      throw new Error('PREFERENCES_RESPONSE_INVALID');
    }
    let owner: InstallOwner = handedFromOtherDevice
      ? 'handed'
      : current === installId
        ? 'mine'
        : 'other';
    // A hand-over is completed by the take-over (which overwrites), never by this check.
    // 仅显式接管可以为相同 ID 重建已失效的会话绑定。后台检查不续签。
    const reclaim = guarded && mode === 'takeover';
    if (reclaim || (owner === 'other' && (mode === 'takeover' || typeof current !== 'string')) || (owner === 'handed' && mode !== 'check')) {
      try {
        await input.api('/preferences', 'POST', { operationId: `cinstall:${actor.id}:${installId}:${row?.revision ?? 0}`,
          key: COMPANION_INSTALL_KEY, expectedRevision: row?.revision ?? 0,
          value: { installationId: installId, ...(input.selfDeviceId ? { deviceId: input.selfDeviceId } : {}) } }, actor.id);
        assertCurrent();
        if (guarded && input.selfDeviceId) {
          // 认领回执可能是历史重放。必须读回本次 CAS 产生的同设备、同安装和相邻版本。
          const confirmed = await readRetirementInstall(input.api, actor.id, input.selfDeviceId, installId);
          revision = confirmed?.expectedInstallRevision;
          owner = revision === (row?.revision ?? 0) + 1 ? 'mine' : 'other';
        } else owner = 'mine';
      } catch (error) {
        // Another installation on this device claimed it first.
        if (!chatRejection(error, 409, 'REVISION_CONFLICT')) throw error;
        if (guarded) owner = 'other';
      }
    }
    assertCurrent();
    // 旧版未声明设备的记录仍按原协议同步，不能作为停用时的版本证明。
    const confirmed = owner === 'mine' && (record.deviceId === input.selfDeviceId || revision !== row?.revision);
    installs.set(botId, { owner, checkedAt: Date.now(), revision: confirmed ? revision : undefined });
    return owner;
  }

  function checkInstall(actor: CompanionRuntimeActor) {
    if (!installId) return;
    const known = installs.get(actor.externalId);
    if (known && Date.now() - known.checkedAt < INSTALL_RECHECK_MS) return;
    const binding = bind(actor);
    const result = claimInstall(actor, 'check', binding);
    const attempt = installs.get(actor.externalId);
    void result.then(owner => {
      if (!binding.current() || takingOver.has(actor.externalId) || retiring.has(actor.externalId)) return;
      // Handed here before this computer ever saw the move: take the existing copy over.
      if ((owner === 'handed' || (owner === 'mine' && state.isDemoted(actor.externalId))) && input.host.materializer) scheduleAuto(actor);
      if (owner !== known?.owner) { publish(); uploads.kick(actor.externalId); mirrors.kick(actor.externalId); }
    }, error => {
      if (!binding.current() || installs.get(actor.externalId) !== attempt) return;
      installs.delete(actor.externalId);
      input.log?.warn('Companion installation check will retry', { actorId: actor.id, code: errorCode(error) });
    });
  }

  // 只有已确认迁出才划分本地历史，不影响第一次接管或失败重试前的原有记录。
  function markHandedAway(actor: CompanionRuntimeActor) {
    state.update(actor.externalId, actor.id, entry => {
      entry.demoted = true;
      entry.demotedAt ??= Date.now();
      // 回复的时间戳取自生成开始时，仅按迁出时间筛选会漏掉稍后才落盘的回复。
      const mirror = entry.mirror;
      const pending = mirror && input.host.pendingReplyClientId?.(mirror.sessionId);
      if (mirror && pending) mirror.localOnly = [...new Set([...(mirror.localOnly ?? []), pending])];
    });
  }

  /** Hide and stop the local copy now (materialize lifts it once the take-over completes). */
  function demoteNow(actor: CompanionRuntimeActor) {
    if (state.isDemoted(actor.externalId)) return;
    state.update(actor.externalId, actor.id, entry => { entry.demoted = true; });
    publish();
  }

  function scheduleAuto(actor: CompanionRuntimeActor) {
    const botId = actor.externalId;
    const binding = bind(actor);
    if (!binding.current() || takingOver.has(botId) || autoPending.has(botId) || materializing.has(botId) || Date.now() < (autoRetryAt.get(botId) ?? 0)) return;
    autoPending.add(botId);
    autoRetryAt.set(botId, Date.now() + AUTO_RETRY_MS);
    // Hidden first, through the home confirmation and the claim: the stale copy must not run or sync
    // meanwhile. The take-over lifts it once complete; a failure keeps it hidden and retries.
    demoteNow(actor);
    // Confirm the home with the server before un-demoting: a stale actor cache must not
    // resurrect a copy whose companion has already moved on.
    void input.api(`/actors/${actor.id}`, 'PATCH', { homeDeviceId: input.selfDeviceId, expectedHomeDeviceId: input.selfDeviceId })
      .then(async () => {
        // Automatic: never take the companion from the other installation on this computer.
        if (await claimInstall(actor, 'handed', binding) !== 'mine') throw new Error('INSTALL_CLAIM_LOST');
        return materialize(actor, binding);
      }).then(result => {
      if (!binding.current()) return;
      autoRetryAt.delete(botId);
      input.log?.info?.('Companion moved to this computer', { actorId: actor.id, created: result.created, inserted: result.inserted, rebuild: result.rebuild });
      publish(); mirrors.kick(botId); uploads.kick(botId);
    }, error => {
      if (!binding.current()) return;
      autoRetryAt.set(botId, Date.now() + AUTO_RETRY_MS);
      if (chatRejection(error, 409, 'HOME_DEVICE_CONFLICT')) { void input.refresh?.().catch(() => undefined); return; }
      input.log?.warn('Companion take-over will retry', { actorId: actor.id, code: errorCode(error) });
    }).finally(() => { if (binding.current()) autoPending.delete(botId); });
  }

  function clearRetirement(botId: string, id: string, conflict = false) {
    const saved = state.bot(botId);
    if (saved && saved.actorId !== id) return;
    if (!conflict && !saved?.retirePending && !saved?.retireConflict) return;
    state.update(botId, id, entry => {
      delete entry.retirePending;
      delete entry.retireDisposition;
      delete entry.retireInstall;
      if (conflict) {
        entry.retireConflict = true;
        entry.demoted = true;
      } else delete entry.retireConflict;
    });
  }

  // 同一份意图只能有一次在途写入。重连读到旧状态时不与前台删除并发。
  const retiring = new Set<string>();
  async function retireOwned(actor: CompanionRuntimeActor, disposition?: CompanionDeletionDisposition) {
    const { id, externalId: botId } = actor;
    const entry = state.bot(botId);
    if (retiring.has(botId) || (entry && entry.actorId !== id)) return;
    retiring.add(botId);
    try {
      if (entry?.retireInstall || disposition) {
        // 能力在重连后消失时冻结原意图，不降级成旧版无条件请求。
        if (input.installRetirement?.() === true) await retireWithInstall(actor, disposition);
      } else if (input.installRetirement?.() === true || entry?.retireDisposition) {
        // 旧版待重试只有 actor，没有可复用的安装版本，不能给它借用新安装的证明。
        clearRetirement(botId, id, true);
        invalidateBinding(botId);
        publish();
      } else {
        await retireLegacy(actor);
      }
    } finally {
      retiring.delete(botId);
    }
  }

  async function retireWithInstall(actor: CompanionRuntimeActor, requested?: CompanionDeletionDisposition) {
    const { id, externalId: botId } = actor;
    const self = input.selfDeviceId;
    const binding = bind(actor);
    const saved = state.bot(botId);
    const previous = saved?.retireInstall;
    const disposition = saved?.retireDisposition ?? requested;
    const cached = installs.get(botId);
    const revision = previous?.expectedInstallRevision ?? cached?.revision;
    const current = () => binding.current() && input.installRetirement?.() === true
      && !takingOver.has(botId) && !moves.has(botId) && !state.isDemoted(botId)
      && (state.bot(botId)?.actorId ?? id) === id
      && input.actors?.().filter(row => row.kind === 'bot' && row.externalId === botId).length === 1;
    if (!self || !input.humanActorId || actor.homeDeviceId !== self || !current()) return;
    const stop = (home?: Record<string, unknown>) => {
      if (!binding.current()) return;
      if (home) activeActor(botId)!.homeDeviceId = typeof home.homeDeviceId === 'string' ? home.homeDeviceId : null;
      clearRetirement(botId, id, !home);
      invalidateBinding(botId);
      publish();
      void input.refresh?.().catch(() => undefined);
    };
    if (!disposition || (previous && (previous.expectedHomeDeviceId !== self || previous.expectedInstallationId !== installId))) {
      stop();
      return;
    }
    const remember = (proof: NonNullable<CompanionBotState['retireInstall']>) => state.update(botId, id, next => {
      next.retirePending = true;
      next.retireDisposition = disposition;
      next.retireInstall = proof;
    });
    // 先冻结已经确认的版本，即使下一次读取断网也只能按这个版本重试。
    if (!previous && revision && Number.isSafeInteger(revision) && revision > 0
      && validInstallId(installId) && cached?.owner === 'mine') {
      remember({ expectedHomeDeviceId: self, expectedInstallationId: installId, expectedInstallRevision: revision });
    }
    // 删除不能认领。旧请求必须复读同一版本，不能借用相同 ID 的新绑定。
    const install = await readRetirementInstall(input.api, id, self, installId).catch(error => {
      if (!state.bot(botId)?.retireInstall) stop();
      throw error;
    });
    if (!current()) return;
    if (!install || (revision !== undefined && install.expectedInstallRevision !== revision)) {
      stop();
      return;
    }
    if (!state.bot(botId)?.retireInstall) remember(install);
    const authorized = () => {
      const pending = state.bot(botId);
      return current() && pending?.actorId === id && pending.retirePending === true
        && pending.retireDisposition === disposition && pending.retireInstall?.expectedInstallRevision === install.expectedInstallRevision
        && pending.retireInstall.expectedInstallationId === installId && pending.retireInstall.expectedHomeDeviceId === self;
    };
    let lostResponse: unknown;
    try {
      await deleteCompanion({ api: input.api, actorId: id, disposition, install,
        companionDeleteDisposition: input.deleteDisposition?.() ? 1 : 0, isAuthorized: authorized });
    } catch (error) {
      if (!binding.current()) return;
      const home = chatRejection(error, 409, 'HOME_DEVICE_CONFLICT');
      if (home || chatRejection(error, 409, 'INSTALLATION_CONFLICT')) {
        stop(home ?? undefined);
        return;
      }
      if (!isUnreachable(error)) {
        if (chatRejection(error, 400, 'INVALID_INPUT')) stop();
        if (error instanceof Error && 'status' in error && (error.status === 401 || error.status === 403 || error.status === 404)) {
          void input.refresh?.().catch(() => undefined);
        }
        throw error;
      }
      lostResponse = error;
    }
    if (authorized()) await confirmRetirement(actor, disposition, authorized, lostResponse);
  }

  // 不能凭一次 PATCH 或事件处置项目。读回唯一的停用记录和真人处置，回执丢失也走同一路径。
  async function confirmRetirement(
    actor: CompanionRuntimeActor, disposition: CompanionDeletionDisposition, authorized: () => boolean, lostResponse: unknown,
  ) {
    const { id, externalId: botId } = actor;
    const actors = await input.api<CompanionRuntimeActor[]>('/actors');
    if (!authorized()) return;
    const matches = actors.filter(row => row.kind === 'bot' && row.externalId === botId);
    const retired = matches[0];
    if (matches.length !== 1 || retired?.id !== id || retired.disabled !== true || retired.homeDeviceId !== null) {
      throw lostResponse ?? new Error('COMPANION_RETIREMENT_UNCONFIRMED');
    }
    const marker = await readCompanionDeletionMarker(input.api, id, retired.deleteDisposition);
    if (!authorized()) return;
    if (marker?.disposition !== disposition) throw new Error('COMPANION_DISPOSITION_UNCONFIRMED');
    Object.assign(activeActor(botId)!, { disabled: true, homeDeviceId: null, deleteDisposition: disposition });
    clearRetirement(botId, id);
    invalidateBinding(botId);
    publish();
  }

  async function retireLegacy(actor: CompanionRuntimeActor) {
    const binding = bind(actor);
    if (!binding.current()) return;
    // 另一套安装可以在缓存有效期内接管同一台电脑。停用和重试前重新核对安装归属。
    const owner = await claimInstall(actor, 'handed', binding);
    if (!binding.current()) return;
    if (owner !== 'mine' || input.installRetirement?.() === true) {
      state.update(actor.externalId, actor.id, entry => { delete entry.retirePending; });
      publish();
      return;
    }

    // Compare-and-set on the home: if another computer took the companion over meanwhile, this
    // was only a copy, and deleting it never retires the companion itself.
    try {
      await input.api(`/actors/${actor.id}`, 'PATCH', { disabled: true, homeDeviceId: input.selfDeviceId, expectedHomeDeviceId: input.selfDeviceId });
    } catch (error) {
      if (!binding.current()) return;
      const conflict = chatRejection(error, 409, 'HOME_DEVICE_CONFLICT');
      if (!conflict) throw error;
      actorOf(actor.externalId)!.homeDeviceId = typeof conflict.homeDeviceId === 'string' ? conflict.homeDeviceId : null;
      state.update(actor.externalId, actor.id, entry => { delete entry.retirePending; });
      void input.refresh?.().catch(() => undefined);
      publish();
      return;
    }
    if (!binding.current()) return;
    actorOf(actor.externalId)!.disabled = true;
    invalidateBinding(actor.externalId);
    state.update(actor.externalId, actor.id, entry => { delete entry.retirePending; });
    publish();
  }

  async function flush(botId: string) {
    const bot = pick(null).find(candidate => candidate.botId === botId);
    if (!bot) throw new Error('NOT_HOME');
    // The whole conversation backlog first: the old copy stops mirroring once demoted, and a long
    // drain must not leave edits made meanwhile behind.
    const guard = syncFence(bot.botId, bot.actorId);
    await mirrorFor(guard.assertCurrent).syncBot(bot.botId, bot.actorId, bot.name, { drain: true });
    guard.assertCurrent();
    // The actor's name and avatar too (once demoted, this copy may no longer publish them). Before
    // the values: an avatar upload takes a while, and an edit made meanwhile must still go up.
    await input.syncProfile?.(bot.botId);
    guard.assertCurrent();
    // Every portable value must reach the server: a skipped one would be lost by the move. Repeat
    // until a pass writes nothing, so the move starts from what is on disk right now; that last pass
    // is the last await before the busy check and the move.
    for (let pass = 0; ; pass += 1) {
      if (await uploader.syncBot(bot.botId, bot.actorId, Number.POSITIVE_INFINITY, { requireAll: true }) === 0) break;
      if (pass >= 2) throw new Error('COMPANION_STILL_CHANGING');
    }
  }

  /** A sync that must be complete (a hand-over, a merge) did not finish: why, as an action result. */
  function syncFailure(error: unknown): CompanionCloudActionResult {
    const code = errorCode(error);
    return [COMPANION_VALUE_TOO_LARGE, COMPANION_READ_INCOMPLETE, 'COMPANION_STILL_CHANGING', 'INVALID_AVATAR', 'AVATAR_UPLOAD_FAILED'].includes(code)
      ? { ok: false, code: 'FAILED' } : actionFailure(error, 'OFFLINE');
  }

  /** Everything of a companion homed here reaches the server, without moving it. */
  async function flushOwn(botId: string): Promise<CompanionCloudActionResult> {
    if (!input.selfDeviceId || actorOf(botId)?.homeDeviceId !== input.selfDeviceId) return { ok: false, code: 'HOME_CONFLICT' };
    if (input.paused?.(botId)) return { ok: false, code: 'PAUSED' };
    if (await input.host.isBotBusy?.(botId)) return { ok: false, code: 'BUSY' };
    try {
      await flush(botId);
      // A turn that started during the flush keeps producing: not settled yet (as before a hand-over).
      if (await input.host.isBotBusy?.(botId)) return { ok: false, code: 'BUSY' };
      return { ok: true };
    }
    catch (error) {
      input.log?.warn('Companion sync before a merge did not finish', { code: errorCode(error) });
      return syncFailure(error);
    }
  }

  /**
   * A copy about to be merged: its home sends what it has not sent yet. A home that cannot be
   * reached (or predates the request) keeps the rest on that computer; the cloud has what it last sent.
   */
  async function syncCopy(actor: CompanionRuntimeActor): Promise<CompanionCloudActionResult> {
    const home = actor.homeDeviceId;
    if (!home) return { ok: true };
    if (home === input.selfDeviceId) return flushOwn(actor.externalId);
    const link = input.host.homeLink;
    if (!link?.flush) return { ok: true };
    const version = await link.version(home).catch(() => 0);
    if (version < REMOTE_HAND_OVER_VERSION) return { ok: true };
    try { return await link.flush(home, actor.externalId); }
    catch (error) { return actionFailure(error, 'OFFLINE'); }
  }

  /** True once the companion has no running or queued turn; `wait` / `stop` give it time to get there. */
  async function settleBusy(botId: string, whenBusy: CompanionSwitchOptions['whenBusy']): Promise<boolean> {
    const busy = async () => !!(await input.host.isBotBusy?.(botId));
    if (!(await busy())) return true;
    if (!whenBusy) return false;
    if (whenBusy === 'stop') await input.host.stopBotTurns?.(botId).catch(error => {
      input.log?.warn('Companion turns could not be stopped before a move', { code: errorCode(error) });
    });
    const deadline = Date.now() + (whenBusy === 'stop' ? COMPANION_STOP_SETTLE_MS : COMPANION_BUSY_WAIT_MS);
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, BUSY_POLL_MS));
      if (!live()) return false;
      if (!(await busy())) return true;
    }
    return false;
  }

  /** Everything the new home needs reaches the server, then the home moves and this copy is demoted. */
  async function handOver(actor: CompanionRuntimeActor, targetDeviceId: string, binding: ReturnType<typeof bind>): Promise<CompanionCloudActionResult> {
    // A running turn would keep working here (tools, files, replies) after the target took over.
    const turnActive = async () => !!(await input.host.isBotBusy?.(actor.externalId));
    if (await turnActive()) return { ok: false, code: 'BUSY' };
    if (!binding.current()) return { ok: false, code: 'HOME_CONFLICT' };
    try { await flush(actor.externalId); }
    catch (error) {
      input.log?.warn('Companion hand-over stopped: sync did not finish', { actorId: actor.id, code: errorCode(error) });
      return syncFailure(error);
    }
    // Checked again right before the move: a turn may have started during the flush.
    if (await turnActive()) return { ok: false, code: 'BUSY' };
    if (!binding.current()) return { ok: false, code: 'HOME_CONFLICT' };
    try {
      if (!await moveHome(actor, targetDeviceId, binding)) return { ok: false, code: 'HOME_CONFLICT' };
    } catch (error) {
      const failure = actionFailure(error);
      if (!failure.ok && failure.code === 'HOME_CONFLICT') await input.refresh?.().catch(() => undefined);
      return failure;
    }
    markHandedAway(actor);
    publish();
    return { ok: true };
  }

  async function takeOverActor(actor: CompanionRuntimeActor, self: string): Promise<CompanionCloudActionResult> {
    const botId = actor.externalId;
    const before = bind(actor);
    if (!before.current()) return { ok: false, code: 'HOME_CONFLICT' };
    // Never move the home before the companion's profile snapshot is in the cloud: without it
    // this copy could not be built, and the old home would already be demoted.
    try {
      const rows = await input.api<Array<{ key: string; value: unknown }>>('/preferences', 'GET', undefined, actor.id);
      if (!before.current()) return { ok: false, code: 'HOME_CONFLICT' };
      if (!hasProfileSnapshot(rows)) return { ok: false, code: 'FAILED' };
    } catch (error) { return actionFailure(error); }
    // Always compare-and-set, even when the cached home already says "here": the cache may be
    // stale (another computer took over while this one was offline). Unchanged homes are a no-op.
    try {
      const moved = await moveHome(actor, self, before);
      if (!moved) return { ok: false, code: 'HOME_CONFLICT' };
      actor = moved;
    } catch (error) {
      const failure = actionFailure(error);
      if (!failure.ok && failure.code === 'HOME_CONFLICT') {
        if (before.current()) actorOf(botId)!.homeDeviceId = failure.homeDeviceId ?? null;
        await input.refresh?.().catch(() => undefined);
        publish();
      }
      return failure;
    }
    const binding = bind(actor);
    try {
      // Taking over from this installation also takes it from another install on the same device.
      demoteNow(actor);
      if (await claimInstall(actor, 'takeover', binding) !== 'mine') return { ok: false, code: 'FAILED' };
      clearRetirement(botId, actor.id);
      await materialize(actor, binding);
      binding.assertCurrent();
    } catch (error) {
      input.log?.warn('Companion take-over could not finish locally', { actorId: actor.id, code: errorCode(error) });
      publish();
      return actionFailure(error);
    }
    publish(); mirrors.kick(actor.externalId); uploads.kick(actor.externalId);
    return { ok: true };
  }

  // 每次注册都从 /actors 重新核对。只交给只读预检，不调用本机删除或再次退役。
  const reviews = new Map<string, { id: string; hint?: CompanionDeletionDisposition | null; pending: boolean; retryAt: number }>();
  function inspectRetiredCopy(actor: CompanionRuntimeActor) {
    const { id, externalId: botId, deleteDisposition: hint } = actor;
    const inspect = input.host.onRetiredCopy;
    if (!inspect) return;
    const previous = reviews.get(botId);
    if (previous && previous.id === id && previous.hint === hint && (previous.pending || Date.now() < previous.retryAt)) return;
    const review = { id, hint, pending: true, retryAt: 0 };
    reviews.set(botId, review);
    const assertCurrent = () => {
      fence.assertCurrent();
      const matching = input.actors?.().filter(candidate => candidate.kind === 'bot' && candidate.externalId === botId);
      const record = matching?.[0];
      const entry = state.bot(botId);
      if (reviews.get(botId) !== review || matching?.length !== 1 || record?.id !== id || record.disabled !== true
        || record.homeDeviceId !== null || record.deleteDisposition !== hint || entry?.actorId !== id || entry.unboundRetirement
        || !entry.demoted || takingOver.has(botId) || materializing.has(botId)) throw new Error('COMPANION_RETIREMENT_CHANGED');
    };
    const check = async () => {
      assertCurrent();
      const marker = await readCompanionDeletionMarker(input.api, id, hint);
      assertCurrent();
      if (!marker) return;
      await inspect(botId, marker.disposition, assertCurrent);
      assertCurrent();
      review.retryAt = Number.POSITIVE_INFINITY;
    };
    void check().catch(() => {
      if (live() && reviews.get(botId) === review) input.log?.warn('BOT 退役信息待重新核对');
    }).finally(() => {
      review.pending = false;
      if (!review.retryAt) review.retryAt = Date.now() + AUTO_RETRY_MS;
    });
  }

  const runtime: CompanionCloudRuntime = {
    state,
    kickUploads: botId => uploads.kick(botId),
    kickMirror: botId => mirrors.kick(botId),
    roomIdFor: botId => state.bot(botId)?.roomId ?? null,
    isDirectRoom: roomId => state.botForRoom(roomId) !== null,
    syncNow: async () => { await uploads.run(); await mirrors.run(); },

    reconcile(localProfiles) {
      const self = input.selfDeviceId;
      if (!self || !live()) return;
      const actors = (input.actors?.() ?? []).filter(actor => actor.kind === 'bot' && !localOnly(actor.externalId));
      const active = new Map<string, CompanionRuntimeActor>();
      const ambiguous = new Set<string>();
      const seen = new Set<string>();
      const duplicates = new Set<string>();
      for (const actor of actors) {
        if (seen.has(actor.externalId)) duplicates.add(actor.externalId);
        seen.add(actor.externalId);
        if (actor.disabled) continue;
        if (active.has(actor.externalId)) ambiguous.add(actor.externalId);
        active.set(actor.externalId, actor);
      }
      for (const [botId, review] of reviews) {
        if (duplicates.has(botId) || !localProfiles.some(p => p.id === botId && p.status !== 'deleting')
          || !actors.some(a => a.id === review.id && a.externalId === botId && a.disabled === true && a.homeDeviceId === null)) {
          reviews.delete(botId);
        }
      }
      for (const [botId, move] of moves) {
        const actor = active.get(botId);
        if (actor?.id !== move.id || ambiguous.has(botId)) moves.delete(botId);
        else if (actor.homeDeviceId === move.to) move.arrived = true;
        else if (move.arrived || (actor.homeDeviceId ?? null) !== move.from) moves.delete(botId);
      }
      for (const [botId, binding] of bindings) {
        const actor = active.get(botId);
        if (!actor || ambiguous.has(botId) || actor.id !== binding.id || (actor.homeDeviceId ?? null) !== binding.home) {
          invalidateBinding(botId);
        }
      }
      for (const actor of actors) {
        const botId = actor.externalId;
        if (ambiguous.has(botId) || (actor.disabled && duplicates.has(botId))) continue;
        const local = localProfiles.find(profile => profile.id === botId);
        const entry = state.bot(botId);
        if (entry && entry.actorId !== actor.id && actor.disabled) continue;
        if (actor.disabled) {
          // Deleted on its main computer (perhaps while this one was offline): a copy here is no
          // longer the companion, so it is hidden and stopped like any other old copy.
          if (entry?.retirePending && (!entry.retireInstall || actor.homeDeviceId === null)) clearRetirement(botId, actor.id);
          if (local && local.status !== 'deleting') {
            if (!entry?.demoted) state.update(botId, actor.id, next => {
              next.demoted = true;
              if (!entry) next.unboundRetirement = true;
            });
            if (actor.disabled === true && actor.homeDeviceId === null && entry && !entry.unboundRetirement
              && !takingOver.has(botId) && !materializing.has(botId)) inspectRetiredCopy(actor);
          }
          continue;
        }
        if (entry?.unboundRetirement) state.update(botId, actor.id, next => { delete next.unboundRetirement; });
        if (takingOver.has(botId) && actor.homeDeviceId === self) continue;
        if (entry?.retirePending && entry.actorId === actor.id && actor.homeDeviceId !== self) {
          // Another computer took the companion over before the retry: the deletion here only
          // removed a copy (as with HOME_DEVICE_CONFLICT), and must not retire it if handed back.
          clearRetirement(botId, actor.id);
        } else if (entry?.retirePending && entry.actorId === actor.id) {
          if (Date.now() >= (autoRetryAt.get(`retire:${botId}`) ?? 0)) {
            autoRetryAt.set(`retire:${botId}`, Date.now() + AUTO_RETRY_MS);
            void retireOwned(actor).catch(error => input.log?.warn('Companion retire will retry', { actorId: actor.id, code: errorCode(error) }));
          }
          continue;
        }
        if (retiring.has(botId)) continue;
        if (entry?.actorId === actor.id && entry.retireConflict) {
          if (actor.homeDeviceId === self) continue;
          clearRetirement(botId, actor.id);
        }
        if (actor.homeDeviceId === self && local && (!entry?.demoted || installOwner(botId) === 'other')
          && !materializing.has(botId) && !autoPending.has(botId)) checkInstall(actor);
        if (actor.homeDeviceId && actor.homeDeviceId !== self) {
          if (local && local.status !== 'deleting' && (entry?.actorId !== actor.id || entry.demotedAt === undefined)) {
            markHandedAway(actor);
            input.log?.info?.('Companion now runs on another computer; local copy demoted', { actorId: actor.id });
          }
        } else if (actor.homeDeviceId === self && input.host.materializer) {
          // Handed here: the local copy was demoted, or this computer never ran it. A companion
          // deleted on its own home keeps its sync history and is not revived.
          const ranHere = !!entry?.mirror || entry?.prefsSeeded === true;
          if (installOwner(botId) !== 'other' && (entry?.demoted === true || (!local && !ranHere))) scheduleAuto(actor);
        }
      }
    },

    async takeOver(botId) {
      const self = input.selfDeviceId;
      if (!self || !live() || localOnly(botId) || !input.host.materializer) return { ok: false, code: 'NOT_ENABLED' };
      let actor = actorOf(botId);
      if (!actor) {
        try { await input.refresh?.(); } catch (error) { return actionFailure(error); }
        actor = actorOf(botId);
      }
      if (!actor) return { ok: false, code: 'FAILED' };
      const externalId = actor.externalId;
      if (retiring.has(externalId) || takingOver.has(externalId) || moves.has(externalId) || autoPending.has(externalId) || materializing.has(externalId)) return { ok: false, code: 'BUSY' };
      takingOver.add(externalId);
      try {
        return await takeOverActor(actor, self);
      } finally {
        takingOver.delete(externalId);
      }
    },

    async transferTargets() {
      const devices = (await input.host.listDevices?.().catch(() => []) ?? []).filter(isCompanionTransferTarget);
      // Older Cindy versions cannot take a companion over: never strand one there.
      const probe = input.host.probeCompanionCloud;
      const supported = probe ? await Promise.all(devices.map(device => probe(device.deviceId).catch(() => false))) : devices.map(() => true);
      return devices.filter((_device, index) => supported[index])
        .map(device => ({ deviceId: device.deviceId, name: device.name, online: device.online }));
    },

    async transfer(botId, targetDeviceId, options) {
      const self = input.selfDeviceId;
      if (!self || !live() || localOnly(botId)) return { ok: false, code: 'NOT_ENABLED' };
      const actor = actorOf(botId);
      if (!actor || actor.homeDeviceId !== self) return { ok: false, code: 'FAILED', homeDeviceId: actor?.homeDeviceId ?? null };
      const binding = bind(actor);
      const devices = await input.host.listDevices?.().catch(() => []) ?? [];
      const target = devices.find(device => device.deviceId === targetDeviceId && isCompanionTransferTarget(device));
      const probe = input.host.probeCompanionCloud;
      if (!target || (probe && !(await probe(targetDeviceId).catch(() => false)))) return { ok: false, code: 'TARGET_UNAVAILABLE' };
      // No background cycle may write in between: one already in flight could carry older values
      // past the flush, or past the move. Background sync resumes after the copy is demoted.
      // Still working: wait for (or stop) the turn first, outside the sync lock so its reply keeps syncing.
      if (!(await settleBusy(actor.externalId, options?.whenBusy))) return { ok: false, code: 'BUSY' };
      return mirrors.exclusive(() => uploads.exclusive(() => handOver(actor, targetDeviceId, binding)));
    },

    async homeChoices(botId) {
      const self = input.selfDeviceId;
      const actor = actorOf(botId);
      const home = actor?.homeDeviceId ?? null;
      if (!self || !live() || localOnly(botId)) return { homeDeviceId: home, mode: 'unavailable', reason: 'NOT_ENABLED', targets: [] };
      if (!actor) return { homeDeviceId: null, mode: 'unavailable', reason: 'NOT_FOUND', targets: [] };
      const devices = await input.host.listDevices?.().catch(() => []) ?? [];
      const homeName = (home && devices.find(device => device.deviceId === home)?.name) || '';
      if (home === self) return { homeDeviceId: home, homeName, mode: 'local', targets: await runtime.transferTargets() };
      const selfDevice = devices.find(device => device.deviceId === self);
      const here: CompanionTransferTarget = { deviceId: self, name: selfDevice?.name ?? '', online: true, isSelf: true };
      const homeDevice = home ? devices.find(device => device.deviceId === home) : undefined;
      // Unreachable home (offline, or not controllable from here): only this computer can continue it.
      const version = home && homeDevice?.online && input.host.homeLink
        ? await input.host.homeLink.version(home).catch(() => 0) : 0;
      if (!home || version === 0) return { homeDeviceId: home, homeName, mode: 'takeOver', targets: [here] };
      if (version < REMOTE_HAND_OVER_VERSION) return { homeDeviceId: home, homeName, mode: 'unavailable', reason: 'HOME_OUTDATED', targets: [] };
      // The home's own view: it decides which computers can receive the companion (this one included).
      const targets = await input.host.homeLink!.targets(home);
      return { homeDeviceId: home, homeName, mode: 'remote',
        targets: targets.filter(target => target.deviceId !== home).map(target => target.deviceId === self
          ? { ...target, name: target.name || here.name, isSelf: true } : { ...target, isSelf: false }) };
    },

    async switchHome(botId, targetDeviceId, options) {
      const self = input.selfDeviceId;
      if (!self || !live() || localOnly(botId)) return { ok: false, code: 'NOT_ENABLED' };
      const choices = await runtime.homeChoices(botId);
      if (choices.homeDeviceId === targetDeviceId) return { ok: true };
      if (choices.mode === 'unavailable') return { ok: false, code: choices.reason === 'HOME_OUTDATED' ? 'HOME_OUTDATED' : 'FAILED' };
      if (!choices.targets.some(target => target.deviceId === targetDeviceId)) return { ok: false, code: 'TARGET_UNAVAILABLE' };
      if (choices.mode === 'local') return runtime.transfer(botId, targetDeviceId, options);
      if (choices.mode === 'takeOver') return runtime.takeOver(botId);
      // The home hands it over itself (flush, busy check, compare-and-set), exactly as from its own settings.
      let result: CompanionCloudActionResult;
      try { result = await input.host.homeLink!.handOver(choices.homeDeviceId!, botId, targetDeviceId, options); }
      catch (error) {
        // A lost answer may still have moved it: show where it runs now.
        await input.refresh?.().catch(() => undefined);
        publish();
        return actionFailure(error, 'OFFLINE');
      }
      // Moved here: re-read homes now so the automatic take-over starts without waiting for the push.
      if (result.ok || result.code === 'HOME_CONFLICT') await input.refresh?.().catch(() => undefined);
      publish();
      return result;
    },

    async setCloudSync(botId, enabled) {
      const self = input.selfDeviceId;
      const sync = input.cloudSync;
      const write = input.host.writeCloudSync;
      if (!self || !live() || !sync || !write || !input.hasLocalProfile?.(botId)) return { ok: false, code: 'NOT_ENABLED' };
      if (switchingSync.has(botId) || autoPending.has(botId) || materializing.has(botId) || takingOver.has(botId)
        || retiring.has(botId) || moves.has(botId)) return { ok: false, code: 'BUSY' };
      const actor = activeActor(botId);
      const ownsHome = () => {
        const current = activeActor(botId);
        const entry = state.bot(botId);
        return current && current.id === actor?.id && current.homeDeviceId === self && (!entry || entry.actorId === current.id)
          && !runtime.isShadowed(botId) && !entry?.retireConflict && !entry?.retirePending && input.hasLocalProfile?.(botId);
      };
      const conflict = (): CompanionCloudActionResult => ({ ok: false, code: 'HOME_CONFLICT', homeDeviceId: activeActor(botId)?.homeDeviceId ?? null });
      if (!actor || !ownsHome()) return conflict();
      if (sync.read(botId).off === !enabled) return { ok: true };
      switchingSync.add(botId);
      try {
        await input.drainActorRegistration?.();
        await mirrors.exclusive(() => uploads.exclusive(async () => undefined));
        fence.assertCurrent();
        if (!ownsHome()) return conflict();
        // OLUME 云的停用会退役主体。本机暂停仅保存偏好，恢复前只读核对归属。
        if (enabled) {
          const actors = await input.api<CompanionRuntimeActor[]>('/actors');
          const matches = actors.filter(a => a.kind === 'bot' && a.externalId === botId);
          const current = matches[0];
          if (matches.length !== 1 || !current || current.disabled || current.id !== actor.id || current.homeDeviceId !== self)
            return { ok: false, code: 'HOME_CONFLICT', homeDeviceId: current?.homeDeviceId ?? null };
          if ((installId || input.installRetirement?.()) && !await readRetirementInstall(input.api, actor.id, self, installId)) return conflict();
        }
        const assertCurrent = () => {
          fence.assertCurrent();
          if (!ownsHome()) throw new Error('HOME_CHANGED');
        };
        assertCurrent();
        const at = Date.now();
        await write(botId, enabled, at, assertCurrent);
        fence.assertCurrent();
        sync.set(botId, enabled ? { off: false, since: at } : { ...sync.read(botId), off: true });
        invalidateBinding(botId);
      } catch (error) {
        return live() && !ownsHome() ? conflict() : actionFailure(error);
      } finally {
        switchingSync.delete(botId);
        publish();
      }
      if (enabled) {
        await input.refresh?.().catch(() => undefined);
        uploads.kick(botId);
        mirrors.kick(botId);
      }
      return { ok: true };
    },

    isLocalOnly: localOnly,
    localOnly: () => (input.cloudSync?.offIds() ?? []).map(botId => ({ botId })),

    async searchOtherRooms(query, { teammateId, excludeBotId, filter }) {
      const others = (input.actors?.() ?? []).flatMap(actor => {
        if (actor.kind !== 'bot' || actor.disabled || actor.homeDeviceId === input.selfDeviceId
          || actor.externalId === excludeBotId || (teammateId && actor.externalId !== teammateId)) return [];
        const room = historyRoom(actor.externalId);
        return room ? [room] : [];
      });
      const result = await searchCompanionRooms(input.api, others, query, filter, { reportFailure: reportRoomScanFailure });
      const allowed = new Set(others.filter(room => room.current()).map(room => room.externalId));
      return {
        hits: result.hits.filter(hit => allowed.has(hit.teammateId)),
        failed: result.failed.filter(row => allowed.has(row.teammateId)),
        incomplete: result.incomplete || allowed.size !== others.length,
      };
    },

    async searchOwnRoom(botId, query, filter) {
      const room = historyRoom(botId);
      if (!room) return null;
      const result = await searchCompanionRooms(input.api, [room], query, filter, { reportFailure: reportRoomScanFailure });
      return room.current() ? result : null;
    },

    async readOwnRoomHistory(botId, before) {
      const actor = historyRoom(botId);
      if (!actor) return null;
      const cached = roomHistoryCache.get(actor.id);
      if (cached && Date.now() - cached.at < ROOM_HISTORY_CACHE_MS
        && (before === undefined ? cached.before === undefined : cached.result.snapshotBefore === before)) return cached.result;
      const pending = roomHistoryInFlight.get(actor.id);
      if (pending && pending.before === before) return pending.result;
      const generation = roomHistoryGeneration;
      const run = readCompanionRoomHistory(input.api, actor, { before, reportFailure: reportRoomScanFailure }).then((result) => {
        if (!actor.current()) return null;
        if (!result.failed && generation === roomHistoryGeneration && roomHistoryInFlight.get(actor.id)?.result === run) {
          roomHistoryCache.set(actor.id, { at: Date.now(), before, result });
        }
        return result;
      }).finally(() => {
        if (roomHistoryInFlight.get(actor.id)?.result === run) roomHistoryInFlight.delete(actor.id);
      });
      roomHistoryInFlight.set(actor.id, { before, result: run });
      return run;
    },

    async transcript(botId, before) {
      const actor = actorOf(botId);
      if (!actor) throw new Error('COMPANION_NOT_FOUND');
      const binding = bind(actor);
      const roomId = await mirrorFor(binding.assertCurrent).ensureRoom(actor.externalId, actor.id, actor.name);
      binding.assertCurrent();
      // The room orders by arrival (older history may be uploaded later): read it whole, show it
      // by message time. The first page re-reads; older pages reuse that read.
      const cached = transcripts.get(roomId);
      const messages = before && cached && Date.now() - cached.at < TRANSCRIPT_CACHE_MS ? cached.messages
        : await readAllRoomMessages(input.api, roomId, actor.id);
      binding.assertCurrent();
      transcripts.set(roomId, { at: Date.now(), messages });
      return transcriptPageOf(messages, before ? Number(before) : undefined);
    },


    async cindyCopies() {
      if (!live()) return [];
      const copies: CompanionCindyCopy[] = [];
      for (const actor of input.actors?.() ?? []) {
        if (actor.kind !== 'bot' || actor.disabled || localOnly(actor.externalId)) continue;
        const profile = await profileOf(actor.id).catch(() => null);
        if (!localOnly(actor.externalId) && isCindyCompanion(actor.externalId, profile)) copies.push({ botId: actor.externalId, name: actor.name, homeDeviceId: actor.homeDeviceId ?? null });
      }
      return copies.length > 1 ? copies : [];
    },

    async mergeCindy(keepBotId, fromBotIds) {
      if (localOnly(keepBotId) || fromBotIds.some(localOnly)) return { ok: false, code: 'NOT_ENABLED' };
      const self = input.selfDeviceId;
      if (!self || !live()) return { ok: false, code: 'NOT_ENABLED' };
      const keep = actorOf(keepBotId);
      if (!keep?.homeDeviceId) return { ok: false, code: 'FAILED' };
      if (keep.homeDeviceId === self) return mergeHere(keepBotId, fromBotIds);
      // The kept copy runs elsewhere: its home merges (it writes the companion's files).
      const link = input.host.homeLink;
      if (!link?.merge) return { ok: false, code: 'HOME_OUTDATED' };
      const version = await link.version(keep.homeDeviceId).catch(() => 0);
      if (version === 0) return { ok: false, code: 'OFFLINE' };
      if (version < REMOTE_HAND_OVER_VERSION) return { ok: false, code: 'HOME_OUTDATED' };
      try {
        const result = await link.merge(keep.homeDeviceId, keepBotId, fromBotIds);
        await input.refresh?.().catch(() => undefined);
        publish();
        return result;
      } catch (error) {
        await input.refresh?.().catch(() => undefined);
        return actionFailure(error, 'OFFLINE') as CompanionMergeResult;
      }
    },

    async mergeCindyHere(keepBotId, fromBotIds) {
      if (!input.selfDeviceId || !live() || localOnly(keepBotId) || fromBotIds.some(localOnly)) return { ok: false, code: 'NOT_ENABLED' };
      if (actorOf(keepBotId)?.homeDeviceId !== input.selfDeviceId) return { ok: false, code: 'HOME_CONFLICT' };
      return mergeHere(keepBotId, fromBotIds);
    },

    async flushHere(botId) {
      if (!input.selfDeviceId || !live() || localOnly(botId)) return { ok: false, code: 'NOT_ENABLED' };
      return flushOwn(botId);
    },

    async attachment(botId, mediaId) {
      const actor = actorOf(botId);
      if (!actor || !input.media) throw new Error('COMPANION_NOT_FOUND');
      const binding = bind(actor);
      const roomId = await mirrorFor(binding.assertCurrent).ensureRoom(actor.externalId, actor.id, actor.name);
      binding.assertCurrent();
      const file = await input.media.download(roomId, mediaId);
      binding.assertCurrent();
      return file;
    },

    async retire(botId, options) {
      const self = input.selfDeviceId;
      const actor = actorOf(botId);
      // A demoted copy is not the companion: deleting it never touches the cloud.
      if (!self || !live() || !actor || actor.homeDeviceId !== self || runtime.isShadowed(botId)) return;
      const bound = state.bot(botId);
      if ((bound && bound.actorId !== actor.id) || activeActor(botId)?.id !== actor.id
        || autoPending.has(botId) || takingOver.has(botId) || materializing.has(botId) || moves.has(botId)) return;
      if (bound?.retireConflict) return;
      if (bound?.retirePending) return retireOwned(actor);
      if (input.installRetirement?.() === true) {
        // OLUME 既有删除确认没有跨设备清除项目的授权，默认保留。
        await retireOwned(actor, options?.keepLocalProject === false ? 'purge' : 'keep_project');
      } else {
        state.update(botId, actor.id, entry => { entry.retirePending = true; });
        await retireOwned(actor);
      }
    },

    isShadowed: botId => state.isDemoted(botId) || installOwner(botId) === 'other',
    installConfirmed(botId, expectedActorId) {
      if (!live() || installOwner(botId) !== 'mine' || state.bot(botId)?.retireConflict) return false;
      if (!input.actors) return !expectedActorId;
      const actor = activeActor(botId);
      return !!actor && actor.homeDeviceId === input.selfDeviceId && (!expectedActorId || actor.id === expectedActorId)
        && (!installId || bindings.get(botId)?.id === actor.id);
    },
    shadowIds: () => [...new Set([...state.demotedBotIds(),
      ...[...installs].flatMap(([botId, value]) => value.owner === 'other' ? [botId] : [])])].sort(),

    dispose() {
      invalidateRoomHistory();
      disposed = true;
      aborts.abort();
      uploads.dispose(); mirrors.dispose(); unsubscribe?.();
      if (active === runtime) active = null;
    },
  };
  active = runtime;
  // First pass soon after start; later passes follow the intervals and local changes.
  if (input.initialKick !== false) { uploads.kick(); mirrors.kick(); }
  return runtime;
}
