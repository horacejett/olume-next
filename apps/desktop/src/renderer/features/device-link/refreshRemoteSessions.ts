/**
 * refreshRemoteDeviceSessions —— 立即(可 await)重拉某被控设备的会话列表(bootstrap / reconcile)。
 *
 * 这是「读被控端真相」的一次性按需拉取。默认用于 listing tier 首拉、reconnect、
 * sessions:created reseed、fork / orca worker / 远程新建会话；周期 anti-entropy 也复用本函数，
 * 但使用 merge 模式，避免有界列表删除窗口外会话。
 *
 * 用 per-device epoch 防乱序:两次重拉乱序 resolve 时,旧的那次结果被丢弃(只接受最新一次),
 * 避免旧 snapshot 覆盖新 snapshot(reconcile 规则)。
 *
 * 瞬态重试(2026-06 真机实测修复):被控端刚上线那一刻,它宣布「在线/可被控」可能**早于**
 * 自身 localDb 迁移完成 —— 此时控制端 listing tier 首拉 `local-db:sessions:list` 会撞
 * 「DbClient not ready」,旧实现静默放弃、永不重试 → 控制端一直显示「设备在、但没有会话」。
 * 现在对一组**瞬态**错误(DbClient 未就绪 / 本机链路未连 / 目标暂离线 / invoke 超时)做有限退避
 * 重试,覆盖被控端启动窗口;对**永久**错误(被控开关关 / channel 不允许)立即放弃,不空转。
 */

import { remoteProjectAliases } from './remoteProjectAliases';
import { MAPPED_REMOTE_TRANSIENT_ERROR_MARKERS } from '@cindy/maker-shared/agent-task';
import { sessionListProjectMutes } from '../../../shared/mirrorCacheSessionList';
import { projectScheduleSidebarIndex } from '../scheduler/lib/projectScheduleSidebarIndex';
import { parseScheduleBindings } from '../scheduler/lib/scheduleBindingIndex';
import type { ScheduleSidebarIndexSnapshot } from '../scheduler/lib/scheduleSidebarIndexRuns';
import type { Session } from '@/lib/ccAgent.types';
import { createLogger } from '@/lib/logger';
import { extractIpcError, extractRemoteOptionalReadMiss } from '@/utils/ipcError';
import { readSessionBatch, isSessionListRow as isRemoteSessionListSession } from '@/lib/sessionBatchRead';
import { remoteProjectsStore, type RemoteSessionStatus } from './remoteProjectsStore';
import { removeRemoteSessionActivityEntry } from './remoteSessionActivityStore';
import { unresponsiveDevicesStore } from './unresponsiveDevicesStore';
import { untrustedTransportDevicesStore } from './untrustedTransportDevicesStore';
import {
  capturePeerUpstreamAttempt,
  clearPeerUpstreamDisconnected,
  isPeerUpstreamDisconnectedError,
  isPeerUpgradingError,
  isRemoteChannelBackedOff,
  markRemoteChannelUnsupported,
  recordPeerUpstreamDisconnected,
  recordRemoteSessionListRejection,
  remoteSessionSyncResumeGeneration,
} from './remoteChannelBackoff';
import type { CachedDeviceSessionsSnapshot } from './mirrorCacheClient';

const log = createLogger('device-link-refresh');

/**
 * 把 store 当前的全部设备分片摊成可缓存的快照(字段瘦身与 live 态剔除在 main 侧
 * 白名单里做,见 mirrorCacheStore.coerceCachedSession)。
 *
 * 用 `getAllDeviceIds()` 而不是 `getDeviceIds()`:后者只返回 **connected** 分片,于是
 * 「A 设备离线、B 设备刚完成 refresh」时这次整份回写会把 A 从缓存里抹掉,下次冷启动就
 * 再也恢复不出那台离线设备和它的会话 —— 而离线可见恰恰是这份缓存存在的理由
 * (review: codex P1)。断连分片是**有意保留**的,快照必须带上它们。
 */
export function collectSessionListSnapshot(): CachedDeviceSessionsSnapshot[] {
  const snapshots = remoteProjectAliases.getSnapshot();
  return remoteProjectsStore.getAllDeviceIds().map((deviceId) => {
    const sessions = [...remoteProjectsStore.getDeviceSessions(deviceId)];
    const projectAliases = sessionListProjectMutes(snapshots.get(deviceId), sessions);
    return {
      deviceId,
      deviceName: remoteProjectsStore.getDeviceName(deviceId) ?? deviceId,
      sessions,
      ...(projectAliases ? { projectAliases } : {}),
    };
  });
}

/** 与 listing tier 的拉取上限一致(useDeviceLinkRemoteProjects 的 LIST_LIMIT)。 */
const LIST_LIMIT = 200;

/** 与本地侧栏 / local-db:sessions:list 的现行产品上限一致。 */
const ARCHIVED_LIST_LIMIT = 1000;

/** 满窗口时每轮最多补查多少个缺席缓存 id，避免退化成无界 N+1。 */
const MISSING_STATUS_PROBE_LIMIT = 8;

/** 默认重试次数(含首次):退避 250→500→1000→2000→3000ms,总窗口 ~6.75s,覆盖被控端冷启动迁移。 */
const DEFAULT_MAX_ATTEMPTS = 6;

/**
 * 超时类失败(DEVICE_LINK_TIMEOUT)的独立预算(含首次):超时不是快速失败——每次都
 * 吃满隧道超时(sessions:list 现为 12s)。按 DEFAULT_MAX_ATTEMPTS 重试的话,一轮对账
 * 最坏连打 6 个满超时请求(2026-08 弱网实测:30s 超时时代一轮 ~187s,单日 2253 次超时
 * 堆成请求风暴)。超时说明链路不通,原地重试大概率还是超时:只再试 1 次,其余交给
 * 下一轮 reconciler / push / 熔断探测兜底。DbClient not ready 等毫秒级快速失败仍走
 * 完整预算(它们才是这条重试链的原始动机:覆盖被控端冷启动迁移窗口)。
 */
const MAX_TIMEOUT_ATTEMPTS = 2;

const INTERACTIVE_SCHEDULE_READ_MAX_ATTEMPTS = 3;

/** 超时标记(renderer 看到的是 main IPC 层映射后的码,见 TRANSIENT_MARKERS 注释)。 */
const SLOW_TRANSIENT_MARKERS = [
  'DEVICE_LINK_TIMEOUT',
  'expired before dispatch',
  'expired before session dispatch',
  'expired before socket write',
  'timed out before socket write',
] as const;

function isSlowTransientError(message: string): boolean {
  return SLOW_TRANSIENT_MARKERS.some((marker) => message.includes(marker));
}

/** 永久错误标记:命中即立即放弃(被控开关关 / channel 不在白名单)—— 重试也不会变。 */
const PERMANENT_MARKERS = ['REMOTE_DISABLED', 'CHANNEL_NOT_ALLOWED'] as const;

/**
 * 「访问已被撤销」标记(被控端逐设备黑名单)。bootstrap 期间被撤销(subscribe 已成功、list 被拒)时,
 * 这是个**语义性终态**,不能像普通永久错误那样静默 give-up —— 调用方需据此 handleRevoked(移除设备 +
 * 标记已撤销),否则会继续预取能力并清掉撤销标记,等于无视被控端的明确拒绝。renderer 实际看到的是 main
 * IPC 层映射后的 `[DEVICE_LINK_ACCESS_REVOKED]`(原始 DeviceLinkError('ACCESS_REVOKED') 经映射而来)。
 */
const ACCESS_REVOKED_MARKER = 'DEVICE_LINK_ACCESS_REVOKED';

/**
 * 该远程错误是否「瞬态、值得重试」。永久错误优先(命中即不重试);否则仅当命中已知瞬态标记
 * 才重试,未知错误一律不重试(避免对真正的失败空转)。纯函数,便于单测。
 */
export function isTransientRemoteError(message: string): boolean {
  if (PERMANENT_MARKERS.some((m) => message.includes(m))) return false;
  return MAPPED_REMOTE_TRANSIENT_ERROR_MARKERS.some((m) => message.includes(m));
}

function parseRemoteSessionList(value: unknown, expectedStatus: RemoteSessionStatus): Session[] {
  if (
    !Array.isArray(value) ||
    !value.every((session) => isRemoteSessionListSession(session, expectedStatus))
  ) {
    throw new Error('Invalid remote sessions response');
  }
  // local-db:sessions:list 是跨版本的列表投影；旧端允许缺少新版 Session 的附加字段。
  // 上面的 guard 锁住列表渲染与分组所需的最低形状，store 继续沿用既有 Session 镜像类型。
  return value as unknown as Session[];
}

/** 退避:250ms 起指数增长,封顶 3000ms。 */
function backoffMs(attempt: number): number {
  return Math.min(250 * 2 ** attempt, 3000);
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface RefreshOptions {
  scope?: 'sessions' | 'schedule' | 'both';
  /** 注入式 sleep(测试用,默认真实 setTimeout)。 */
  sleep?: (ms: number) => Promise<void>;
  /** 最大尝试次数(含首次),默认 DEFAULT_MAX_ATTEMPTS。 */
  maxAttempts?: number;
  /** sessions:list 始终有界，默认 merge；仅已知完整的调用方才可显式 replace。 */
  snapshotMode?: 'replace' | 'merge';
  /** 要读取的远程状态桶；默认 active，archived 仅由侧栏筛选按需触发。 */
  status?: RemoteSessionStatus;
  /** 周期 tick 可弱合并到任意在途 refresh；事件型 refresh 默认强语义补跑。 */
  coalescingMode?: 'strong' | 'weak';
  background?: boolean;
}

/**
 * 重拉结果:
 *  - `ok`:成功落地最新快照;
 *  - `revoked`:被控端在 bootstrap 期间撤销了访问权限 → 调用方应 handleRevoked;
 *  - `superseded`:断连 / 清理等外部状态变化使本次快照失效 → 不是请求失败,等待后续重连;
 *  - `gave-up`:瞬态重试耗尽 / 永久非撤销错误 → 调用方照常收尾(push / reconnect 会兜底补上)。
 */
export type RefreshResult = 'ok' | 'revoked' | 'superseded' | 'gave-up';

type RemoteScheduleIndex = ReturnType<typeof projectScheduleSidebarIndex>;

interface RefreshTask {
  promise: Promise<RefreshResult>;
  lifecycleEpoch: number;
  rerun: boolean;
  rerunEpoch?: number;
  name?: string;
  opts: RefreshOptions;
}

type ScheduleRefreshOptions = Pick<RefreshOptions, 'sleep' | 'maxAttempts' | 'coalescingMode'> & {
  tolerateIndexFailure?: boolean;
  includeBindings?: boolean;
  background?: boolean;
  maxTimeoutAttempts?: number;
};

interface ScheduleRefreshOutcome {
  result: RefreshResult;
  index?: RemoteScheduleIndex;
  error?: unknown;
  failure?: 'optional-index';
}

interface ScheduleRefreshTask {
  promise: Promise<ScheduleRefreshOutcome>;
  lifecycleEpoch: number;
  rerun: boolean;
  rerunEpoch?: number;
  opts: ScheduleRefreshOptions;
}

const refreshTasks = new Map<string, RefreshTask>();
const scheduleRefreshTasks = new Map<string, ScheduleRefreshTask>();

let scheduleIndexReadSeq = 0;
const lastScheduleIndexRead = new Map<string, { seq: number; startedAt: number }>();

export function remoteScheduleIndexLastRead(deviceId: string): { seq: number; startedAt: number } | undefined {
  return lastScheduleIndexRead.get(deviceId);
}

export function remoteScheduleIndexReadSeq(): number {
  return scheduleIndexReadSeq;
}

function refreshTaskKey(deviceId: string, status: RemoteSessionStatus): string {
  return `${deviceId}\u0000${status}`;
}

/**
 * 满窗口缺席行的轮询队列(per-device + status)。不能用 snapshot epoch 推导数组下标：前一轮
 * 确认终态并移除候选后，数组会收缩，重算下标会跳过紧邻项。队列在每轮开始时与当前
 * missing ids 对账，保留旧轮询顺序、移除已不缺席项，并把新缺席项追加到队尾。
 */
const missingStatusProbeQueues = new Map<string, string[]>();

function reconcileMissingStatusProbeQueue(
  queueKey: string,
  missingSessionIds: readonly string[],
): string[] {
  if (missingSessionIds.length === 0) {
    missingStatusProbeQueues.delete(queueKey);
    return [];
  }
  const missingIds = new Set(missingSessionIds);
  const previous = missingStatusProbeQueues.get(queueKey) ?? [];
  const queuedIds = new Set<string>();
  const queue: string[] = [];
  for (const sessionId of previous) {
    if (!missingIds.has(sessionId) || queuedIds.has(sessionId)) continue;
    queuedIds.add(sessionId);
    queue.push(sessionId);
  }
  for (const sessionId of missingSessionIds) {
    if (queuedIds.has(sessionId)) continue;
    queuedIds.add(sessionId);
    queue.push(sessionId);
  }
  missingStatusProbeQueues.set(queueKey, queue);
  return queue;
}

export async function readRemoteScheduleIndex(
  deviceId: string,
  scheduling?: { background?: boolean },
) {
  const raw = scheduling?.background === undefined
    ? await window.electronAPI.deviceLink.invoke(deviceId, 'maker:schedule:list-sidebar-index-runs', [])
    : await window.electronAPI.deviceLink.invoke(
        deviceId,
        'maker:schedule:list-sidebar-index-runs',
        [],
        { background: scheduling.background },
      );
  const snapshot = raw as Partial<ScheduleSidebarIndexSnapshot> | null;
  if (!Array.isArray(snapshot?.runs)) throw new Error('Invalid remote schedule index');
  return { index: projectScheduleSidebarIndex(snapshot.runs), policies: snapshot.inflightPolicies };
}

export type ReadAndSyncRemoteScheduleIndexResult =
  | { status: 'ok'; index: RemoteScheduleIndex }
  | { status: 'superseded' };

export async function readAndSyncRemoteScheduleIndex(
  deviceId: string,
): Promise<ReadAndSyncRemoteScheduleIndexResult> {
  if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) {
    throw new Error('DEVICE_UNRESPONSIVE');
  }
  const lifecycleEpoch = remoteProjectsStore.getDeviceLifecycleEpoch(deviceId);
  const readOnce = () =>
    refreshRemoteDeviceSchedule(deviceId, {
      includeBindings: false,
      maxAttempts: INTERACTIVE_SCHEDULE_READ_MAX_ATTEMPTS,
      maxTimeoutAttempts: 1,
      tolerateIndexFailure: false,
      background: false,
    });
  let outcome = await readOnce();
  if (
    outcome.result === 'superseded' &&
    remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) === lifecycleEpoch &&
    remoteProjectsStore.getDeviceIds().includes(deviceId)
  ) {
    outcome = await readOnce();
  }
  if (outcome.result === 'ok' && outcome.index) {
    return { status: 'ok', index: outcome.index };
  }
  if (outcome.result === 'superseded') {
    return { status: 'superseded' };
  }
  if (outcome.error !== undefined) throw outcome.error;
  throw new Error(
    outcome.result === 'revoked' ? `[${ACCESS_REVOKED_MARKER}]` : 'DEVICE_UNRESPONSIVE',
  );
}

export async function refreshRemoteDeviceSessions(
  deviceId: string,
  name?: string,
  opts: RefreshOptions = {},
): Promise<RefreshResult> {
  if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return 'gave-up';
  if (opts.scope === 'schedule') {
    return (await refreshRemoteScheduleMirror(deviceId, opts)).result;
  }
  if (opts.scope !== 'both') {
    return refreshRemoteDeviceSessionsOnly(deviceId, name, opts);
  }
  const lifecycleEpoch = remoteProjectsStore.getDeviceLifecycleEpoch(deviceId);
  const sessionsResult = await refreshRemoteDeviceSessionsOnly(deviceId, name, opts);
  if (sessionsResult !== 'ok') return sessionsResult;
  if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== lifecycleEpoch) return 'superseded';
  if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return 'gave-up';
  const scheduleOutcome = await refreshRemoteDeviceSchedule(deviceId, {
    sleep: opts.sleep,
    maxAttempts: opts.maxAttempts,
    coalescingMode: opts.coalescingMode,
    tolerateIndexFailure: true,
    includeBindings: true,
  });
  if (scheduleOutcome.result === 'revoked' || scheduleOutcome.result === 'superseded') return scheduleOutcome.result;
  if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return 'gave-up';
  return scheduleOutcome.failure === 'optional-index' ? 'ok' : scheduleOutcome.result;
}

async function refreshRemoteDeviceSessionsOnly(
  deviceId: string,
  name?: string,
  opts: RefreshOptions = {},
): Promise<RefreshResult> {
  if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return 'gave-up';
  const status = opts.status ?? 'active';
  const taskKey = refreshTaskKey(deviceId, status);
  const lifecycleEpoch = remoteProjectsStore.getDeviceLifecycleEpoch(deviceId);
  const existing = refreshTasks.get(taskKey);
  if (existing) {
    if (existing.lifecycleEpoch !== lifecycleEpoch) {
      await existing.promise;
      if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== lifecycleEpoch)
        return 'superseded';
      return refreshRemoteDeviceSessionsOnly(deviceId, name, opts);
    }
    const requestedSnapshotMode = opts.snapshotMode ?? 'merge';
    if (opts.coalescingMode === 'weak') return existing.promise;

    existing.rerun = true;
    existing.name = name ?? existing.name;
    existing.opts = {
      ...existing.opts,
      ...opts,
      scope: 'sessions',
      snapshotMode:
        (existing.opts.snapshotMode ?? 'merge') === 'replace' || requestedSnapshotMode === 'replace'
          ? 'replace'
          : 'merge',
      coalescingMode: undefined,
    };
    existing.rerunEpoch = remoteProjectsStore.nextSnapshotEpoch(deviceId, status);
    return existing.promise;
  }

  const task: RefreshTask = {
    promise: Promise.resolve('gave-up'),
    lifecycleEpoch,
    rerun: false,
    name,
    opts: { ...opts, scope: 'sessions' },
  };
  refreshTasks.set(taskKey, task);
  task.promise = drainRefreshTask(deviceId, taskKey, task);
  return task.promise;
}

async function drainRefreshTask(
  deviceId: string,
  taskKey: string,
  task: RefreshTask,
): Promise<RefreshResult> {
  let result: RefreshResult = 'gave-up';
  try {
    do {
      if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== task.lifecycleEpoch)
        return 'superseded';
      task.rerun = false;
      result = await runRefreshRemoteDeviceSessions(deviceId, task.name, task.opts);
      if (result === 'revoked') return result;
      if (
        task.rerun &&
        task.rerunEpoch !== undefined &&
        !remoteProjectsStore.isLatestSnapshotEpoch(deviceId, task.rerunEpoch, task.opts.status ?? 'active')
      ) {
        return 'superseded';
      }
    } while (task.rerun);
    return result;
  } finally {
    if (refreshTasks.get(taskKey) === task) refreshTasks.delete(taskKey);
  }
}

export function refreshRemoteScheduleMirror(
  deviceId: string,
  opts: Pick<RefreshOptions, 'sleep' | 'maxAttempts' | 'coalescingMode'> & {
    background?: boolean;
    includeBindings?: boolean;
    maxTimeoutAttempts?: number;
  } = {},
): Promise<ScheduleRefreshOutcome> {
  return refreshRemoteDeviceSchedule(deviceId, opts);
}

async function refreshRemoteDeviceSchedule(
  deviceId: string,
  opts: ScheduleRefreshOptions = {},
): Promise<ScheduleRefreshOutcome> {
  if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return { result: 'gave-up' };
  const lifecycleEpoch = remoteProjectsStore.getDeviceLifecycleEpoch(deviceId);
  const existing = scheduleRefreshTasks.get(deviceId);
  if (existing) {
    if (existing.lifecycleEpoch !== lifecycleEpoch) {
      await existing.promise;
      if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== lifecycleEpoch)
        return { result: 'superseded' };
      return refreshRemoteDeviceSchedule(deviceId, opts);
    }
    const prevAttempts = existing.opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const nextAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const prevTimeoutAttempts = existing.opts.maxTimeoutAttempts ?? MAX_TIMEOUT_ATTEMPTS;
    const nextTimeoutAttempts = opts.maxTimeoutAttempts ?? MAX_TIMEOUT_ATTEMPTS;
    const priorityOf = (background: boolean | undefined) =>
      background === false ? 2 : background === true ? 0 : 1;
    const existingPriority = priorityOf(existing.opts.background);
    const nextPriority = priorityOf(opts.background);
    const mergedPriority = Math.max(existingPriority, nextPriority);
    const useNextBudgets = nextPriority > existingPriority;
    const samePriority = existingPriority === nextPriority;
    const mergedAttempts = samePriority
      ? (mergedPriority === 2 ? Math.min(prevAttempts, nextAttempts) : Math.max(prevAttempts, nextAttempts))
      : useNextBudgets ? nextAttempts : prevAttempts;
    const mergedTimeoutAttempts = samePriority
      ? (mergedPriority === 2
        ? Math.min(prevTimeoutAttempts, nextTimeoutAttempts)
        : Math.max(prevTimeoutAttempts, nextTimeoutAttempts))
      : useNextBudgets ? nextTimeoutAttempts : prevTimeoutAttempts;
    const prevBindings = existing.opts.includeBindings ?? true;
    const nextBindings = opts.includeBindings ?? true;
    const mergedBindings = prevBindings || nextBindings;
    if (opts.coalescingMode === 'weak') {
      const coversRequest =
        (opts.includeBindings === false || existing.opts.includeBindings !== false) &&
        (opts.tolerateIndexFailure || !existing.opts.tolerateIndexFailure) &&
        (opts.background !== false || existing.opts.background === false) &&
        prevAttempts >= nextAttempts &&
        prevTimeoutAttempts >= nextTimeoutAttempts;
      if (coversRequest) return existing.promise;
      const outcome = await existing.promise;
      if (outcome.result === 'revoked' || outcome.result === 'superseded') return outcome;
      if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== lifecycleEpoch)
        return { result: 'superseded' };
      return refreshRemoteDeviceSchedule(deviceId, opts);
    }

    if (nextBindings && !prevBindings) {
      const outcome = await existing.promise;
      if (outcome.result === 'revoked' || outcome.result === 'superseded') return outcome;
      if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== lifecycleEpoch)
        return { result: 'superseded' };
      return refreshRemoteDeviceSchedule(deviceId, opts);
    }

    existing.rerun = true;
    Object.assign(existing.opts, {
      sleep: opts.sleep ?? existing.opts.sleep,
      maxAttempts: mergedAttempts,
      maxTimeoutAttempts: mergedTimeoutAttempts,
      background: mergedPriority === 2 ? false : mergedPriority === 1 ? undefined : true,
      coalescingMode: undefined,
      tolerateIndexFailure: Boolean(existing.opts.tolerateIndexFailure && opts.tolerateIndexFailure),
      includeBindings: mergedBindings,
    });
    existing.rerunEpoch = remoteProjectsStore.nextScheduleSnapshotEpoch(deviceId);
    return existing.promise;
  }

  const task: ScheduleRefreshTask = {
    promise: Promise.resolve({ result: 'gave-up' }),
    lifecycleEpoch,
    rerun: false,
    opts: { ...opts },
  };
  scheduleRefreshTasks.set(deviceId, task);
  task.promise = drainScheduleRefreshTask(deviceId, task);
  return task.promise;
}

async function drainScheduleRefreshTask(
  deviceId: string,
  task: ScheduleRefreshTask,
): Promise<ScheduleRefreshOutcome> {
  let outcome: ScheduleRefreshOutcome = { result: 'gave-up' };
  try {
    do {
      if (remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) !== task.lifecycleEpoch)
        return { result: 'superseded' };
      task.rerun = false;
      outcome = await runRefreshRemoteDeviceSchedule(deviceId, task.opts);
      if (outcome.result === 'revoked') return outcome;
      if (
        task.rerun &&
        task.rerunEpoch !== undefined &&
        !remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, task.rerunEpoch)
      ) {
        return { result: 'superseded' };
      }
    } while (task.rerun);
    return outcome;
  } finally {
    if (scheduleRefreshTasks.get(deviceId) === task) scheduleRefreshTasks.delete(deviceId);
  }
}

async function probeMissingSessionStatuses(
  deviceId: string,
  epoch: number,
  missingSessionIds: readonly string[],
  status: RemoteSessionStatus,
): Promise<void> {
  const queueKey = refreshTaskKey(deviceId, status);
  const queue = reconcileMissingStatusProbeQueue(queueKey, missingSessionIds);
  if (queue.length === 0) return;
  const count = Math.min(MISSING_STATUS_PROBE_LIMIT, queue.length);
  const candidates = queue.slice(0, count);
  const snapshots = new Map(
    remoteProjectsStore.getDeviceSessions(deviceId).map((session) => [session.id, session]),
  );
  const results = await readSessionBatch(candidates, deviceId);
  // 更强的 refresh / remove / disconnect 已使本轮失效时，不应用迟到的补查结果。
  if (!remoteProjectsStore.isLatestSnapshotEpoch(deviceId, epoch, status)) return;
  const terminalIds = new Set<string>();
  for (const result of results) {
    // A live push accepted while this GET was in flight is newer than its
    // snapshot. Do not roll its model/status back; the next tick can reconcile.
    const current = remoteProjectsStore
      .getDeviceSessions(deviceId)
      .find((session) => session.id === result.sessionId);
    if (current !== snapshots.get(result.sessionId)) continue;
    if (result.errorCode === 'NOT_FOUND') {
      terminalIds.add(result.sessionId);
      remoteProjectsStore.applyPatch(deviceId, result.sessionId, { status: 'deleted' });
      removeRemoteSessionActivityEntry(result.sessionId, deviceId);
      continue;
    }
    if (!result.value || typeof result.value !== 'object') continue;
    const session = result.value as Partial<Session>;
    if (session.id !== result.sessionId) continue;
    if (session.status === 'deleted' || (status === 'active' && session.status === 'archived')) {
      terminalIds.add(result.sessionId);
      remoteProjectsStore.applyPatch(deviceId, result.sessionId, {
        status: session.status,
        updatedAt: session.updatedAt,
      });
      removeRemoteSessionActivityEntry(result.sessionId, deviceId);
      continue;
    }
    // sessions:get 返回缺席行时同样是权威快照，回填 title / pinnedAt / model 等
    // 元数据；否则丢失 patched push 后会永久保留旧字段。
    if (session.status !== status) terminalIds.add(result.sessionId);
    remoteProjectsStore.applyPatch(deviceId, result.sessionId, { ...session });
  }
  const nextQueue = [
    ...queue.slice(count),
    ...candidates.filter((sessionId) => !terminalIds.has(sessionId)),
  ];
  if (nextQueue.length === 0) {
    missingStatusProbeQueues.delete(queueKey);
  } else {
    missingStatusProbeQueues.set(queueKey, nextQueue);
  }
}

async function runRefreshRemoteDeviceSessions(
  deviceId: string,
  name?: string,
  opts: RefreshOptions = {},
): Promise<RefreshResult> {
  const sleep = opts.sleep ?? realSleep;
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const status = opts.status ?? 'active';
  const listLimit = status === 'archived' ? ARCHIVED_LIST_LIMIT : LIST_LIMIT;
  const deviceName = name ?? remoteProjectsStore.getDeviceName(deviceId) ?? deviceId;
  const epoch = remoteProjectsStore.nextSnapshotEpoch(deviceId, status);
  const resumeGeneration = remoteSessionSyncResumeGeneration(deviceId);
  let timeoutAttempts = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return 'gave-up';
    // 被一次更新的重拉取代(期间又发起了新的 refresh)→ 停手,交给那一次(也避免无谓重试)。
    if (!remoteProjectsStore.isLatestSnapshotEpoch(deviceId, epoch, status)) return 'superseded';
    let listRejection: unknown;
    const upstreamFence = capturePeerUpstreamAttempt(deviceId);
    try {
      if (opts.scope !== 'schedule') {
        const value = await window.electronAPI.deviceLink.invoke(
          deviceId,
          'local-db:sessions:list',
          [
            listLimit,
            status,
            {
              includePinned: true,
              // 周期 tick 保持单飞；created / bootstrap 等事件重拉必须绕开写前查询。
              ...(opts.coalescingMode === 'weak' ? {} : { fresh: true }),
            },
          ],
          { background: status === 'archived' || opts.coalescingMode === 'weak' },
        ).catch((error: unknown) => {
          listRejection = error;
          throw error;
        });
        // 乱序保护:本次拉取已不是最新一次 → 丢弃,别覆盖更新的结果。
        if (!remoteProjectsStore.isLatestSnapshotEpoch(deviceId, epoch, status))
          return 'superseded';
        const sessions = parseRemoteSessionList(value, status);
        clearPeerUpstreamDisconnected(deviceId);
        // Companions are fetched by resource:get + sessions:get, not by the
        // ordinary task list. Keep their live state and reconcile them by id,
        // even when the ordinary list is empty or is a full replacement.
        const incomingIds = new Set(sessions.map((session) => session.id));
        const missingSessions = remoteProjectsStore
          .getDeviceSessions(deviceId, status)
          .filter((session) => !incomingIds.has(session.id));
        const missingCompanionIds = missingSessions
          .filter((session) => session.source === 'bot')
          .map((session) => session.id);
        if ((opts.snapshotMode ?? 'merge') === 'merge') {
          const missingSessionIds = missingSessions.map((session) => session.id);
          // archived 使用与本地侧栏一致的 1000 条产品窗口，可直接替换并清掉断线期间的
          // 删除 / 取消归档陈旧行；active 仍保持 200 条轻量窗口，满窗时有界补查缺席缓存。
          if (status === 'archived' || sessions.length < LIST_LIMIT) {
            if (status === 'active') {
              for (const session of missingSessions) {
                if (session.source !== 'bot')
                  removeRemoteSessionActivityEntry(session.id, deviceId);
              }
            }
            remoteProjectsStore.setDeviceSessions(deviceId, deviceName, sessions, status);
            await probeMissingSessionStatuses(deviceId, epoch, missingCompanionIds, status);
          } else {
            remoteProjectsStore.mergeDeviceSessions(deviceId, deviceName, sessions, status);
            if (status === 'active') {
              await probeMissingSessionStatuses(deviceId, epoch, missingSessionIds, status);
            }
          }
        } else {
          remoteProjectsStore.setDeviceSessions(deviceId, deviceName, sessions, status);
          await probeMissingSessionStatuses(deviceId, epoch, missingCompanionIds, status);
        }
      }
      if (!remoteProjectsStore.isLatestSnapshotEpoch(deviceId, epoch, status)) return 'superseded';
      return remoteProjectsStore.isLatestSnapshotEpoch(deviceId, epoch, status)
        ? 'ok'
        : 'superseded';
    } catch (err) {
      if (!remoteProjectsStore.isLatestSnapshotEpoch(deviceId, epoch, status)) {
        return 'superseded';
      }
      const message = err instanceof Error ? err.message : String(err);
      // 访问被撤销:语义性终态,不重试、也不静默 give-up —— 让调用方 handleRevoked(见 ACCESS_REVOKED_MARKER)。
      if (message.includes(ACCESS_REVOKED_MARKER)) {
        log.debug(`refreshRemoteDeviceSessions access revoked for ${deviceId.slice(0, 8)}`);
        return 'revoked';
      }
      if (err === listRejection) {
        recordRemoteSessionListRejection(deviceId, err, resumeGeneration);
      }
      if (isPeerUpstreamDisconnectedError(err)) {
        if (err === listRejection) {
          recordPeerUpstreamDisconnected(deviceId, err, upstreamFence);
        }
        log.debug(`refreshRemoteDeviceSessions peer upstream disconnected for ${deviceId.slice(0, 8)}`, err);
        return 'gave-up';
      }
      if (isSlowTransientError(message)) timeoutAttempts++;
      const canRetry =
        attempt < maxAttempts - 1 &&
        timeoutAttempts < MAX_TIMEOUT_ATTEMPTS &&
        isTransientRemoteError(message);
      if (!canRetry) {
        if (err === listRejection && isPeerUpgradingError(err)) {
          recordPeerUpstreamDisconnected(deviceId, err, upstreamFence, { includeUpgrading: true });
        }
        log.debug(`refreshRemoteDeviceSessions gave up for ${deviceId.slice(0, 8)}`, err);
        return 'gave-up';
      }
      log.debug(
        `refreshRemoteDeviceSessions transient for ${deviceId.slice(0, 8)} (attempt ${attempt + 1}/${maxAttempts}), retrying`,
        message,
      );
      await sleep(backoffMs(attempt));
    }
  }
  return 'gave-up';
}

function scheduleDeviceFailure(error: unknown): 'revoked' | 'gave-up' | undefined {
  const code = extractIpcError(error)?.code;
  if (code === ACCESS_REVOKED_MARKER || String(error).includes(ACCESS_REVOKED_MARKER)) return 'revoked';
  if (code === 'DEVICE_LINK_DEVICE_UNRESPONSIVE') return 'gave-up';
  if (isPeerUpstreamDisconnectedError(error)) return 'gave-up';
  return undefined;
}

async function runRefreshRemoteDeviceSchedule(
  deviceId: string,
  opts: ScheduleRefreshOptions = {},
): Promise<ScheduleRefreshOutcome> {
  const sleep = opts.sleep ?? realSleep;
  const includeBindings = opts.includeBindings !== false;
  const epoch = remoteProjectsStore.nextScheduleSnapshotEpoch(deviceId);
  let timeoutAttempts = 0;

  for (let attempt = 0; attempt < (opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS); attempt++) {
    if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return { result: 'gave-up' };
    if (!remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, epoch))
      return { result: 'superseded' };
    let optionalIndexFailure = false;
    const indexUpstreamFence = capturePeerUpstreamAttempt(deviceId);
    let upstreamFence = indexUpstreamFence;
    try {
      const lifecycleEpoch = remoteProjectsStore.getDeviceLifecycleEpoch(deviceId);
      let scheduleIndexError: unknown;
      let committedIndex: RemoteScheduleIndex | undefined;
      if (isRemoteChannelBackedOff(deviceId, 'maker:schedule:list-sidebar-index-runs', lifecycleEpoch)) {
        scheduleIndexError = new Error('[DEVICE_LINK_CHANNEL_NOT_ALLOWED] cached unsupported');
      } else {
        const pendingIndex = remoteProjectsStore.beginDeviceScheduleIndexRead(deviceId);
        try {
          const indexRead = { seq: ++scheduleIndexReadSeq, startedAt: Date.now() };
          const { index, policies } = await readRemoteScheduleIndex(
            deviceId,
            opts.background !== undefined ? { background: opts.background } : undefined,
          );
          if (!remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, epoch))
            return { result: 'superseded' };
          if (!pendingIndex.commit(index, policies)) return { result: 'superseded' };
          clearPeerUpstreamDisconnected(deviceId);
          committedIndex = index;
          if (indexRead.seq > (lastScheduleIndexRead.get(deviceId)?.seq ?? 0)) {
            lastScheduleIndexRead.set(deviceId, indexRead);
          }
        } catch (error) {
          if (scheduleDeviceFailure(error)) throw error;
          if (extractRemoteOptionalReadMiss(error, 'maker:schedule:list-sidebar-index-runs') !== null) {
            markRemoteChannelUnsupported(
              deviceId,
              'maker:schedule:list-sidebar-index-runs',
              lifecycleEpoch,
            );
          }
          scheduleIndexError = error;
          log.debug('remote schedule index unavailable');
        } finally {
          pendingIndex.release();
        }
      }
      if (
        includeBindings &&
        !isRemoteChannelBackedOff(deviceId, 'maker:schedule:list', lifecycleEpoch)
      ) {
        try {
          if (!remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, epoch))
            return { result: 'superseded' };
          if (unresponsiveDevicesStore.has(deviceId) || untrustedTransportDevicesStore.has(deviceId)) return { result: 'gave-up' };
          upstreamFence = capturePeerUpstreamAttempt(deviceId);
          const raw = await window.electronAPI.deviceLink.invoke(
            deviceId, 'maker:schedule:list', [null, { sessionBindings: true }],
          );
          if (!remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, epoch))
            return { result: 'superseded' };
          clearPeerUpstreamDisconnected(deviceId);
          remoteProjectsStore.setDeviceScheduleBindings(deviceId, parseScheduleBindings(raw));
        } catch (error) {
          if (scheduleDeviceFailure(error)) throw error;
          if (extractRemoteOptionalReadMiss(error, 'maker:schedule:list') !== null) {
            markRemoteChannelUnsupported(deviceId, 'maker:schedule:list', lifecycleEpoch);
          }
          log.debug('remote schedule bindings unavailable');
        }
      }
      if (scheduleIndexError && !opts.tolerateIndexFailure) {
        optionalIndexFailure = true;
        upstreamFence = indexUpstreamFence;
        throw scheduleIndexError;
      }
      return remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, epoch)
        ? { result: 'ok', index: committedIndex }
        : { result: 'superseded' };
    } catch (err) {
      if (!remoteProjectsStore.isLatestScheduleSnapshotEpoch(deviceId, epoch)) {
        return { result: 'superseded' };
      }
      const deviceFailure = scheduleDeviceFailure(err);
      if (deviceFailure) {
        if (isPeerUpstreamDisconnectedError(err)) {
          recordPeerUpstreamDisconnected(deviceId, err, upstreamFence);
        }
        return { result: deviceFailure, error: err };
      }
      const message = err instanceof Error ? err.message : String(err);
      if (isSlowTransientError(message)) timeoutAttempts++;
      const canRetry =
        attempt < (opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) - 1 &&
        timeoutAttempts < (opts.maxTimeoutAttempts ?? MAX_TIMEOUT_ATTEMPTS) &&
        isTransientRemoteError(message);
      if (!canRetry) {
        if (isPeerUpgradingError(err)) {
          recordPeerUpstreamDisconnected(deviceId, err, upstreamFence, { includeUpgrading: true });
        }
        log.debug(`refreshRemoteDeviceSchedule gave up for ${deviceId.slice(0, 8)}`, err);
        return { result: 'gave-up', error: err, ...(optionalIndexFailure ? { failure: 'optional-index' } : {}) };
      }
      log.debug(
        `refreshRemoteDeviceSchedule transient for ${deviceId.slice(0, 8)} (attempt ${attempt + 1}/${opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS}), retrying`,
        message,
      );
      await sleep(backoffMs(attempt));
    }
  }
  return { result: 'gave-up' };
}
