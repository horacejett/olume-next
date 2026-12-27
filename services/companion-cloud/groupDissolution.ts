import type { Actor, GroupRoom } from "./state.ts";
import { requireGroupManager, requireNotDissolved } from "./groups.ts";
import { requireValue } from "./store.ts";

export function dissolutionResult(room: GroupRoom) {
  requireValue(room.dissolved_at && room.dissolved_by, 500, "INVALID_STORE");
  return {
    revision: room.revision,
    dissolvedAt: room.dissolved_at,
    dissolvedBy: room.dissolved_by,
  };
}
export function validateDissolutionRequest(
  room: GroupRoom,
  actor: Actor,
  body: Record<string, unknown>,
) {
  requireGroupManager(room, actor, true);
  requireValue(
    Object.keys(body).every((key) =>
      ["operationId", "expectedRevision", "hideFromList"].includes(key),
    ) &&
      (body.hideFromList === undefined || typeof body.hideFromList === "boolean") &&
      Number.isSafeInteger(body.expectedRevision) &&
      Number(body.expectedRevision) > 0,
  );
}
export function dissolveGroup(
  room: GroupRoom,
  actor: Actor,
  body: Record<string, unknown>,
  date: string,
) {
  requireValue(
    body.expectedRevision === room.revision,
    409,
    "REVISION_CONFLICT",
    { revision: room.revision },
  );
  requireNotDissolved(room);
  room.dissolved_at = date;
  room.dissolved_by = actor.id;
  room.archived = true;
  room.updated_at = date;
  room.revision++;
  for (const invite of room.invitations ?? []) invite.revokedAt ??= date;
  return dissolutionResult(room);
}
