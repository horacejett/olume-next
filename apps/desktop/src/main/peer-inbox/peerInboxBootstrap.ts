import { createId } from '@paralleldrive/cuid2';

import { activeOwnerScopeKey, isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import { getAuthState, onAuthStateChange } from '../authManager.js';
import { getClientEndpoint } from '../clientEndpointsService.js';
import { t } from '../i18n.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { deleteUnsentSessionRow, removeEmptyDialogueDir } from '../localDb/provisionalSessions.js';
import { noteSharedChannelSession } from '../im/shared/channelSessionLanes.js';
import { openSession } from '../localDb/sessionOpening.js';
import { getSelectedNewMakerRoute } from '../maker-host/newMakerDefaultsCache.js';
import { hostPeerInboxRoute } from './peerInboxHostCore.js';
import type { DesktopPeerInboxServices } from './peerInboxServices.js';

interface PeerInboxAuthorization {
  ownerScope: string;
  clientEpoch: number;
  endpoint: string;
  cloud: boolean;
  guestApproval: boolean;
  personalOutbound: boolean;
}

// 仅主进程持有。授权方必须在核验开始时捕获账号范围和数据库代次，不能在异步返回时补填。
// 正式云能力和各引擎的访客审批尚未验收，启动不签发授权，登录、偏好与聊天事件都不能替代它。
export function createDesktopPeerInboxHost() {
  let grant: PeerInboxAuthorization | null = null;
  let readyEpoch: number | undefined;
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of listeners) listener();
  }

  function currentAccount() {
    if (isAppSessionBoundaryPending()) return null;
    const db = getCurrentDbClientSnapshot();
    const auth = getAuthState();
    return db && auth.mode === 'cloud' && auth.isAuthenticated && !auth.ownerBoundaryPending
      && auth.dataOwnerId === db.userId ? db : null;
  }

  const services: DesktopPeerInboxServices = {
    authorizedAccountScope() {
      if (!grant || readyEpoch !== grant.clientEpoch || grant.ownerScope !== activeOwnerScopeKey()) return null;
      if (currentAccount()?.clientEpoch !== grant.clientEpoch) return null;
      if (grant.endpoint !== getClientEndpoint('chatApiBaseUrl')?.trim()) return null;
      return grant.ownerScope;
    },
    subscribe(listener) {
      listeners.add(listener);
      const stopAuth = onAuthStateChange(() => {
        if (!currentAccount()) grant = null;
        listener();
      });
      const stopOwner = onAppSessionInvalidated(() => {
        readyEpoch = undefined;
        grant = null;
        listener();
      });
      return () => {
        listeners.delete(listener);
        stopAuth();
        stopOwner();
      };
    },
    noteChanged: notify,
    defaultRoute: () => hostPeerInboxRoute(getSelectedNewMakerRoute(activeOwnerScopeKey())),
    createId,
    taskTitle: name => t('peerInbox.taskTitle').replace('{{name}}', () => name),
    async createTask(input, assertCurrent) {
      // 只创建普通本地对话行，不在此启动引擎。首条消息也必须通过访客队列。
      if (input.agentKind === 'acp') throw new Error('ROUTE_UNAVAILABLE');
      assertCurrent();
      await noteSharedChannelSession(input.id);
      assertCurrent();
      await openSession({
        id: input.id,
        body: {
          title: input.title, agentKind: input.agentKind === 'claude-code' ? 'cc' : input.agentKind,
          model: input.model, providerId: input.providerId, effort: input.effort, fastMode: input.fastMode,
          workspaceKind: 'dialogue', permissionMode: 'default',
        },
        deferGitInit: true,
        assertCurrent,
      });
    },
    async discardTask(id, assertCurrent) {
      assertCurrent();
      const deleted = await deleteUnsentSessionRow(id);
      assertCurrent();
      if (deleted?.workspaceKind === 'dialogue') removeEmptyDialogueDir(id, deleted.workingDir ?? undefined);
    },
  };

  return {
    services,
    accountReady(ownerId: string) {
      const db = currentAccount();
      if (!db || db.userId !== ownerId) return;
      readyEpoch = db.clientEpoch;
      notify();
    },
    setAuthorization(next: PeerInboxAuthorization) {
      // 上一代迟到的授权或拒绝都不能影响本次登录。
      if (next.ownerScope !== activeOwnerScopeKey() || next.clientEpoch !== currentAccount()?.clientEpoch) return;
      const enabled = next.cloud === true && next.guestApproval === true && next.personalOutbound === true;
      const endpoint = getClientEndpoint('chatApiBaseUrl')?.trim();
      grant = enabled && endpoint?.startsWith('https://') && endpoint === next.endpoint ? { ...next } : null;
      notify();
    },
  };
}
