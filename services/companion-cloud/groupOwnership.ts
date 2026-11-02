/** v121公开转让合同；群角色与房间存储宿主、伙伴归属分别处理。 */
import type { Actor, GroupMember, GroupRoom, Owner, State } from "./state.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { ReadAccountAuthorization } from "./invitationAccount.ts";
import { groupMember, requireGroupManager } from "./groups.ts";
import { memberIdentity } from "./sharedGroups.ts";
import { requireValue, text } from "./store.ts";
interface TransferTarget {
  actor: Actor;
  owner: Owner;
  member: GroupMember;
}
export function ownershipTarget(
  state: State,
  host: Owner,
  room: GroupRoom,
  actor: Actor,
  body: Record<string, unknown>,
): TransferTarget {
  requireValue(
    Object.keys(body).every((key) => ["operationId", "actorId"].includes(key)),
  );
  const id = text(body.actorId);
  const member = room.members.find((value) => value.actorId === id);
  requireValue(member?.state === "joined", 404, "MEMBER_NOT_FOUND");
  const identity = memberIdentity(state, host, room, id);
  requireValue(identity.actor.kind === "human", 400, "HUMAN_OWNER_REQUIRED");
  requireValue(!identity.actor.disabled, 403, "MEMBER_UNAVAILABLE");
  requireValue(id !== actor.id, 400, "INVALID_TRANSFER_TARGET");
  return { ...identity, member };
}
export function transferOwnership(
  room: GroupRoom,
  actor: Actor,
  target: TransferTarget,
  region: CloudPrincipal["region"],
  read: ReadAccountAuthorization | undefined,
  date: string,
) {
  requireGroupManager(room, actor, true);
  requireValue(actor.kind === "human", 400, "HUMAN_OWNER_REQUIRED");
  requireValue(read, 503, "GROUP_AUTHORIZATION_UNAVAILABLE");
  let access: ReturnType<ReadAccountAuthorization>;
  try {
    access = read({ ownerId: target.owner.human.externalId, region });
  } catch {
    requireValue(false, 503, "GROUP_AUTHORIZATION_UNAVAILABLE");
  }
  requireValue(access !== null, 403, "MEMBER_UNAVAILABLE");
  requireValue(
    typeof access.active === "boolean" &&
      Number.isSafeInteger(access.generation) &&
      access.generation >= 0,
    503,
    "GROUP_AUTHORIZATION_UNAVAILABLE",
  );
  requireValue(access.active, 403, "MEMBER_UNAVAILABLE");
  const former = groupMember(room, actor.id);
  former.role = "member";
  former.accessRevision++;
  target.member.role = "owner";
  target.member.accessRevision++;
  room.revision++;
  for (const invitation of room.invitations ?? [])
    if (
      invitation.inviterId === former.actorId ||
      invitation.inviterId === target.actor.id
    )
      invitation.revokedAt ??= date;
  return { revision: room.revision };
}
