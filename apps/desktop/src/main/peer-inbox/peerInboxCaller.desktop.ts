import { resolveLiziMcpSessionContext, type LiziMcpProvider, type LiziMcpSessionContext } from '@cindy/mcps';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { readChannelToolScope } from '../im/shared/channelToolScope.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { getTaskActionInputState, getTaskActionSession, isActiveInputAccountScoped } from '../maker-ipc/register.js';
import { isSharedGuestTurnActive } from '../maker-host/sharedGuestTurnRegistry.js';
import { createImOutboundCallerAuthorizer, ImOutboundError } from '../mcp-integrations/imOutboundCaller.js';
import { createImOutboundMcpServer, IM_OUTBOUND_SERVER, type ImOutboundMcpDeps } from '../mcp-integrations/imOutboundMcpServer.js';
import { onDesktopPeerInboxChanged, readDesktopPeerInbox } from './peerInbox.desktop.js';
import { createPeerOutbound } from './peerInboxOutboundCore.js';

// 复用 v192 的 IM 调用方租约。数据库、登录账号和收件箱必须属于同一次授权。
export function createDesktopPeerProvider(
  official?: {
    available(): boolean;
    createAdapter(): ImOutboundMcpDeps['adapter'];
    authorizeFile: ImOutboundMcpDeps['authorizeFile'];
  },
) {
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
    isSharedGuestTurnActive: id => isSharedGuestTurnActive(id) || getTaskActionInputState(id).guestInput,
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
  const peer = createPeerOutbound(() => {
    const inbox = readDesktopPeerInbox();
    return inbox?.snapshot().available ? inbox : null;
  });
  return {
    name: IM_OUTBOUND_SERVER,
    capability: {
      title: 'OLUME 消息',
      description: '查询可用的收件人和通道，按权限发送消息或文件。',
      source: 'builtin',
    },
    // 共享桥只在启动时收集一次工厂。保留空入口，授权后原连接可以重新发现工具。
    isEnabled: (ctx?: LiziMcpSessionContext) =>
      (ctx?.workingDir === '' && !ctx.sessionId && !!ctx.getSessionContext
        && (ctx.agentKind === 'codex' || ctx.agentKind === 'pi'))
      || readDesktopPeerInbox()?.snapshot().available === true || official?.available() === true,
    toClaudeSdkConfig: ctx => {
      // SDK 实例按任务持有通道目录及幂等回执，不能跨账号复用。
      const owner = activeOwnerScopeKey();
      const availability = () => {
        if (activeOwnerScopeKey() !== owner || isAppSessionBoundaryPending()) return { peer: false, im: false };
        return { peer: readDesktopPeerInbox()?.snapshot().available === true, im: official?.available() === true };
      };
      const deps = {
        tools: { availability, subscribe: onDesktopPeerInboxChanged },
        getSessionContext: () => resolveLiziMcpSessionContext(ctx),
        peer,
        async authorizeCaller(context: LiziMcpSessionContext) {
          if (activeOwnerScopeKey() !== owner) throw new ImOutboundError('CALLER_CHANGED', '账号已切换。');
          const inbox = readDesktopPeerInbox();
          const { peer: inboxAvailable, im } = availability();
          if (!inboxAvailable && !im) {
            throw new ImOutboundError('CHANNEL_UNAVAILABLE', '消息通道暂不可用。');
          }
          const lease = await authorize(context);
          return {
            assertCurrent() {
              lease.assertCurrent();
              const current = availability();
              if (readDesktopPeerInbox() !== inbox || current.peer !== inboxAvailable || current.im !== im) {
                throw new ImOutboundError('CALLER_CHANGED', '收件箱授权已变更。');
              }
            },
          };
        },
      };
      return {
        type: 'sdk',
        name: IM_OUTBOUND_SERVER,
        instance: createImOutboundMcpServer(official
          ? { ...deps, adapter: official.createAdapter(), authorizeFile: official.authorizeFile }
          : deps),
      };
    },
  } satisfies LiziMcpProvider;
}
