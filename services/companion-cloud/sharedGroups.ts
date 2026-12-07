import type { CloudPrincipal } from "../cloud-contract.ts";
import type { Actor, GroupRoom, Owner, State } from "./state.ts";
import { ownedActor, requireRoomAccess } from "./groups.ts";
import { hash, requireValue } from "./store.ts";

export const ownerKey = (p: CloudPrincipal) =>
  hash(`${p.region}\0${p.ownerId}`);

/** 共享只授予一个房间的成员权；请求中的 Actor 始终先由调用账户解析。 */
export function roomOwner(
  s: State,
  p: CloudPrincipal,
  a: Actor,
  id: string,
  missing = "CONVERSATION_NOT_FOUND",
  ownerKeys?: readonly string[],
): Owner {
  const callerKey = ownerKey(p);
  const caller = s.owners[callerKey];
  const local = caller?.rooms.find((r) => r.id === id);
  if (local) return caller!;
  const candidates = ownerKeys ? ownerKeys.map(key => s.owners[key]!) : Object.values(s.owners);
  const host = candidates.find((o) =>
    o.rooms.some(
      (r) =>
        r.id === id &&
        r.kind === "group" &&
        r.region === p.region &&
        r.members.some(
          (m) => m.actorId === a.id && m.foreignOwner === callerKey,
        ),
    ),
  );
  requireValue(host, missing === "PERMISSION_DENIED" ? 403 : 404, missing);
  requireRoomAccess(
    host,
    host.rooms.find((r) => r.id === id)!,
    a,
  );
  return host;
}

export function memberIdentity(s: State, o: Owner, r: GroupRoom, id: string) {
  const member = r.members.find((m) => m.actorId === id);
  if (!member?.foreignOwner) return { actor: ownedActor(o, id), owner: o };
  const foreign = s.owners[member.foreignOwner];
  requireValue(foreign, 500, "INVALID_STORE");
  return { actor: ownedActor(foreign, id), owner: foreign };
}
