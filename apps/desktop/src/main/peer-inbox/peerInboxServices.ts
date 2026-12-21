import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { createDesktopPeerInboxHolder } from './peerInbox.desktop.js';
import { createPeerInboxTaskHost, type HostPeerInboxPorts } from './peerInboxHostCore.js';
import type { PeerInboxQueue } from './peerInboxQueue.js';

// 仅由主进程的宿主注入。账号登录、renderer 的偏好和远控连接都不能代替宿主授权。
export interface DesktopPeerInboxServices extends Pick<HostPeerInboxPorts,
  'defaultRoute' | 'createId' | 'taskTitle' | 'createTask' | 'discardTask'> {
  /** 仅当账户、队列、访客审批与个人发信工具均已获准并接通时返回本次登录的 scope。 */
  authorizedAccountScope(): string | null;
  subscribe(listener: () => void): () => void;
  noteChanged(): void;
}

export function connectDesktopPeerInbox(
  services: DesktopPeerInboxServices, queue: PeerInboxQueue, publishChanged: () => void,
  discardIfIdle: (id: string, discard: () => Promise<void>) => Promise<void> = (_id, discard) => discard(),
) {
  const required = [
    'authorizedAccountScope', 'subscribe', 'noteChanged', 'createTask', 'discardTask', 'createId', 'defaultRoute', 'taskTitle',
  ] as const;
  if (!required.every(name => typeof services[name] === 'function') || typeof publishChanged !== 'function') return null;
  if (!queue || typeof queue.enqueue !== 'function' || typeof queue.hasPendingInput !== 'function'
    || typeof queue.isSessionUsable !== 'function') return null;
  const authorized = () => !isAppSessionBoundaryPending()
    && services.authorizedAccountScope() === activeOwnerScopeKey();
  const host = createPeerInboxTaskHost({
    ...queue,
    createId: () => services.createId(),
    defaultRoute: () => services.defaultRoute(),
    createTask: (input, check) => services.createTask(input, check),
    discardTask: (id, check) => discardIfIdle(id, () => services.discardTask(id, check)),
    taskTitle: name => services.taskTitle(name),
    publishChanged,
  });
  const holder = createDesktopPeerInboxHolder(host, undefined, authorized);
  // 先于窗口读取开始补扫，也覆盖先登录、后注册 Maker 的启动顺序。
  let active = holder.inbox();
  const unsubscribe = services.subscribe(() => {
    const next = holder.inbox();
    if (next === active) next?.noteChanged();
    else publishChanged();
    active = next;
  });
  let disposed = false;
  return {
    inbox: holder.inbox,
    dispose() {
      if (disposed) return;
      disposed = true;
      active = null;
      unsubscribe();
      holder.dispose();
    },
  };
}
