/** 按 Cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998 的公开授权合同适配。 */
import type {
  Actor,
  Execution,
  GroupRoom,
  Owner,
  RequesterAuthorization,
  State,
} from "./state.ts";
import type {
  ReadAccountAuthorization,
  InvitationAccountRef,
} from "./invitationAccount.ts";
import { groupMember, ownedActor } from "./groups.ts";
import { memberIdentity } from "./sharedGroups.ts";
import { CloudError, requireValue, text } from "./store.ts";

/** 历史数据未保存授权时保持原来的拒绝行为，不静默扩大访问范围。 */
export function guestMode(
  state: State,
  o: Owner,
  r: GroupRoom,
  requesterId: string,
  botId: string,
) {
  if (requesterId === memberIdentity(state, o, r, botId).owner.human.id)
    return "owner" as const;
  const access = groupMember(r, botId).guestAccess ?? "none";
  return access === "none" ? null : access;
}
export function changeGuestAccess(
  o: Owner,
  r: GroupRoom,
  a: Actor,
  body: Record<string, unknown>,
) {
  const target = ownedActor(o, text(body.actorId));
  requireValue(
    a.id === o.human.id && a.kind === "human" && target.kind === "bot",
    403,
    "OWNER_REQUIRED",
  );
  const member = groupMember(r, target.id);
  requireValue(
    member.state === "joined" && !target.disabled,
    403,
    "MEMBER_UNAVAILABLE",
  );
  requireValue(
    Object.keys(body).every((key) =>
      ["operationId", "actorId", "access", "expectedRevision"].includes(key),
    ),
  );
  requireValue(
    body.access === "none" || body.access === "chat" || body.access === "tools",
  );
  requireValue(
    body.expectedRevision === member.accessRevision,
    409,
    "REVISION_CONFLICT",
    { revision: member.accessRevision },
  );
  if ((member.guestAccess ?? "none") !== body.access) {
    member.guestAccess = body.access;
    member.accessRevision++;
    r.revision++;
  }
  return member;
}
export function createGuestAuthorization(
  read: ReadAccountAuthorization | undefined,
) {
  function account(ref: InvitationAccountRef) {
    requireValue(read, 503, "GROUP_AUTHORIZATION_UNAVAILABLE");
    let value: ReturnType<ReadAccountAuthorization>;
    try {
      value = read({ ownerId: ref.ownerId, region: ref.region });
    } catch {
      requireValue(false, 503, "GROUP_AUTHORIZATION_UNAVAILABLE");
    }
    if (value === null) return null;
    requireValue(
      value &&
        typeof value.active === "boolean" &&
        Number.isSafeInteger(value.generation) &&
        value.generation >= 0,
      503,
      "GROUP_AUTHORIZATION_UNAVAILABLE",
    );
    return value;
  }
  function capture(
    state: State,
    o: Owner,
    r: GroupRoom,
    requesterId: string,
  ): RequesterAuthorization {
    const member = groupMember(r, requesterId),
      identity = memberIdentity(state, o, r, requesterId);
    requireValue(
      member.state === "joined" && identity.actor.kind === "human" && r.region,
      403,
      "GUEST_ACCESS_DENIED",
    );
    const ref = { ownerId: identity.owner.human.externalId, region: r.region };
    const access = account(ref);
    requireValue(access?.active, 403, "GUEST_ACCESS_DENIED");
    return {
      ...ref,
      generation: access.generation,
      memberRevision: member.accessRevision,
    };
  }
  function current(
    r: GroupRoom,
    requesterId: string,
    proof?: RequesterAuthorization,
    ignoreMemberRevision = false,
  ): boolean {
    if (!proof) return false;
    const member = groupMember(r, requesterId);
    if (
      member.state !== "joined" ||
      (!ignoreMemberRevision && member.accessRevision !== proof.memberRevision)
    )
      return false;
    const access = account(proof);
    return access?.active === true && access.generation === proof.generation;
  }
  function executionCurrent(
    state: State,
    o: Owner,
    r: GroupRoom,
    e: Execution,
  ) {
    const member = groupMember(r, e.bot_id);
    const identity = memberIdentity(state, o, r, e.bot_id);
    const botOwner = groupMember(r, identity.owner.human.id);
    const localRequest = !member.foreignOwner && e.requester_id === o.human.id;
    return (
      member.state === "joined" &&
      member.accessRevision === e.access_revision &&
      !identity.actor.disabled &&
      !identity.owner.human.disabled &&
      botOwner.state === "joined" &&
      ((localRequest && !e.botOwnerAuthorization) ||
        current(r, botOwner.actorId, e.botOwnerAuthorization)) &&
      guestMode(state, o, r, e.requester_id, e.bot_id) === e.access_mode &&
      ((localRequest && !e.requesterAuthorization) ||
        current(
          r,
          e.requester_id,
          e.requesterAuthorization,
          Boolean(
            e.plan_id &&
            e.requester_id === o.human.id &&
            e.access_mode === "owner",
          ),
        ))
    );
  }
  function executionRevoked(
    state: State,
    o: Owner,
    r: GroupRoom,
    e: Execution,
  ) {
    try {
      return !executionCurrent(state, o, r, e);
    } catch (error) {
      // 账户查询故障不是撤权；保留租约供重试，实际领取/交付仍必须严格复核。
      if (
        error instanceof CloudError &&
        error.code === "GROUP_AUTHORIZATION_UNAVAILABLE"
      )
        return false;
      throw error;
    }
  }
  return { account, capture, current, executionCurrent, executionRevoked };
}
