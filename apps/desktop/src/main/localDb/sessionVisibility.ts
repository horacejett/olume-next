import { and, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../shared/sessionSource.js';
import type { DbClient } from './client/DbClient.js';
import { botSessionLinks, sessions } from './schema.js';

export function ordinaryTaskSourceFilter(): SQL | undefined {
  // 本地库没有 side_chat_promoted。追问仅允许从所属主任务打开。
  return inArray(sessions.source, DESKTOP_TASK_LIST_SESSION_SOURCES);
}

export function pluginObservableSessionFilter(): SQL | undefined {
  return and(
    inArray(sessions.status, ['active', 'archived']),
    isNull(sessions.hiddenAt),
    isNull(botSessionLinks.sessionId),
    ne(sessions.source, 'bot'),
    ne(sessions.source, 'review'),
    sql`${sessions.source} <> 'plugin-page'`,
    or(isNull(sessions.orcaRole), ne(sessions.orcaRole, 'worker')),
    isNull(sessions.orcaRemoteLead),
  );
}

export function pluginSessionStatusFilter(ids: string[]): SQL | undefined {
  return and(inArray(sessions.id, ids), pluginObservableSessionFilter(), ordinaryTaskSourceFilter());
}

export function selectVisiblePluginSessionStatusIds(db: DbClient['drizzle'], ids: string[]) {
  return db.select({ id: sessions.id }).from(sessions)
    .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, sessions.id))
    .where(pluginSessionStatusFilter(ids));
}
