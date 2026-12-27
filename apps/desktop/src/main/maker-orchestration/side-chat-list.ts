import { and, asc, eq, exists, inArray, isNull, notInArray } from 'drizzle-orm';

import { getDbClient } from '../localDb/client/current';
import { sessions } from '../localDb/schema';

export async function listSideChats(sourceSessionId: string): Promise<Array<{ id: string }>> {
  const db = getDbClient().drizzle;
  const parent = db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.id, sourceSessionId), isNull(sessions.hiddenAt),
    inArray(sessions.status, ['active', 'archived']),
    notInArray(sessions.source, ['bot', 'review', 'side-chat']),
  ));
  return db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.parentSessionId, sourceSessionId), eq(sessions.source, 'side-chat'), isNull(sessions.hiddenAt),
    inArray(sessions.status, ['active', 'archived']), exists(parent),
  )).orderBy(asc(sessions.createdAt));
}
