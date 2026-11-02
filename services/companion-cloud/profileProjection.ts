/** 资料归属不变；默认名/头像变化只使已存在房间的派生展示失效。 */
import type { Owner, Room, State } from "./state.ts";
export interface ProfileProjectionRoom {
  owner: Owner;
  room: Room;
}
export function changedProfileRooms(
  state: State,
  previous: State,
): ProfileProjectionRoom[] {
  const changed = new Set<string>();
  for (const [key, owner] of Object.entries(state.owners)) {
    const before = previous.owners[key];
    if (!before) continue;
    const oldActors = new Map(
      [before.human, ...before.actors].map((actor) => [actor.id, actor]),
    );
    for (const actor of [owner.human, ...owner.actors]) {
      const old = oldActors.get(actor.id);
      if (old && (old.name !== actor.name || old.avatar !== actor.avatar))
        changed.add(actor.id);
    }
  }
  if (!changed.size) return [];
  const affected: ProfileProjectionRoom[] = [];
  for (const owner of Object.values(state.owners)) {
    for (const room of owner.rooms) {
      // 历史成员资料仍在快照中；读权限和通知接收者由既有房间边界控制。
      const ids =
        room.kind === "group"
          ? room.members.map((member) => member.actorId)
          : [owner.human.id, room.botId];
      if (ids.some((id) => changed.has(id))) affected.push({ owner, room });
    }
  }
  return affected;
}
