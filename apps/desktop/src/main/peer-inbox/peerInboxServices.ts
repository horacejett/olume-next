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
}

export function connectDesktopPeerInbox(
  services: DesktopPeerInboxServices, queue: PeerInboxQueue, publishChanged: () => void,
) {
  const required = [
    'authorizedAccountScope', 'subscribe', 'createTask', 'discardTask', 'createId', 'defaultRoute', 'taskTitle',
  ] as const;
  if (!required.every(name => typeof services[name] === 'function')) return null;
  const authorized = () => !isAppSessionBoundaryPending()
    && services.authorizedAccountScope() === activeOwnerScopeKey();
  const host = createPeerInboxTaskHost({
    ...queue,
    createId: () => services.createId(),
    defaultRoute: () => services.defaultRoute(),
    createTask: (input, check) => services.createTask(input, check),
    discardTask: (id, check) => services.discardTask(id, check),
    taskTitle: name => services.taskTitle(name),
    publishChanged,
  });
  const holder = createDesktopPeerInboxHolder(host, undefined, authorized);
  const unsubscribe = services.subscribe(() => {
    holder.noteChanged();
    publishChanged();
  });
  return {
    inbox: holder.inbox,
    dispose() {
      unsubscribe();
      holder.dispose();
    },
  };
}
