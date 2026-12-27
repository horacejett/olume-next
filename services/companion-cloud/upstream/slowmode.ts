/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/botGroupChat.ts，Apache-2.0。
 * 仅摘取慢速模式的间隔、豁免、作用域和冷却计算规则。
 */
import type { BotGroupChatMode, BotGroupMemberRole } from "./topicMode.ts";

export const BOT_GROUP_SLOWMODE_MAX_SECONDS = 86_400;
export type BotGroupSlowmodeScope = 'topic_post' | 'message';

export function normalizeBotGroupSlowmodeSeconds(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(BOT_GROUP_SLOWMODE_MAX_SECONDS, Math.floor(raw));
}

export function isBotGroupSlowmodeExempt(
  role?: BotGroupMemberRole | null,
  actorKind?: 'human' | 'bot' | 'integration' | null,
): boolean {
  if (actorKind === 'bot' || actorKind === 'integration') return true;
  return role === 'owner' || role === 'admin';
}

export function resolveBotGroupSlowmodeScope(input: {
  chatMode?: BotGroupChatMode | null;
  threadRootId?: string | null;
}): BotGroupSlowmodeScope {
  return input.chatMode === 'topic' && !input.threadRootId ? 'topic_post' : 'message';
}

export function activeBotGroupSlowmodeSeconds(input: {
  supportsSlowmode?: boolean;
  chatMode?: BotGroupChatMode | null;
  threadRootId?: string | null;
  slowmodeSeconds?: number | null;
  topicPostSlowmodeSeconds?: number | null;
  viewerRole?: BotGroupMemberRole | null;
  viewerActorKind?: 'human' | 'bot' | 'integration' | null;
}): number {
  if (!input.supportsSlowmode || isBotGroupSlowmodeExempt(input.viewerRole, input.viewerActorKind)) return 0;
  const scope = resolveBotGroupSlowmodeScope({ chatMode: input.chatMode, threadRootId: input.threadRootId });
  return scope === 'topic_post'
    ? normalizeBotGroupSlowmodeSeconds(input.topicPostSlowmodeSeconds)
    : normalizeBotGroupSlowmodeSeconds(input.slowmodeSeconds);
}

export function computeBotGroupSlowmodeCooldownMs(input: {
  intervalSeconds: number;
  lastSentAt?: number | null;
  serverRetryAt?: number | null;
  now?: number;
}): number {
  const interval = normalizeBotGroupSlowmodeSeconds(input.intervalSeconds);
  if (interval <= 0) return 0;
  const now = input.now ?? Date.now();
  const localUntil = typeof input.lastSentAt === 'number' && Number.isFinite(input.lastSentAt)
    ? input.lastSentAt + interval * 1_000
    : 0;
  const serverUntil = typeof input.serverRetryAt === 'number' && Number.isFinite(input.serverRetryAt)
    ? input.serverRetryAt
    : 0;
  const until = Math.max(localUntil, serverUntil);
  return until > now ? until - now : 0;
}
