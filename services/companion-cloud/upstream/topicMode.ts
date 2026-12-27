/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/botGroupChat.ts，Apache-2.0。
 * 仅摘取群话题标题、权限、执行目标和模式切换事件的原类型与纯函数。
 */
export const BOT_GROUP_TOPIC_TITLE_MAX_CHARS = 80;

export const BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE = 'cindy.chat-mode-changed';

export type BotGroupChatMode = 'standard' | 'topic';
export type BotGroupTopicPostPermission = 'all' | 'managers';

export interface BotGroupChatModeChangeEvent {
  chatMode: BotGroupChatMode;
  actorName?: string | null;
}
export type BotGroupMemberRole = 'owner' | 'admin' | 'member' | 'guest';

export function normalizeBotGroupTopicTitle(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  const chars = Array.from(collapsed);
  return chars.length > BOT_GROUP_TOPIC_TITLE_MAX_CHARS
    ? chars.slice(0, BOT_GROUP_TOPIC_TITLE_MAX_CHARS).join('').trimEnd()
    : collapsed;
}

export function resolveBotGroupEffectiveThreadRootId(input: {
  chatMode?: BotGroupChatMode | null;
  sourceMessageId: string;
  sourceThreadRootId?: string | null;
  targetThreadRootId?: string | null;
}): string | null {
  if (input.targetThreadRootId !== undefined) return input.targetThreadRootId;
  if (input.chatMode === 'topic') return input.sourceThreadRootId ?? input.sourceMessageId;
  return input.sourceThreadRootId ?? null;
}

export function botGroupExecutionThreadScope(
  chatMode: BotGroupChatMode | undefined,
  execution: { source_message_id: string; plan_id?: string | null; target_thread_root_id?: string | null },
  source?: { threadRootId?: string | null } | null,
): string | null | undefined {
  if (execution.plan_id) return null;
  if (!source && execution.target_thread_root_id === undefined) return undefined;
  return resolveBotGroupEffectiveThreadRootId({
    chatMode, sourceMessageId: execution.source_message_id, sourceThreadRootId: source?.threadRootId,
    targetThreadRootId: execution.target_thread_root_id,
  });
}

export function canPostNewBotGroupTopic(input: {
  chatMode?: BotGroupChatMode | null;
  topicPostPermission?: BotGroupTopicPostPermission | null;
  viewerRole?: BotGroupMemberRole | null;
}): boolean {
  if (input.chatMode !== 'topic' || input.topicPostPermission !== 'managers') return true;
  return input.viewerRole === 'owner' || input.viewerRole === 'admin';
}

export function isBotGroupThreadShareAllowed(chatMode?: BotGroupChatMode | null): boolean {
  return chatMode !== 'topic';
}

export function canLockBotGroupTopic(input: {
  supportsTopicLock?: boolean;
  chatMode?: BotGroupChatMode | null;
  viewerRole?: BotGroupMemberRole | null;
  threadRootId?: string | null;
  messageAuthorKind?: 'human' | 'bot' | 'integration' | 'system' | null;
  messageOrigin?: string | null;
  deleted?: boolean;
  locked?: boolean;
}): boolean {
  if (
    !input.supportsTopicLock
    || input.deleted
    || input.threadRootId
    || input.messageOrigin === 'system'
    || input.messageAuthorKind === 'system'
  ) {
    return false;
  }
  if (input.viewerRole !== 'owner' && input.viewerRole !== 'admin') return false;
  return input.chatMode === 'topic' || input.locked === true;
}

export function readBotGroupChatModeChangeEvent(message: {
  deleted?: unknown;
  origin?: unknown;
  content: readonly { type?: unknown; namespace?: unknown; schemaRevision?: unknown; data?: unknown }[];
}): BotGroupChatModeChangeEvent | null {
  if (message.deleted === true) return null;
  const card = message.content.find(
    block => block.type === 'card'
      && block.namespace === BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE
      && block.schemaRevision === 1,
  );
  if (!card?.data || typeof card.data !== 'object' || Array.isArray(card.data)) return null;
  const data = card.data as Record<string, unknown>;
  if (data.chatMode !== 'standard' && data.chatMode !== 'topic') return null;
  const actorName = typeof data.actorName === 'string' && data.actorName.trim() ? data.actorName.trim() : null;
  return { chatMode: data.chatMode, ...(actorName ? { actorName } : {}) };
}

export function buildBotGroupChatModeChangeCard(
  chatMode: BotGroupChatMode,
  fallback: string,
  actorName?: string | null,
) {
  return {
    type: 'card' as const,
    namespace: BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE,
    schemaRevision: 1,
    fallback,
    data: { chatMode, ...(actorName?.trim() ? { actorName: actorName.trim() } : {}) },
  };
}
