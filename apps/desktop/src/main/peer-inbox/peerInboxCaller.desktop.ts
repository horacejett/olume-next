import { resolveLiziMcpSessionContext, type LiziMcpProvider } from '@cindy/mcps';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { readChannelToolScope } from '../im/shared/channelToolScope.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { getTaskActionInputState, getTaskActionSession, isActiveInputAccountScoped } from '../maker-ipc/register.js';
import { createImOutboundCallerAuthorizer, ImOutboundError } from '../mcp-integrations/imOutboundCaller.js';
import { createImOutboundMcpServer, IM_OUTBOUND_SERVER } from '../mcp-integrations/imOutboundMcpServer.js';
import { readDesktopPeerInbox } from './peerInbox.desktop.js';
import { createPeerOutbound } from './peerInboxOutboundCore.js';

// 复用 v192 的 IM 调用方租约。数据库、登录账号和收件箱必须属于同一次授权。
export function createDesktopPeerProvider() {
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
  const peer = createPeerOutbound(readDesktopPeerInbox);
  return {
    name: IM_OUTBOUND_SERVER,
    capability: {
      title: 'OLUME 收件箱',
      description: '查找可接收消息的好友和同事，向对方的 BOT 发送文本。',
      source: 'builtin',
    },
    isEnabled: () => readDesktopPeerInbox()?.snapshot().available === true,
    toClaudeSdkConfig: ctx => ({
      type: 'sdk',
      name: IM_OUTBOUND_SERVER,
      instance: createImOutboundMcpServer({
        getSessionContext: () => resolveLiziMcpSessionContext(ctx),
        peer,
        async authorizeCaller(context) {
          const inbox = readDesktopPeerInbox();
          if (!inbox?.snapshot().available) throw new ImOutboundError('CHANNEL_UNAVAILABLE', '收件箱暂不可用。');
          const lease = await authorize(context);
          return {
            assertCurrent() {
              lease.assertCurrent();
              if (readDesktopPeerInbox() !== inbox || !inbox.snapshot().available) {
                throw new ImOutboundError('CALLER_CHANGED', '收件箱授权已变更。');
              }
            },
          };
        },
      }),
    }),
  } satisfies LiziMcpProvider;
}
