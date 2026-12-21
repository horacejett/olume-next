import { eq } from 'drizzle-orm';

import { getDbClient } from '../localDb/client/current.js';
import { createBotCanonicalSession } from '../localDb/ipc/bots.js';
import { botProfiles, botSessionLinks, sessions } from '../localDb/schema.js';
import { resolveBotCanonicalSession } from './botCanonicalSessionRegistry.js';

export type EnsureBotCanonicalSessionResult =
  | { ok: true; sessionId: string }
  | { ok: false; errorCode: string; message: string };

export async function ensureBotCanonicalSession(
  botId: string,
  opts: { beforeRecovery?: () => Promise<void>; onCreated?: (sessionId: string) => void } = {},
): Promise<EnsureBotCanonicalSessionResult> {
  const db = getDbClient().drizzle;
  const [profile] = await db
    .select({ id: botProfiles.id, currentVersion: botProfiles.currentVersion, status: botProfiles.status })
    .from(botProfiles)
    .where(eq(botProfiles.id, botId))
    .limit(1);
  if (!profile || profile.status !== 'active') {
    return { ok: false, errorCode: 'TARGET_BOT_INACTIVE', message: '目标 BOT 已暂停或归档' };
  }
  const { beforeRecovery, onCreated } = opts;
  await beforeRecovery?.();
  const registered = await resolveBotCanonicalSession(profile.id);
  let expected = registered.status === 'resolved' ? registered.sessionId : null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (expected) {
      const [current] = await db
        .select({ status: sessions.status, source: sessions.source, botId: botSessionLinks.botId, role: botSessionLinks.role })
        .from(sessions)
        .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, sessions.id))
        .where(eq(sessions.id, expected))
        .limit(1);
      if (current?.status === 'active' && current.source === 'bot'
        && current.botId === profile.id && current.role === 'canonical') {
        return { ok: true, sessionId: expected };
      }
    }
    await beforeRecovery?.();
    const created = await createBotCanonicalSession({
      botId: profile.id,
      expectedCanonicalSessionId: expected,
      expectedProfileVersion: profile.currentVersion,
    }, beforeRecovery);
    if (created.created) onCreated?.(created.canonicalSessionId);
    expected = created.canonicalSessionId;
  }
  return { ok: false, errorCode: 'TARGET_CANONICAL_UNAVAILABLE', message: '目标 BOT 的主任务正在变化，请稍后重试发送' };
}
