// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.206 ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87
// 摘取 packages/maker-shared/src/botGroupChat.ts 的入群规则、类型及备注规范化，保留原实现。
export const BOT_GROUP_JOIN_REQUEST_NOTE_MAX_CHARS = 200;
export const BOT_GROUP_JOIN_REQUEST_REASON_MAX_CHARS = 120;
export type BotGroupJoinVerification = 'open' | 'external_approval' | 'approval_required' | 'closed';
export function normalizeBotGroupJoinNote(value: unknown, maxChars = BOT_GROUP_JOIN_REQUEST_NOTE_MAX_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const chars = Array.from(trimmed);
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') : trimmed;
}
