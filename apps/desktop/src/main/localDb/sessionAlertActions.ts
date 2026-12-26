// 改编自 Cindy v0.1.198 localDb/{sessionAlertActions,sessionActiveTurn}.ts（Apache-2.0，Copyright 2026 XD Inc.）。
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { mergeDismissedIntoErrorContent } from '../../shared/interruptedTurn.js';
import type { DbClient } from './client/DbClient.js';
import { messageToCamel } from './mapper.js';
import { messages, sessions } from './schema.js';
import {
  ackSessionTurnEndedIfUnchanged, listInterruptedPendingRows, pendingErrorTailIds,
} from './sessionActiveTurn.js';

/** 只记录本次完成前已出现的告警，后来的同名错误不能一起清除。 */
export async function observeSessionAlerts(client: DbClient, sessionId: string) {
  const db = client.drizzle;
  const [errors, turns] = await Promise.all([
    db.select({
      id: messages.id, clientId: messages.clientId, createdAt: messages.createdAt,
      content: messages.content, rowid: sql<number>`"messages".rowid`,
    }).from(messages).where(inArray(sql<number>`"messages".rowid`, pendingErrorTailIds(db, [sessionId]))),
    listInterruptedPendingRows(client, [sessionId]),
  ]);
  return { sessionId, error: errors[0], turn: turns[0] };
}

interface SessionAlertScope {
  client: DbClient;
  assertCommit(): void;
  where: SQL;
  waitForError(sessionId: string, clientId: string): Promise<void>;
  publishMessage(message: ReturnType<typeof messageToCamel>): void;
}

export async function dismissSessionAlerts(
  observed: Awaited<ReturnType<typeof observeSessionAlerts>>,
  scope: SessionAlertScope,
) {
  const { sessionId, error, turn } = observed;
  const db = scope.client.drizzle;
  if (error) {
    await scope.waitForError(sessionId, error.clientId);
    scope.assertCommit();
    const [row] = await db.update(messages)
      .set({ content: JSON.stringify(mergeDismissedIntoErrorContent(error.content)) })
      .where(and(
        eq(messages.sessionId, sessionId), eq(messages.id, error.id), eq(messages.clientId, error.clientId),
        eq(messages.createdAt, error.createdAt), eq(messages.content, error.content),
        sql`rowid = ${error.rowid}`,
        inArray(sql<number>`rowid`, pendingErrorTailIds(db, [sessionId])),
        inArray(messages.sessionId, db.select({ id: sessions.id }).from(sessions).where(scope.where)),
      )).returning();
    scope.assertCommit();
    if (row) scope.publishMessage(messageToCamel(row));
  }
  if (turn) {
    scope.assertCommit();
    await ackSessionTurnEndedIfUnchanged(sessionId, turn.startedAt, scope);
  }
}
