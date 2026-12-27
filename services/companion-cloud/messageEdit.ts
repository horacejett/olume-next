import { isDeepStrictEqual } from "node:util";
import { topicTitle } from "./topicMode.ts";
import type { Actor, GroupRoom, Message } from "./state.ts";
import { object, requireValue } from "./store.ts";
import { buildEditedBotGroupContent } from "./upstream/botGroupMessageEdit.ts";

export function editableMessage(room: GroupRoom, actor: Actor, id: string) {
  const source = room.messages.find((message) => message.id === id);
  requireValue(source, 404, "MESSAGE_NOT_FOUND");
  requireValue(!source.deleted, 409, "MESSAGE_DELETED");
  requireValue(source.origin !== "system", 403, "SYSTEM_MESSAGE_READ_ONLY");
  requireValue(
    actor.kind === "human" && actor.id === source.authorId,
    403,
    "AUTHOR_REQUIRED",
  );
  requireValue(source.origin === "user", 400, "MESSAGE_NOT_EDITABLE");
  return source;
}

/** 只接受从原消息重建的整组块。引用、附件和其他元数据不能由一次正文编辑替换。 */
export function editMessage(source: Message, body: Record<string, unknown>, topicMode = false) {
  const revision = source.revision ?? 1;
  requireValue(
    Object.keys(body).every((key) =>
      ["operationId", "expectedRevision", "content", "title"].includes(key),
    ),
  );
  requireValue(
    typeof body.expectedRevision === "number" &&
      Number.isSafeInteger(body.expectedRevision) &&
      body.expectedRevision > 0,
  );
  requireValue(body.expectedRevision === revision, 409, "REVISION_CONFLICT", {
    revision,
  });
  requireValue(Array.isArray(body.content) && body.content.length <= 32);
  const textBlock = body.content
    .map(object)
    .find((block) => block.type === "text");
  const nextText = textBlock ? textBlock.text : "";
  requireValue(typeof nextText === "string");
  const built = buildEditedBotGroupContent(source.content, nextText);
  if (!built.ok) requireValue(false, 400, built.errorCode);
  requireValue(isDeepStrictEqual(body.content, built.content));
  const title = body.title === undefined ? source.title :
    topicTitle(body.title, !source.threadRootId && (topicMode || !!source.title));
  if (built.unchanged && (source.title ?? null) === (title ?? null)) return false;
  if (title !== undefined) source.title = title;
  // 重建只会复用已持久化的原块和创建普通文本块。
  source.content = built.content as Message["content"];
  source.revision = revision + 1;
  return true;
}
