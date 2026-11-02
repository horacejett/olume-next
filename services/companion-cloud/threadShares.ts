import type { Block, Room } from "./state.ts";
import { requireValue, text } from "./store.ts";
import { readBotGroupThreadShareCard } from "./upstream/threadShare.ts";

/** 贴回只保存当前房间来源ID；fallback不参与身份、权限或唤醒判断。 */
export function threadShareBlock(
  value: Record<string, unknown>,
  room: Room,
): Block {
  const share = readBotGroupThreadShareCard({ content: [value] });
  requireValue(share && room.kind === "group", 400, "SHARE_UNAVAILABLE");
  requireValue(
    Object.keys(value).every((key) =>
      ["type", "namespace", "schemaRevision", "fallback", "data"].includes(key),
    ),
  );
  const source = room.messages.find(
    (message) => message.id === share.messageId,
  );
  requireValue(
    source &&
      !source.deleted &&
      source.threadRootId === share.threadRootId &&
      source.origin !== "system",
    400,
    "SHARE_UNAVAILABLE",
  );
  return {
    type: "card",
    namespace: "cindy.thread-share",
    schemaRevision: 1,
    fallback: text(value.fallback, 4000),
    data: { ...share },
  };
}

export function isThreadShare(
  blocks: Block[],
  threadRootId: string | null,
  mentions: unknown[],
  actorId: string,
) {
  if (!blocks.some((block) => block.namespace === "cindy.thread-share"))
    return false;
  requireValue(
    blocks.length === 1 &&
      threadRootId === null &&
      mentions.length === 1 &&
      mentions[0] === actorId,
    400,
    "SHARE_UNAVAILABLE",
  );
  return true;
}
