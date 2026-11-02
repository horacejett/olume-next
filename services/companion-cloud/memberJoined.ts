import type { Execution, MemberJoinedTrigger, Message } from "./state.ts";
import { canonical, requireValue } from "./store.ts";

/** 按固定v121 runExecution的可信源合同适配；卡片本身不能授予system身份。 */
export function joinedTrigger(message: Message): MemberJoinedTrigger {
  const card = message.content[0];
  requireValue(
    message.origin === "system" &&
      !message.deleted &&
      message.threadRootId === null &&
      message.author.kind === "human" &&
      message.content.length === 1 &&
      card?.type === "card" &&
      card.namespace === "cindy.membership" &&
      card.schemaRevision === 1 &&
      card.data?.type === "member.joined" &&
      card.data.actorId === message.authorId &&
      typeof card.data.displayName === "string" &&
      card.data.displayName.trim(),
    409,
    "SOURCE_EVENT_UNAVAILABLE",
  );
  requireValue(
    Object.keys(card.data).every((key) =>
      ["type", "actorId", "displayName"].includes(key),
    ),
    409,
    "SOURCE_EVENT_UNAVAILABLE",
  );
  return {
    type: "member.joined",
    messageId: message.id,
    actorId: message.authorId,
    displayName: card.data.displayName,
  };
}
export function validateJoinedExecution(e: Execution, source: Message) {
  if (source.origin !== "system") {
    requireValue(
      e.trigger === undefined && e.trigger_type === undefined,
      409,
      "SOURCE_EVENT_UNAVAILABLE",
    );
    return;
  }
  const trigger = joinedTrigger(source);
  requireValue(
    e.trigger_type === "member.joined" &&
      canonical(e.trigger) === canonical(trigger) &&
      e.requester_id === trigger.actorId &&
      e.context_seq === source.seq &&
      e.plan_id === undefined &&
      e.plan_step === undefined &&
      e.cycle === 1 &&
      (!e.requesterAuthorization ||
        e.requesterAuthorization.memberRevision === source.admissionRevision),
    409,
    "SOURCE_EVENT_UNAVAILABLE",
  );
}
