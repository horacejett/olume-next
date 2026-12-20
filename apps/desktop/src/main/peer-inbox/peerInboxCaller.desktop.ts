import type { LiziMcpSessionContext } from '@cindy/mcps';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { readChannelToolScope } from '../im/shared/channelToolScope.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { getTaskActionInputState, getTaskActionSession, isActiveInputAccountScoped } from '../maker-ipc/register.js';
import { createImOutboundCallerAuthorizer } from '../mcp-integrations/imOutboundCaller.js';
import { readDesktopPeerInbox } from './peerInbox.desktop.js';
import { createAuthorizedPeerOutbound } from './peerInboxCaller.js';

// 在读取人的收件箱之前复用 v192 的 IM 调用方租约。DB 句柄必须来自同一登录代次。
export function createDesktopPeerOutbound(getSessionContext: () => LiziMcpSessionContext) {
  const authorize = createImOutboundCallerAuthorizer({
    getDb: () => {
      const db = getCurrentDbClientSnapshot();
      const owner = getActiveAppSession();
      return owner.mode === 'cloud' && owner.dataOwnerId === db?.userId ? db : null;
    },
    getActiveAccountScopeKey: activeOwnerScopeKey,
    isAppSessionBoundaryPending,
    getSessionInstanceId: id => getTaskActionSession(id)?.instanceId,
    getInputBoundary: id => getTaskActionInputState(id).boundary,
    getInputKey: id => getTaskActionInputState(id).key,
    readChannelScope: readChannelToolScope,
    isSharedGuestTurnActive: id => getTaskActionInputState(id).guestInput,
    isActiveInputAccountScoped,
    loadSessionRow: async (db, id) =>
      (await db.client.queryOne<{ source: string; status: string; botId: string | null }>(
        `SELECT s.source, s.status, b.bot_id AS botId
         FROM sessions s
         LEFT JOIN bot_session_links b ON b.session_id = s.id
         WHERE s.id = ? LIMIT 1`,
        [id],
      )) ?? null,
  });
  return createAuthorizedPeerOutbound(readDesktopPeerInbox, getSessionContext, authorize);
}
