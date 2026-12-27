// 来自 makecindy/cindy v0.1.206 的历史读取，Apache-2.0。沿用本地排除已同步消息的过滤。
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { getDbClient } from '../localDb/client/current.js';
import { messages } from '../localDb/schema.js';
import { COMPANION_HISTORY_CLIENT_PREFIX, type CompanionMirrorCursor, type CompanionMirrorRow } from './mirror.js';

const mirrorColumns = {
  id: messages.id, clientId: messages.clientId, role: messages.role, content: messages.content,
  agentMeta: messages.agentMeta, createdAt: messages.createdAt,
};
const visibleRows = (sessionId: string) => and(eq(messages.sessionId, sessionId), isNull(messages.rewindAt),
  inArray(messages.role, ['user', 'assistant']));

export async function readMirrorRowsAfter(sessionId: string, cursor: CompanionMirrorCursor, limit: number): Promise<CompanionMirrorRow[]> {
  return getDbClient().drizzle.select(mirrorColumns).from(messages)
    .where(and(visibleRows(sessionId),
      sql`substr(${messages.clientId}, 1, ${COMPANION_HISTORY_CLIENT_PREFIX.length}) <> ${COMPANION_HISTORY_CLIENT_PREFIX}`,
      sql`(${messages.createdAt}, ${messages.id}) > (${cursor.createdAt}, ${cursor.id})`))
    .orderBy(asc(messages.createdAt), asc(messages.id)).limit(limit);
}

export async function readMirrorRowsBefore(sessionId: string, cursor: CompanionMirrorCursor, limit: number): Promise<CompanionMirrorRow[]> {
  return getDbClient().drizzle.select(mirrorColumns).from(messages)
    .where(and(visibleRows(sessionId),
      sql`substr(${messages.clientId}, 1, ${COMPANION_HISTORY_CLIENT_PREFIX.length}) <> ${COMPANION_HISTORY_CLIENT_PREFIX}`,
      sql`(${messages.createdAt}, ${messages.id}) < (${cursor.createdAt}, ${cursor.id})`))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(limit);
}

export async function readLatestMirrorRows(sessionId: string, limit: number,
  options: { excludeClientIdPrefix?: string } = {}): Promise<CompanionMirrorRow[]> {
  const prefix = options.excludeClientIdPrefix;
  return getDbClient().drizzle.select(mirrorColumns).from(messages)
    .where(prefix ? and(visibleRows(sessionId), or(isNull(messages.clientId), sql`substr(${messages.clientId}, 1, ${prefix.length}) <> ${prefix}`)) : visibleRows(sessionId))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(limit);
}
