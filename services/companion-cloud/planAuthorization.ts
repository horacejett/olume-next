import type {
  Execution,
  GroupPlan,
  GroupPlanStep,
  GroupRoom,
  Owner,
  PlanStepAuthorization,
  State,
} from "./state.ts";
import { groupMember } from "./groups.ts";
import { memberIdentity } from "./sharedGroups.ts";
import { createGuestAuthorization, guestMode } from "./guestAccess.ts";
import { requireValue, CloudError } from "./store.ts";
import type { ReadAccountAuthorization } from "./invitationAccount.ts";

/** 计划的原始意图和各步骤授权独立保存；自动交接不能续签旧授权。 */
export function createPlanAuthorization(
  state: State,
  read: ReadAccountAuthorization | undefined,
) {
  const guest = createGuestAuthorization(read);
  function creator(o: Owner, r: GroupRoom, id: string) {
    return guest.capture(state, o, r, id);
  }
  function step(
    o: Owner,
    r: GroupRoom,
    requester: string,
    id: string,
  ): PlanStepAuthorization {
    const identity = memberIdentity(state, o, r, id),
      member = groupMember(r, id),
      mode = guestMode(state, o, r, requester, id);
    requireValue(
      identity.actor.kind === "bot" &&
        !identity.actor.disabled &&
        member.state === "joined",
      403,
      "MEMBER_UNAVAILABLE",
    );
    requireValue(mode, 403, "GUEST_ACCESS_DENIED");
    return {
      access_mode: mode,
      access_revision: member.accessRevision,
      ...(requester === o.human.id && identity.owner === o
        ? {}
        : { botOwnerAuthorization: creator(o, r, identity.owner.human.id) }),
    };
  }
  function creatorCurrent(o: Owner, r: GroupRoom, plan: GroupPlan) {
    if (plan.requesterAuthorization)
      return guest.current(
        r,
        plan.creator_id,
        plan.requesterAuthorization,
        plan.creator_id === o.human.id,
      );
    // 旧计划没有证明，只有既有同宿主范围可以恢复。
    return (
      plan.creator_id === o.human.id &&
      groupMember(r, plan.creator_id).state === "joined"
    );
  }
  function creatorRevoked(o: Owner, r: GroupRoom, plan: GroupPlan) {
    try {
      return !creatorCurrent(o, r, plan);
    } catch (error) {
      if (
        error instanceof CloudError &&
        error.code === "GROUP_AUTHORIZATION_UNAVAILABLE"
      )
        return false;
      throw error;
    }
  }
  return {
    creator,
    step,
    creatorCurrent,
    creatorRevoked,
    executionRevoked: (o: Owner, r: GroupRoom, e: Execution) =>
      guest.executionRevoked(state, o, r, e),
  };
}
export function publicPlan(plan: GroupPlan) {
  const { requesterAuthorization: _creator, ...visible } = plan;
  return {
    ...visible,
    steps: plan.steps.map(({ authorization: _authorization, ...step }) => step),
  };
}
export function stepAuthorization(
  o: Owner,
  r: GroupRoom,
  plan: GroupPlan,
  step: GroupPlanStep,
): PlanStepAuthorization {
  if (step.authorization) return step.authorization;
  requireValue(
    plan.creator_id === o.human.id && !groupMember(r, step.botId).foreignOwner,
    409,
    "PLAN_AUTHORIZATION_REQUIRED",
  );
  return {
    access_mode: "owner",
    access_revision: groupMember(r, step.botId).accessRevision,
  };
}
