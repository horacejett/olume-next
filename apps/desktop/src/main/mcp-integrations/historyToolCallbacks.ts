import type { ToolCallAuthorizer, XdtHelperMcpDeps } from '@cindy/mcps';
import { listWorkdirsForHistory, listSessionsForHistory, getMessagesForHistory } from '../localDb/chatHistoryReader.js';
import { searchChatHistoryHybrid } from '../localDb/chatHistorySearch.js';
import { listBotHistorySessionIds, resolveBotHistoryScope } from '../localDb/botHistoryScope.js';
import { getCurrentDbClientSnapshot, getDbClient, isDbClientNotReadyError } from '../localDb/client/current.js';
import { createCompanionCloudHistoryCallbacks, type CompanionCloudHistoryDeps } from './companionCloudHistory.js';
import { readChatHistoryMessages, type ChatHistoryReaderDeps } from './remoteChatHistory.js';
import { createTaskInboxHistory, type LocalTaskInboxDeps } from './taskInboxHistory.js';

export function createHistoryToolCallbacks(deps: {
  authorizeCall: ToolCallAuthorizer;
  invokeRemote: ChatHistoryReaderDeps['invokeRemote'];
  taskInbox?: LocalTaskInboxDeps;
  companionCloud?: Omit<CompanionCloudHistoryDeps, 'readLocalMessages'>;
}): Pick<NonNullable<XdtHelperMcpDeps['history']>,
  'resolveSessionScope' | 'listWorkdirs' | 'listSessions' | 'listTasks' | 'resolveCallerTaskOwner'
  | 'getMessages' | 'searchChatHistory' | 'searchCompanionRooms'> {
  const failure = (error: unknown) => ({ ok: false as const,
    errorCode: isDbClientNotReadyError(error) ? 'HOST_NOT_READY' as const : 'INTERNAL' as const,
    message: error instanceof Error ? error.message : String(error) });
  const getMessages = (args: Parameters<NonNullable<XdtHelperMcpDeps['history']>['getMessages']>[0]) =>
    readChatHistoryMessages(args, { readLocal: getMessagesForHistory, invokeRemote: deps.invokeRemote });
  const cloudHistory = deps.companionCloud && createCompanionCloudHistoryCallbacks({
    ...deps.companionCloud, readLocalMessages: getMessagesForHistory,
  });
  return {
    async resolveSessionScope({ callerSessionId, callerMemoryScopeKey }) {
      try {
        if (!callerSessionId) return { ok: true, sessionIds: [] };
        const cloud = deps.companionCloud;
        const currentOnly = { ok: true as const, sessionIds: [callerSessionId] };
        const denied = { ok: true as const, sessionIds: [] };
        const unavailable = { ok: false as const, errorCode: 'HOST_NOT_READY' as const, message: '账号正在切换，请重试。' };
        const blocked = () => cloud?.isCallerBlocked(callerSessionId);
        if (blocked()) return currentOnly;
        const db = cloud ? cloud.getDb() : getDbClient();
        if (!db) return unavailable;
        const owner = getCurrentDbClientSnapshot();
        const changed = () => owner !== getCurrentDbClientSnapshot() || (cloud && !cloud.isScopeCurrent(db));
        if (changed()) return unavailable;
        const access = await deps.authorizeCall({ sessionId: callerSessionId, server: 'cindy_helper', tool: 'history', args: {} });
        if (changed()) return unavailable;
        if (!access.ok && ['HOST_NOT_READY', 'OWNER_SCOPE_CHANGED', 'TASK_UNAVAILABLE'].includes(access.errorCode)) return denied;
        const scope = await resolveBotHistoryScope(callerSessionId, callerMemoryScopeKey, db);
        if (changed()) return unavailable;
        if (scope.kind === 'denied') return denied;
        if (blocked()) return currentOnly;
        if (scope.kind === 'unscoped') return access.ok ? { ok: true, sessionIds: null } : denied;

        // 群专线仅标识会话，不能代替当前轮次的群主授权。
        const sessionIds = access.ok ? null : await listBotHistorySessionIds(scope.botId, db);
        if (changed()) return unavailable;
        if (scope.role === 'group') {
          try {
            const grant = await cloud?.authorizeGroupOwner?.(callerSessionId, scope.botId);
            if (!grant) return currentOnly;
            grant.assertCurrent();
          } catch {
            return changed() ? unavailable : currentOnly;
          }
        }
        if (changed()) return unavailable;
        return blocked() ? currentOnly : { ok: true, sessionIds };
      } catch (error) { return failure(error); }
    },
    ...(deps.taskInbox ? createTaskInboxHistory({
      ...deps.taskInbox,
      remoteVisibleOnly: false,
      isCallerBlocked: deps.companionCloud?.isCallerBlocked,
    }) : {}),
    async listWorkdirs(args) {
      try { return { ok: true, page: await listWorkdirsForHistory(args) }; }
      catch (error) { return failure(error); }
    },
    async listSessions(args) {
      try { return { ok: true, page: await listSessionsForHistory(args) }; }
      catch (error) { return failure(error); }
    },
    getMessages: cloudHistory ? cloudHistory.wrapGetMessages(getMessages) : getMessages,
    ...(cloudHistory ? { searchCompanionRooms: cloudHistory.searchCompanionRooms } : {}),
    async searchChatHistory(args) {
      try { return { ok: true, result: await searchChatHistoryHybrid(args) }; }
      catch (error) { return failure(error); }
    },
  };
}
