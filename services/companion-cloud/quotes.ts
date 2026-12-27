import type { Block, Room } from "./state.ts";
import { object, requireValue, text } from "./store.ts";
import { readBotGroupQuote, readBotGroupQuoteCard } from "./upstream/botGroupQuote.ts";

/** 引用是成员提供的内容快照；不从它推导作者身份、接收人、角色或工具权。 */
export function quoteBlock(
  value: Record<string, unknown>,
  room: Room,
  threadRootId: string | null = null,
): Block {
  requireValue(value.namespace === "cindy.quote", 501, "UNSUPPORTED_CONTENT");
  requireValue(
    Object.keys(value).every((key) =>
      ["type", "namespace", "schemaRevision", "fallback", "data"].includes(key),
    ),
  );
  const quote = readBotGroupQuoteCard(value);
  requireValue(quote, 400, "INVALID_QUOTE");
  const source = room.messages.find(
    (message) => message.id === quote.messageId,
  );
  requireValue(
    source &&
      !source.deleted &&
      (source.threadRootId === null || source.threadRootId === threadRootId) &&
      source.origin !== "system" &&
      !source.content.some((block) => block.namespace === "cindy.plan"),
    400,
    "QUOTE_UNAVAILABLE",
  );
  return {
    type: "card",
    namespace: "cindy.quote",
    schemaRevision: 1,
    fallback: text(value.fallback, 4000),
    data: object(value.data),
  };
}

/** 引用本身不是新消息正文；一条消息只含一份引用，与原输入框的单选语义一致。 */
export function validateQuoteBody(blocks: Block[]) {
  const quotes = blocks.filter((block) => block.namespace === "cindy.quote");
  if (!quotes.length) return;
  requireValue(
    quotes.length === 1 &&
      blocks.some(
        (block) =>
          block.type === "media" ||
          (block.type === "text" && block.text?.trim()),
      ),
    400,
    "INVALID_QUOTE",
  );
}

// 来自 makecindy/cindy v0.1.206 (ac1bb38) packages/maker-shared/src/botGroupQuote.ts，Apache-2.0。
function isBotGroupQuoteSource(message: { id: string; threadRootId?: string | null }, rootId?: string | null): boolean {
  return rootId ? (message.threadRootId ?? message.id) === rootId : !message.threadRootId;
}

/** v206 双端在话题回复时同时发送 replyToId 和引用卡。只存原卡，拒绝跨话题指向。 */
export function validateThreadReply(room: Room, blocks: Block[], root: string | null, target: unknown) {
  requireValue(
    root && readBotGroupQuote(blocks)?.messageId === target &&
      (target === root || room.messages.some(message => message.id === target && isBotGroupQuoteSource(message, root))),
    400,
    "QUOTE_UNAVAILABLE",
  );
}

/** 计划控制卡不能充当普通请求；引用卡保留原普通消息语义。 */
export function hasControlCard(blocks: readonly Block[]) {
  return blocks.some(
    (block) => block.type === "card" && block.namespace !== "cindy.quote",
  );
}
