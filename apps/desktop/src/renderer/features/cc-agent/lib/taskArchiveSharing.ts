import { isSharedTaskPeer, SHARED_TASK_HOST_CHANNEL, type SharedTaskHostState } from '@cindy/device-link';
import type { AuthContextValue } from '@/contexts/AuthContext';
import type { Session } from '@/lib/ccAgent.types';
import { extractIpcError } from '@/utils/ipcError';

type SharingTarget = Pick<Session, 'id' | 'deviceLinkDeviceId'>;

export async function readTaskSharingState(session: SharingTarget): Promise<SharedTaskHostState> {
  const command = { action: 'state' as const, sessionId: session.id };
  return (await (session.deviceLinkDeviceId
    ? window.electronAPI.deviceLink.invoke(session.deviceLinkDeviceId, SHARED_TASK_HOST_CHANNEL, [command])
    : window.electronAPI.sharedTask.host(command))) as SharedTaskHostState;
}

// 侧栏尚未加载、本窗口没有侧栏或共享列表已过期时，按实际任务所在设备复核。
// 纯本地账号没有共享能力。云端账号的临时掉线则不能作为未共享的依据。
export async function canArchiveUnsharedTask(
  session: SharingTarget,
  authMode: AuthContextValue['mode'],
): Promise<boolean> {
  if (!session.id || isSharedTaskPeer(session.deviceLinkDeviceId)) return false;
  if (authMode === 'local') return !session.deviceLinkDeviceId;
  if (authMode !== 'cloud') return false;
  try {
    const state = await readTaskSharingState(session);
    if (typeof state?.available !== 'boolean') return false;
    return state.detail === null ||
      (state.detail?.status === 'closed' && state.detail.sessionId === session.id);
  } catch (error) {
    // 与 offlineInboxReplay 的旧设备兼容分支一致，仅接受明确的能力缺失。
    const code = extractIpcError(error)?.code;
    return code === 'UNSUPPORTED_CAPABILITY' || code === 'DEVICE_LINK_CHANNEL_NOT_ALLOWED';
  }
}
