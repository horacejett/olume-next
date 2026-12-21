import { useSyncExternalStore } from 'react';
import { makerChatStore, type SessionStatusInfo } from '@/lib/makerChatStore';
import type { Session } from '@/lib/ccAgent.types';
import { getSessionDeviceId, useRemoteScheduleRunning } from '@/features/device-link/remoteProjectsStore';
import type { RemoteSessionActivity } from '@/features/device-link/remoteSessionActivityStore';

/**
 * 平台中立的“待用户交互”判定:直接读 maker session 状态(makerChatStore),不依赖
 * 只在 macOS Sonoma+ 可用的 Agent Island。返回精确待交互类型,非待交互态返回
 * ''(基本类型,适配 useSyncExternalStore 的稳定比较)。
 */
function awaitingKind(
  info: SessionStatusInfo | undefined,
): 'permission' | 'plan_review' | 'ask_user' | 'plugin_setup' | 'input_handoff' | '' {
  if (info?.hasPendingPermission) return 'permission';
  if (info?.hasPendingPlanReview) return 'plan_review';
  if (info?.hasPendingAskUser) return 'ask_user';
  if (info?.hasPendingPluginSetup) return 'plugin_setup';
  if (info?.hasPendingInputHandoff) return 'input_handoff';
  return '';
}

export function getNeutralAwaitingKind(sessionId: string) {
  return awaitingKind(makerChatStore.getRunningSnapshot().get(sessionId));
}

let pendingInteractionCache: { snapshot: ReadonlyMap<string, SessionStatusInfo>; key: string } | null = null;
function pendingInteractionKey(): string {
  const snapshot = makerChatStore.getRunningSnapshot();
  if (pendingInteractionCache?.snapshot === snapshot) return pendingInteractionCache.key;
  const ids: string[] = [];
  for (const [id, info] of snapshot) {
    if (awaitingKind(info)) ids.push(id);
  }
  pendingInteractionCache = { snapshot, key: ids.sort().join('\n') };
  return pendingInteractionCache.key;
}

export function usePendingInteractionKey() {
  return useSyncExternalStore(makerChatStore.subscribeAll, pendingInteractionKey, () => '');
}

const subscribeNever = () => () => {};

/** 当前会话被打开后通知会被清除，问题未回答时仍需保留待确认状态。 */
export function useRemoteScheduleActivity(session: Session | undefined, activity?: RemoteSessionActivity) {
  const running = useRemoteScheduleRunning(session);
  const id = !activity && running && session?.deviceLinkDeviceId ? session.id : undefined;
  const pending = useSyncExternalStore(
    id ? makerChatStore.subscribeAll : subscribeNever,
    () => id && getSessionDeviceId(id) === session?.deviceLinkDeviceId ? !!getNeutralAwaitingKind(id) : false,
    () => false,
  );
  return {
    running: activity ? activity.phase === 'running' : running,
    pending,
  };
}
