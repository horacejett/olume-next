export interface BotSessionInputSnapshot {
  source: string;
  role: string | null;
  profileStatus: string | null;
}

export const BOT_INACTIVE_INPUT_MESSAGE = 'BOT 当前未启用，请先恢复 BOT 后再发送消息。';

export function botSessionInputBlockReason(
  snapshot: BotSessionInputSnapshot | null,
): string | null {
  if (!snapshot || snapshot.source !== 'bot') return null;
  if (!snapshot.role || !snapshot.profileStatus) {
    return 'Bot 任务的归属信息不完整，无法继续发送消息';
  }
  if (snapshot.role === 'history') {
    return 'Bot 历史任务为只读，不能继续发送消息';
  }
  if (snapshot.profileStatus !== 'active') {
    return BOT_INACTIVE_INPUT_MESSAGE;
  }
  return null;
}

export const SHADOWED_COMPANION_INPUT_MESSAGE =
  'This teammate now runs on its main computer; continue it there or take it over on this computer';

/** 主对话与私聊话题共用伙伴归属。独立委派任务保留自己的输入权限。 */
export function isShadowedCompanionCanonical(
  link: { role?: string | null; botId?: string | null } | null | undefined,
  isShadowed: (botId: string) => boolean,
): boolean {
  return (link?.role === 'canonical' || link?.role === 'thread') && !!link.botId && isShadowed(link.botId);
}
