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
import { bindPeerInboxTurnOutcome as bindTurnOutcome } from './peerInboxTurn.js';
import type { PeerInbox } from './peerInboxCore.js';
import { createPeerInboxHolder, type PeerInboxHolderPorts, type PeerInboxHost } from './peerInboxHolderCore.js';
import { PEER_INBOX_LOCAL_STATE_FILE } from './peerInboxLocalStateCore.js';

const log = createLogger('peer-inbox');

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
    host,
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
  const stopInvalidation = onAppSessionInvalidated(holder.release);
  const inbox = () => {
    if (disposed) return null;
    if (lifetime() !== null) return holder.inbox();
    holder.release();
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
      holder.dispose();
      if (readActiveInbox === inbox) readActiveInbox = null;
    },
  };
}

let readActiveInbox: (() => PeerInbox | null) | null = null;

export function readDesktopPeerInbox(): PeerInbox | null {
  return readActiveInbox?.() ?? null;
}
