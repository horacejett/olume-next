/** 群内资料独立于账号资料和成员权限；公开 v121 nickname/avatar 合同的边界适配。 */
import type { GroupMember, GroupRoom, Owner, State } from "./state.ts";
import { groupMember } from "./groups.ts";
import { memberIdentity } from "./sharedGroups.ts";
import { requireValue, text } from "./store.ts";

/** 老域名引用仍可恢复；写入时另外核对当前对象服务的归属与密封状态。 */
export function validGroupAvatar(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/public\/avatars\/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/.test(
        url.pathname,
      )
    );
  } catch {
    return false;
  }
}

export function authorizeMemberProfile(
  state: State,
  host: Owner,
  room: GroupRoom,
  caller: Owner,
  body: Record<string, unknown>,
): GroupMember {
  const id = text(body.actorId);
  const member = groupMember(room, id);
  const identity = memberIdentity(state, host, room, id);
  requireValue(
    member.state === "joined" &&
      !identity.actor.disabled &&
      identity.owner.human.id === caller.human.id,
    403,
    "ACTOR_NOT_OWNED",
  );
  return member;
}

export function updateMemberProfile(
  room: GroupRoom,
  member: GroupMember,
  body: Record<string, unknown>,
  assertAvatar?: (url: string) => void,
): boolean {
  requireValue(
    Object.keys(body).every((key) =>
      ["operationId", "actorId", "nickname", "avatar"].includes(key),
    ),
  );
  requireValue(body.nickname !== undefined || body.avatar !== undefined);
  let nickname = member.nickname;
  if (body.nickname !== undefined) {
    requireValue(body.nickname === null || typeof body.nickname === "string");
    nickname = body.nickname?.trim() || null;
    requireValue(nickname === null || nickname.length <= 40);
  }
  let avatar = member.groupAvatar ?? null;
  if (body.avatar !== undefined) {
    requireValue(assertAvatar, 501, "OBJECTS_UNAVAILABLE");
    requireValue(body.avatar === null || validGroupAvatar(body.avatar));
    avatar = body.avatar;
    if (avatar !== null) assertAvatar(avatar);
  }
  if (nickname === member.nickname && avatar === (member.groupAvatar ?? null))
    return false;
  member.nickname = nickname;
  member.groupAvatar = avatar;
  room.revision++;
  return true;
}
