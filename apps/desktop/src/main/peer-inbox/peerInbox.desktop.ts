import os from 'node:os';

import {
  createDesktopAccountPreferences,
  desktopAccountPreferenceChanges,
  requestDesktopChatAccount,
} from '../account-preferences/accountPreferences.desktop.js';
import {
  activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending, onAppSessionInvalidated,
  ownerScopedUserDataPath,
} from '../appSessionState.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { createLogger } from '../logger.js';
import { createAccountPreferenceChanges } from '../account-preferences/accountPreferencesCore.js';
import { bindPeerInboxTurnOutcome as bindTurnOutcome } from './peerInboxTurn.js';
import type { PeerInbox } from './peerInboxCore.js';
import { createPeerInboxHolder, type PeerInboxHolderPorts, type PeerInboxHost } from './peerInboxHolderCore.js';
import { PEER_INBOX_LOCAL_STATE_FILE } from './peerInboxLocalStateCore.js';

const log = createLogger('peer-inbox');

const changes = createAccountPreferenceChanges({
  onListenerError: () => log.warn('更新收件箱工具列表失败'),
});

export function onDesktopPeerInboxChanged(listener: () => void): () => void {
  return changes.subscribe(listener);
}

function accountLifetime(): number | null {
  if (isAppSessionBoundaryPending()) return null;
  const session = getActiveAppSession();
  const db = getCurrentDbClientSnapshot();
  return session.mode === 'cloud' && db && db.userId === session.dataOwnerId ? db.clientEpoch : null;
}

// 宿主必须提供真实的回执绑定。队列与访客权限还未就绪时，不能注册只收不回的收件箱。
export function createDesktopPeerInboxHolder(
  host: PeerInboxHost, bindPeerInboxTurnOutcome: PeerInboxHolderPorts['bindTurnOutcome'] = bindTurnOutcome,
  authorized: () => boolean = () => true,
) {
  const lifetime = () => authorized() ? accountLifetime() : null;
  let disposed = false;
  const holder = createPeerInboxHolder({
    host: {
      ...host,
      broadcast() {
        changes.notify('peer-inbox');
        host.broadcast();
      },
    },
    request: requestDesktopChatAccount,
    preferences: createDesktopAccountPreferences('peer-inbox'),
    subscribePreferenceChanges: listener => desktopAccountPreferenceChanges.subscribe(key => {
      if (lifetime() !== null) listener(key);
    }),
    bindTurnOutcome: sink => bindPeerInboxTurnOutcome((...args) => lifetime() === null ? undefined : sink(...args)),
    ownerKey: activeOwnerScopeKey,
    lifetime,
    localStateFile: () => ownerScopedUserDataPath(PEER_INBOX_LOCAL_STATE_FILE),
    deviceName: () => os.hostname().replace(/\.local$/i, ''),
    warn: message => log.warn(message),
  });
  let hadInbox = false;
  const release = () => {
    holder.release();
    if (!hadInbox) return;
    hadInbox = false;
    changes.notify('peer-inbox');
  };
  const stopInvalidation = onAppSessionInvalidated(release);
  const inbox = () => {
    if (disposed) return null;
    if (lifetime() !== null) {
      hadInbox = true;
      return holder.inbox();
    }
    release();
    return null;
  };
  readActiveInbox = inbox;
  return {
    inbox,
    noteChanged: () => inbox()?.noteChanged(),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopInvalidation();
      release();
      holder.dispose();
      if (readActiveInbox === inbox) readActiveInbox = null;
    },
  };
}

let readActiveInbox: (() => PeerInbox | null) | null = null;

export function readDesktopPeerInbox(): PeerInbox | null {
  return readActiveInbox?.() ?? null;
}
