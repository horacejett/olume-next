import type { Message } from "./state.ts";
import { requireValue, text } from "./store.ts";

/** v121 Message.reactions 聚合合同；成员集合仅保存在服务端，me 随每次读取者计算。 */
export function reactionSummary(message: Message, actorId: string) {
  return message.reactionActors?.map((reaction) => ({
    emoji: reaction.emoji,
    count: reaction.actorIds.length,
    me: reaction.actorIds.includes(actorId),
  }));
}
export function setReaction(
  message: Message,
  actorId: string,
  body: Record<string, unknown>,
) {
  requireValue(
    Object.keys(body).every((key) =>
      ["operationId", "emoji", "present"].includes(key),
    ),
  );
  const emoji = text(body.emoji, 128);
  requireValue(typeof body.present === "boolean");
  const row = message.reactionActors?.find(
    (reaction) => reaction.emoji === emoji,
  );
  const exists = row?.actorIds.includes(actorId) ?? false;
  if (exists === body.present) return false;
  if (body.present) {
    if (row) row.actorIds.push(actorId);
    else (message.reactionActors ??= []).push({ emoji, actorIds: [actorId] });
  } else if (row) {
    row.actorIds = row.actorIds.filter((id) => id !== actorId);
    if (!row.actorIds.length)
      message.reactionActors = message.reactionActors!.filter(
        (reaction) => reaction !== row,
      );
  }
  return true;
}
export function reactorPage(message: Message, query: URLSearchParams) {
  requireValue(
    [...query.keys()].every((key) => ["emoji", "after", "limit"].includes(key)),
  );
  const emoji = text(query.get("emoji"), 128);
  const limit = Number(query.get("limit") ?? 100);
  const after = query.get("after");
  requireValue(
    Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 100 &&
      (after === null ||
        /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(after)),
  );
  const actors =
    message.reactionActors?.find((row) => row.emoji === emoji)?.actorIds ?? [];
  return [...actors]
    .sort()
    .filter((id) => after === null || id > after)
    .slice(0, limit)
    .map((actor_id) => ({ actor_id }));
}
