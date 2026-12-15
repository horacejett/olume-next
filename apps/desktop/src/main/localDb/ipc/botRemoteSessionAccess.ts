import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { isCompanionShadowed } from '../../companion-cloud/homes.js';
import { getDbClient } from '../client/current.js';
import { botProfiles, botSessionLinks, sessions } from '../schema.js';
import { isBotVisibleRemotely, remoteVisibleSessionSql } from './botRemoteVisibility.js';
import { captureDataOwnerBroadcastScope, isDataOwnerBroadcastScopeCurrent } from '../../device-link/broadcast-tap.js';
import type { RemoteBotSessionAccess, RemoteSessionLookupKind } from '../../device-link/remoteBotSessionBoundary.js';

/** Keep bind counts bounded and issue only one query at a time, even for huge rosters. */
const ACCESS_BATCH_SIZE = 200;

/** Fresh checks only: cached replies and replay must observe newly hidden companions. */
export async function readRemoteBotSessionAccessBatch(
  ids: readonly string[], kind: RemoteSessionLookupKind = 'session',
): Promise<Map<string, RemoteBotSessionAccess>> {
  // 批次读取期间可能迁出，所有分片完成后再按同一时刻的归属判定。
  const activeBots = new Map<string, string>();
  const uniqueIds = [...new Set(ids)];
  const access = new Map<string, RemoteBotSessionAccess>();
  if (!uniqueIds.length) return access;
  const owner = captureDataOwnerBroadcastScope();
  const db = getDbClient().drizzle;
  const denyAll = () => new Map(uniqueIds.map((id) => [id, 'hidden' as const]));
  for (let offset = 0; offset < uniqueIds.length; offset += ACCESS_BATCH_SIZE) {
    if (!isDataOwnerBroadcastScopeCurrent(owner)) return denyAll();
    const chunk = uniqueIds.slice(offset, offset + ACCESS_BATCH_SIZE);
    for (const id of chunk) access.set(id, 'missing');
    if (kind === 'bot') {
      const profiles = await db.select({ id: botProfiles.id, hiddenAt: botProfiles.hiddenAt, status: botProfiles.status })
        .from(botProfiles).where(inArray(botProfiles.id, chunk));
      if (!isDataOwnerBroadcastScopeCurrent(owner)) return denyAll();
      for (const profile of profiles) {
        access.set(profile.id, isBotVisibleRemotely(profile) ? 'visible' : 'hidden');
      }
    } else {
      const rows = await db.select({
        id: sessions.id,
        source: sessions.source,
        hiddenAt: sessions.hiddenAt,
        ...(kind === 'active-session' ? {
          botId: sql<string | null>`(SELECT bot_id FROM bot_session_links WHERE session_id = ${sessions.id} LIMIT 1)`,
        } : {}),
        visible: sql<number>`${sql.raw(remoteVisibleSessionSql('sessions'))}`,
      }).from(sessions)
        .where(inArray(sessions.id, chunk));
      if (!isDataOwnerBroadcastScopeCurrent(owner)) return denyAll();
      for (const row of rows) {
        if (row.source === 'bot' && row.botId) activeBots.set(row.id, row.botId);
        // 插件后台隐藏任务:列表类结果不返回,单任务读取/操作仍允许(插件页深链打开)。
        access.set(row.id, row.source !== 'bot' ? (row.hiddenAt != null ? 'background' : 'ordinary')
          : row.visible ? 'visible' : 'hidden');
      }
    }
  }
  for (const [sessionId, botId] of activeBots) {
    if (isCompanionShadowed(botId)) access.set(sessionId, 'hidden');
  }
  return access;
}

/** Never infer companion authority from a controller's cached Session or resource link. */
export async function readRemoteBotSessionAccess(sessionId: string, kind: RemoteSessionLookupKind = 'session'): Promise<RemoteBotSessionAccess> {
  return (await readRemoteBotSessionAccessBatch([sessionId], kind)).get(sessionId) ?? 'hidden';
}

/** 远程私聊话题只属于可见 BOT 的当前主会话，重放时也重新核对。 */
export async function isRemoteBotTopicRoot(botId: string, rootSessionId: string): Promise<boolean> {
  const owner = captureDataOwnerBroadcastScope();
  if (!isDataOwnerBroadcastScopeCurrent(owner)) return false;
  const [root] = await getDbClient().drizzle.select({ id: botSessionLinks.sessionId })
    .from(botSessionLinks)
    .innerJoin(botProfiles, eq(botProfiles.id, botSessionLinks.botId))
    .innerJoin(sessions, eq(sessions.id, botSessionLinks.sessionId))
    .where(and(
      eq(botProfiles.id, botId),
      eq(botProfiles.status, 'active'),
      or(isNull(botProfiles.hiddenAt), eq(botProfiles.hiddenAt, 0)),
      eq(botProfiles.canonicalSessionId, rootSessionId),
      eq(botSessionLinks.sessionId, rootSessionId),
      eq(botSessionLinks.role, 'canonical'),
      isNull(botSessionLinks.archivedAt),
      eq(sessions.source, 'bot'),
      eq(sessions.status, 'active'),
    )).limit(1);
  return !!root && isDataOwnerBroadcastScopeCurrent(owner);
}
