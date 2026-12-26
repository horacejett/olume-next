// 改编自 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.）。
import { DeviceLinkError, isScopedPeer } from '@cindy/device-link';
import type { CompleteSessionsDeps, HistoryRemoteDeps, OpenSessionDeps } from '@cindy/mcps';
import { and, inArray, ne } from 'drizzle-orm';
import { isSessionDeviceId } from '../../shared/deepLinkSchemes.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../shared/sessionSource.js';
import { projectHostDevices, type HostDeviceDirectorySnapshot } from './historyDevices.js';
import { createRemoteSessionsCompleter, remoteSessionMutationFailure } from './sessionStatusRemote.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { openReadyMainWindowSession } from '../deepLink.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import {
  completeSessionsOnDesktop, inboxFailure, type InboxAccess,
} from '../localDb/completeSessions.desktop.js';
import { inboxTargetNotShared } from '../localDb/sharedTasks.js';
import { sessions } from '../localDb/schema.js';
import { queryVisibleOpenSessionTarget } from '../localDb/taskInboxViewCore.js';
import {
  assertTaskActionCurrent, captureTaskActionSyncGuard, hasTaskActionAuthorization, TaskActionAuthorizationError,
} from '../maker-ipc/taskActionAuthorization.js';

interface DesktopSessionInboxControlDeps {
  historyRemote?: HistoryRemoteDeps;
  invokeRemote: Parameters<typeof createRemoteSessionsCompleter>[0]['invoke'];
  canUseDeviceLink(): boolean;
  listDeviceDirectory?(): Promise<HostDeviceDirectorySnapshot>;
  ensureRemoteInboxLink?(deviceId: string, preSend: () => void): Promise<void>;
  captureRemoteControlTargetAccess?(deviceId: string): () => void;
  captureAccountAccess(sessionId: string): () => Promise<void>;
  isCurrentLocalSessionInstance?(sessionId: string, instanceId: string | undefined): boolean;
  isCallerBlocked(sessionId: string): boolean;
  isShared(sessionId: string): boolean;
  isBusyForArchive(sessionId: string): boolean;
}

function captureInboxAccess(
  deps: DesktopSessionInboxControlDeps,
  tool: 'open_session' | 'complete_sessions',
  caller: string | undefined,
  instance: string | undefined,
): InboxAccess & { callerSessionId: string } {
  const snapshot = getCurrentDbClientSnapshot();
  if (!snapshot || isAppSessionBoundaryPending()) throw new Error('DbClient not ready');
  const action = captureTaskActionSyncGuard();
  if (!caller || !instance || !action || !hasTaskActionAuthorization(caller, tool)) {
    throw new TaskActionAuthorizationError();
  }
  const owner = activeOwnerScopeKey();
  const assertAccount = deps.captureAccountAccess(caller);
  const assertCurrent = (id: string) => {
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== owner || getCurrentDbClientSnapshot() !== snapshot ||
        !snapshot.userId || snapshot.userId !== getActiveAppSession().dataOwnerId) {
      throw createIpcError('PRECONDITION_FAILED', '账号或数据库已切换，请重新查询任务。');
    }
    action();
    if (!deps.isCurrentLocalSessionInstance?.(caller, instance) || deps.isCallerBlocked(caller) || deps.isShared(id)) {
      throw createIpcError('PERMISSION_DENIED', '当前调用无权操作这个任务。');
    }
  };
  const verify = async (ids: string[]) => {
    assertCurrent(caller);
    await assertAccount();
    await assertTaskActionCurrent();
    // 共享宿主重启时内存索引可能还未恢复，不能仅凭“未在共享”决定是否允许操作。
    const requested = new Set([caller, ...ids]);
    const rows = await snapshot.client.drizzle.select({ id: sessions.id }).from(sessions)
      .where(and(inArray(sessions.id, [...requested]), ne(sessions.source, 'shared'), inboxTargetNotShared()));
    assertCurrent(caller);
    const allowed = new Set(rows.map(row => row.id));
    for (const id of requested) {
      assertCurrent(id);
      if (!allowed.has(id)) throw createIpcError('NOT_FOUND', '找不到可操作的目标任务。');
    }
  };
  return { client: snapshot.client, callerSessionId: caller, assertCurrent, verify, isShared: deps.isShared, isBusyForArchive: deps.isBusyForArchive };
}

// 远端 ID 只在目标设备解析。来源端每次只复验调用任务，不能拿同名本机行代替。
async function prepareRemoteInbox(
  deps: DesktopSessionInboxControlDeps,
  access: ReturnType<typeof captureInboxAccess>,
  deviceId: string,
) {
  const history = deps.historyRemote;
  if (!deps.canUseDeviceLink() || !history || !deps.ensureRemoteInboxLink || !deps.listDeviceDirectory || !deps.captureRemoteControlTargetAccess) {
    throw new DeviceLinkError('CHANNEL_NOT_ALLOWED', 'Remote inbox unavailable');
  }
  const self = history.getLocalDeviceId?.();
  if (!self || self === deviceId || !isSessionDeviceId(deviceId) || isScopedPeer(deviceId)) {
    throw new DeviceLinkError('REMOTE_DISABLED', 'Invalid remote device');
  }
  const assertOwner = history.captureAccess();
  const assertTarget = deps.captureRemoteControlTargetAccess(deviceId);
  const assertCurrent = () => {
    access.assertCurrent(access.callerSessionId);
    assertOwner();
    if (!deps.canUseDeviceLink() || self !== history.getLocalDeviceId?.()) {
      throw new DeviceLinkError('REMOTE_DISABLED', 'Device access changed');
    }
    assertTarget();
  };
  const verifyAccess = async () => {
    assertCurrent();
    await access.verify([]);
    assertCurrent();
  };
  await verifyAccess();
  const directory = await deps.listDeviceDirectory();
  assertCurrent();
  const matches = directory.devices.filter(device => device.deviceId === deviceId);
  if (directory.stale || directory.partial || matches.length !== 1 || matches[0]?.isSelf) {
    throw new DeviceLinkError('NOT_CONNECTED', 'Device directory unavailable');
  }
  const target = projectHostDevices(matches).find(device => device.deviceId === deviceId);
  if (!target?.available) {
    throw new DeviceLinkError(target?.online === false ? 'DEVICE_OFFLINE' : 'REMOTE_DISABLED', 'Device unavailable');
  }
  await verifyAccess();
  await deps.ensureRemoteInboxLink(deviceId, assertCurrent);
  assertCurrent();
  return { assertCurrent, verifyAccess };
}

function inboxControlFailure(error: unknown) {
  return error instanceof DeviceLinkError
    ? remoteSessionMutationFailure(error.code, error.message, !error.inFlight)
    : inboxFailure(error);
}

async function openRemoteSession(
  deps: DesktopSessionInboxControlDeps,
  access: ReturnType<typeof captureInboxAccess>,
  deviceId: string,
  sessionId: string,
) {
  const { assertCurrent, verifyAccess } = await prepareRemoteInbox(deps, access, deviceId);
  await verifyAccess();
  const response = await deps.invokeRemote(deviceId, 'local-db:sessions:get', [sessionId, { openInbox: true }], {
    preSend: assertCurrent,
  });
  await verifyAccess();
  if (!response.ok) {
    const reason = remoteSessionMutationFailure(response.error.code, response.error.message, true);
    if (reason.errorCode === 'REMOTE_RESULT_UNKNOWN') {
      return { ok: false as const, errorCode: 'REMOTE_UNAVAILABLE', message: '无法确认目标任务，请重新查询。' };
    }
    return { ok: false as const, ...reason };
  }
  // 被控端仅回传已核实的任务摘要。旧端忽略 openInbox，不能将其普通查询响应认作授权回执。
  const row = response.result as Record<string, unknown> | null;
  if (response.ok !== true || 'error' in response || ('deviceId' in response && response.deviceId !== deviceId) ||
      !row || row.id !== sessionId || row.deviceId !== deviceId || row.agentKind === 'acp' ||
      (row.status !== 'active' && row.status !== 'archived') || row.hiddenAt != null ||
      row.orcaRole === 'worker' || row.orcaRemoteLead != null || row.remoteHostId != null || row.agentDeviceId != null ||
      row.source === 'shared' || (row.source !== 'bot' && !DESKTOP_TASK_LIST_SESSION_SOURCES.some(s => s === row.source))) {
    return { ok: false as const, errorCode: 'NOT_FOUND', message: '找不到可打开的远程目标任务。' };
  }
  if (!openReadyMainWindowSession(sessionId, assertCurrent, deviceId)) {
    return { ok: false as const, errorCode: 'HOST_NOT_READY', message: '主窗口尚未就绪。' };
  }
  const title = typeof row.title === 'string' ? row.title.trim() : undefined;
  return { ok: true as const, sessionId, ...(title ? { title } : {}) };
}

export function createDesktopOpenSessionHandler(
  deps: DesktopSessionInboxControlDeps,
): OpenSessionDeps['openSession'] {
  return async ({ sessionId, deviceId, callerSessionId, callerSessionInstanceId }) => {
    try {
      const access = captureInboxAccess(deps, 'open_session', callerSessionId, callerSessionInstanceId);
      if (deviceId !== null) return await openRemoteSession(deps, access, deviceId, sessionId);
      await access.verify([sessionId]);
      const target = await queryVisibleOpenSessionTarget(access.client.drizzle, sessionId);
      access.assertCurrent(sessionId);
      if (!target) return { ok: false, errorCode: 'NOT_FOUND', message: '找不到可打开的目标任务。' };
      if (!openReadyMainWindowSession(target.id, () => access.assertCurrent(sessionId))) {
        return { ok: false, errorCode: 'HOST_NOT_READY', message: '主窗口尚未就绪。' };
      }
      const title = (target.companionRole === 'canonical'
        ? target.companionName || target.title
        : target.title || target.companionName)?.trim();
      return { ok: true, sessionId: target.id, ...(title ? { title } : {}) };
    } catch (error) {
      return { ok: false, ...inboxControlFailure(error) };
    }
  };
}

export function createDesktopCompleteSessionsHandler(
  deps: DesktopSessionInboxControlDeps,
): CompleteSessionsDeps['completeSessions'] {
  return async ({ deviceId, sessionIds, callerSessionId, callerSessionInstanceId }) => {
    const fail = (errorCode: string, message: string) => ({
      ok: false as const, errorCode, message, changed: [],
      failedSessionId: sessionIds[0], remainingSessionIds: sessionIds.slice(1),
    });
    try {
      const access = captureInboxAccess(deps, 'complete_sessions', callerSessionId, callerSessionInstanceId);
      if (deviceId !== null) {
        const { assertCurrent, verifyAccess } = await prepareRemoteInbox(deps, access, deviceId);
        const completeRemote = createRemoteSessionsCompleter({
          captureAccess: () => assertCurrent, verifyAccess, invoke: deps.invokeRemote,
        });
        return await completeRemote(deviceId, sessionIds);
      }
      return await completeSessionsOnDesktop(sessionIds, access);
    } catch (error) {
      const { errorCode, message } = inboxControlFailure(error);
      return fail(errorCode, message);
    }
  };
}
