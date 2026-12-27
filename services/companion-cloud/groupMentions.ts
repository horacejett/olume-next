import { groupMember } from "./groups.ts";
import type { Actor, GroupRoom, Message } from "./state.ts";
import { requireValue } from "./store.ts";
import { canMentionAllInBotGroup } from "./upstream/mentionAudience.ts";

/** 管理员可调整 @所有人，群主才能调整 @所有 BOT。角色在幂等重放前检查。 */
export function changeMentionPolicy(
  room: GroupRoom, actor: Actor, enabled: boolean, humans: unknown, bots: unknown,
) {
  requireValue(actor.kind === "human", 403, "ADMIN_REQUIRED");
  for (const [value, key] of [
    [humans, "allow_member_mention_all"], [bots, "allow_mention_all_bots"],
  ] as const) {
    if (value === undefined) continue;
    requireValue(enabled || (value === false && room[key]), 501, "UNSUPPORTED_CAPABILITY");
    requireValue(typeof value === "boolean");
    room[key] = value;
  }
}

/** 桌面会预展开范围，移动端只附显式点名。收件人在提交时冻结，BOT 执行仍逐一复核访客授权。 */
export function resolveMentions(
  room: GroupRoom, sender: Actor, named: unknown, audience: unknown, actor: (id: string) => Actor,
): { mentions: string[]; mentionAudience?: Message["mentionAudience"] } {
  const ids = named ?? [];
  requireValue(Array.isArray(ids) && ids.every(id => typeof id === "string"));
  const mentions = new Set<string>(ids);
  if (audience === undefined) return { mentions: [...mentions] };
  requireValue(audience === "humans" || audience === "bots" || audience === "everyone");
  if (audience !== "bots")
    requireValue(canMentionAllInBotGroup({
      serverBacked: true, supportsMemberMentionAll: true, allowMemberMentionAll: room.allow_member_mention_all,
      members: [{ isSelf: true, role: groupMember(room, sender.id).role }],
    }), 403, "ALL_HUMANS_MENTION_FORBIDDEN");
  if (audience !== "humans") requireValue(room.allow_mention_all_bots, 403, "ALL_BOTS_MENTION_DISABLED");
  for (const member of room.members) {
    if (member.state !== "joined" || member.actorId === sender.id) continue;
    const recipient = actor(member.actorId);
    if (audience === "everyone" || (audience === "humans" ? recipient.kind === "human" : recipient.kind === "bot"))
      mentions.add(member.actorId);
  }
  return { mentions: [...mentions], mentionAudience: audience };
}
