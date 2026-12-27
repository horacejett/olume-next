import { randomUUID } from "node:crypto";
import type { Actor, GroupMember, GroupRoom, Owner, Room } from "./state.ts";
import { canonical, requireValue, text } from "./store.ts";
import { groupRepositoryLabel, readGroupRepository, type GroupRepository } from "./upstream/groupRepository.ts";

// 群历史按字节分批返回，客户端用上一页末条的序号继续取完整记录。
export const groupHistoryPageBytes = 2 * 1024 * 1024;

// 上游桌面先在本地解析地址。这里只接收解析后精确的公开字段，不能携带目录、凭据或查询串。
export function validGroupRepository(value: unknown): value is GroupRepository {
  const parsed = readGroupRepository(value);
  return !!parsed && groupRepositoryLabel(parsed).length <= 600 &&
    !(parsed.kind === "github" && /\/\.{1,2}$/.test(parsed.repo)) && canonical(parsed) === canonical(value);
}

export function ownedActor(o: Owner, id: string): Actor {
  const found = id === o.human.id ? o.human : o.actors.find((a) => a.id === id);
  requireValue(found, 404, "MEMBER_NOT_FOUND");
  return found;
}
export function roomMemberIds(o: Owner, r: Room): string[] {
  return r.kind === "direct"
    ? [o.human.id, r.botId]
    : r.members.filter((m) => m.state === "joined").map((m) => m.actorId);
}
export function requireNotDissolved(r: Room) {
  requireValue(r.kind !== "group" || !r.dissolved_at, 409, "GROUP_DISSOLVED");
}
export function requireRoomAccess(o: Owner, r: Room, a: Actor, write = false) {
  requireValue(
    !a.disabled && roomMemberIds(o, r).includes(a.id),
    403,
    "NOT_MEMBER",
  );
  if (write) {
    requireNotDissolved(r);
    requireValue(!r.archived, 409, "CONVERSATION_ARCHIVED");
  }
}
export function groupMember(r: GroupRoom, id: string): GroupMember {
  const found = r.members.find((m) => m.actorId === id);
  requireValue(found, 404, "MEMBER_NOT_FOUND");
  return found;
}
export function requireGroupManager(r: GroupRoom, a: Actor, owner = false) {
  const member = groupMember(r, a.id);
  requireValue(
    member.state === "joined" &&
      (owner
        ? member.role === "owner"
        : ["owner", "admin"].includes(member.role)),
    403,
    owner ? "OWNER_REQUIRED" : "ADMIN_REQUIRED",
  );
}
export function createGroup(
  o: Owner,
  name: unknown,
  participants: unknown,
  date: string,
): GroupRoom {
  requireValue(
    Array.isArray(participants) &&
      participants.length <= 6 &&
      new Set(participants).size === participants.length,
  );
  const actors = participants.map((id) => ownedActor(o, text(id)));
  requireValue(
    actors.every((a) => a.kind === "bot" && !a.disabled),
    403,
    "MEMBER_UNAVAILABLE",
  );
  return {
    id: randomUUID(),
    name: text(name, 40).trim(),
    kind: "group",
    revision: 1,
    archived: false,
    created_at: date,
    updated_at: date,
    response_mode: "all",
    speaking_mode: "auto",
    topic: "",
    description: "",
    organizer_id: null,
    dissolved_at: null,
    dissolved_by: null,
    messages: [],
    executions: [],
    rounds: [],
    reads: {},
    members: [o.human, ...actors].map((a) => ({
      actorId: a.id,
      state: "joined",
      role: a.kind === "human" ? "owner" : "member",
      accessRevision: 1,
      nickname: null,
      ...(a.kind === "bot" ? { guestAccess: "chat" as const } : {}),
    })),
  };
}
export function updateGroup(
  o: Owner,
  r: GroupRoom,
  a: Actor,
  b: Record<string, unknown>,
  resolveActor = (id: string) => ownedActor(o, id),
) {
  requireGroupManager(r, a);
  requireNotDissolved(r);
  requireValue(b.expectedRevision === r.revision, 409, "REVISION_CONFLICT", {
    revision: r.revision,
  });
  requireValue(
    Object.keys(b).every((key) =>
      [
        "operationId",
        "expectedRevision",
        "name",
        "topic",
        "description",
        "responseMode",
        "speakingMode",
        "organizerId",
        "archived",
      ].includes(key),
    ),
  );
  if (b.name !== undefined) {
    const name = text(b.name, 40).trim();
    requireValue(name);
    r.name = name;
  }
  for (const key of ["topic", "description"] as const)
    if (b[key] !== undefined) {
      requireValue(
        typeof b[key] === "string" &&
          b[key].length <= (key === "topic" ? 250 : 2000),
      );
      r[key] = b[key];
    }
  if (b.responseMode !== undefined) {
    requireValue(b.responseMode === "all" || b.responseMode === "mentioned");
    r.response_mode = b.responseMode;
  }
  if (b.speakingMode !== undefined) {
    requireValue(b.speakingMode === "auto" || b.speakingMode === "sequential");
    r.speaking_mode = b.speakingMode;
  }
  if (b.organizerId !== undefined) {
    if (b.organizerId !== null) {
      const id = text(b.organizerId);
      requireValue(
        groupMember(r, id).state === "joined" &&
          resolveActor(id).kind === "bot",
        400,
        "INVALID_ORGANIZER",
      );
    }
    r.organizer_id = b.organizerId as string | null;
  }
  if (b.archived !== undefined) {
    requireValue(typeof b.archived === "boolean");
    r.archived = b.archived;
  }
  r.revision++;
}
export function changeGroupMember(
  o: Owner,
  r: GroupRoom,
  a: Actor,
  b: Record<string, unknown>,
  target = ownedActor(o, text(b.actorId)),
  targetOwner = o,
  foreignOwner?: string,
) {
  const id = text(b.actorId);
  const action = String(b.action);
  requireValue(
    ["invite", "remove", "leave", "role", "ban", "unban"].includes(action),
  );
  requireValue(
    Object.keys(b).every((key) =>
      ["operationId", "actorId", "action", "role"].includes(key),
    ),
  );
  if (action === "leave") requireValue(a.id === id, 403, "PERMISSION_DENIED");
  else if (action !== "invite") requireGroupManager(r, a, action === "role");
  let member = r.members.find((m) => m.actorId === id);
  requireValue(member?.role !== "owner", 403, "OWNER_REQUIRED");
  if (action === "invite") {
    requireValue(
      a.id === targetOwner.human.id ||
        (targetOwner.actors.some((bot) => bot.id === a.id) &&
          ["owner", "admin"].includes(groupMember(r, a.id).role)),
      403,
      "PERMISSION_DENIED",
    );
    requireValue(
      target.kind === "bot" && !target.disabled,
      403,
      "MEMBER_UNAVAILABLE",
    );
    requireValue(member?.state !== "banned", 403, "MEMBER_BANNED");
    requireValue(
      r.members.some(
        (m) => m.actorId === targetOwner.human.id && m.state === "joined",
      ) && !targetOwner.human.disabled,
      409,
      "BOT_OWNER_NOT_IN_GROUP",
    );
    if (member?.state === "joined") return member;
    requireValue(
      r.members.filter((m) => m.state === "joined").length < 7,
      409,
      "MEMBER_LIMIT",
    );
    if (!member) {
      member = {
        actorId: id,
        state: "joined",
        role: "member",
        accessRevision: 0,
        nickname: null,
        guestAccess: "chat",
        ...(foreignOwner ? { foreignOwner } : {}),
      };
      r.members.push(member);
    }
    member.state = "joined";
    member.role = "member";
    // 重新入群重新开始，不恢复上次的工具授权。
    member.guestAccess = "chat";
  } else {
    requireValue(member, 404, "MEMBER_NOT_FOUND");
    if (action === "role") {
      requireValue(member.state === "joined", 409, "NOT_MEMBER");
      requireValue(b.role === "member" || b.role === "admin");
      member.role = b.role;
    } else if (action === "unban") {
      requireValue(member.state === "banned", 409, "MEMBER_NOT_BANNED");
      member.state = "removed";
    } else if (action === "leave") member.state = "left";
    else if (action === "ban") member.state = "banned";
    else member.state = "removed";
  }
  member.accessRevision++;
  if (
    target.kind === "human" &&
    target.id === targetOwner.human.id &&
    member.state !== "joined"
  ) {
    for (const bot of targetOwner.actors) {
      const dependent = r.members.find(
        (value) => value.actorId === bot.id && value.state === "joined",
      );
      if (!dependent) continue;
      dependent.state = "left";
      dependent.accessRevision++;
      if (r.organizer_id === bot.id) r.organizer_id = null;
    }
  }
  if (member.state !== "joined" && r.organizer_id === id) r.organizer_id = null;
  r.revision++;
  return member;
}
