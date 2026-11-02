// makecindy/cindy v0.1.121，Apache-2.0；完整来源见 SOURCE.md。
/**
 * Main-chat share of a thread reply. The card stores only the two IDs; clients resolve the
 * author, text and files from the server's copy of the reply, so a card cannot put words
 * in someone else's name. `fallback` keeps older clients readable.
 */
export const BOT_GROUP_THREAD_SHARE_NAMESPACE = 'cindy.thread-share';
const THREAD_SHARE_REVISION = 1;
const THREAD_SHARE_FALLBACK_TEXT_MAX = 280;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One share per person and reply: retries and repeats replay the same server operation. */
export function botGroupThreadShareOperationId(messageId: string): string {
  return `thread-share:${messageId}`;
}

export function buildBotGroupThreadShareCard(input: { messageId: string; threadRootId: string; authorName: string; text: string }) {
  const text = input.text.replace(/\s+/g, ' ').trim();
  const clipped = text.length > THREAD_SHARE_FALLBACK_TEXT_MAX ? `${text.slice(0, THREAD_SHARE_FALLBACK_TEXT_MAX)}…` : text;
  const author = input.authorName.trim() || '…';
  return {
    type: 'card' as const, namespace: BOT_GROUP_THREAD_SHARE_NAMESPACE, schemaRevision: THREAD_SHARE_REVISION,
    fallback: clipped ? `↪ ${author}: ${clipped}` : `↪ ${author}`,
    data: { messageId: input.messageId, threadRootId: input.threadRootId },
  };
}

export function readBotGroupThreadShareCard(message: {
  deleted?: unknown; threadRootId?: unknown;
  content: readonly { type?: unknown; namespace?: unknown; schemaRevision?: unknown; data?: unknown }[];
}): { messageId: string; threadRootId: string } | null {
  // A share lives in the main chat; a card copied into a thread is just content.
  if (message.deleted === true || (message.threadRootId !== null && message.threadRootId !== undefined)) return null;
  // Classify the whole message, not a block: hiding mixed content would disagree with Agent history.
  if (message.content.length !== 1) return null;
  const card = message.content[0];
  if (card?.type !== 'card' || card.namespace !== BOT_GROUP_THREAD_SHARE_NAMESPACE
    || card.schemaRevision !== THREAD_SHARE_REVISION) return null;
  if (!card?.data || typeof card.data !== 'object' || Array.isArray(card.data)) return null;
  const { messageId, threadRootId } = card.data as Record<string, unknown>;
  if (typeof messageId !== 'string' || typeof threadRootId !== 'string' || !UUID.test(messageId) || !UUID.test(threadRootId)
    || messageId === threadRootId) return null;
  return { messageId, threadRootId };
}

