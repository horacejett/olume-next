import type { Owner, Room } from "./state.ts";

/** 历史群成员仍可出现在经授权的房间投影中。 */
export function historicalRoomActorIds(owner: Owner, room: Room): string[] {
  return room.kind === "group"
    ? room.members.map(({ actorId }) => actorId)
    : [owner.human.id, room.botId];
}
