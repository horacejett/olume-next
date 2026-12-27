import type {
  Execution,
  GroupPlan,
  GroupPlanStep,
  GroupRoom,
  Owner,
  PlanStepAuthorization,
  State,
} from "./state.ts";
import { executionStatus } from "./executionState.ts";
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
/** 执行队列只有可调度的步骤。群卡片与领取回执都按原始发言顺序编号。 */
export function publicPosition(plan: GroupPlan, position: number) {
  for (const turn of plan.omittedTalkTurns ?? [])
    if (turn.position <= position) position++;
  return position;
}
export function activeTalkExecution(room: GroupRoom, plan: GroupPlan) {
  if (plan.kind !== "talk" || plan.status !== "running") return;
  return room.executions.find((e) =>
    e.plan_id === plan.id && e.plan_step === plan.current_step &&
    (e.status === "queued" || e.status === "running"),
  );
}
export function publicPlan(plan: GroupPlan, room: GroupRoom) {
  const { requesterAuthorization: _creator, omittedTalkTurns, ...visible } = plan;
  const execution = activeTalkExecution(room, plan);
  const steps = plan.steps.map(({ authorization: _authorization, skipped, ...step }) => ({
    ...step,
    position: publicPosition(plan, step.position),
    status: skipped ? "skipped" as const : step.status,
  }));
  for (const { position, botId, botName } of omittedTalkTurns ?? [])
    steps.splice(position, 0, { position, botId, botName, task: "", status: "skipped", resultMessageId: null });
  return {
    ...visible,
    current_step: plan.current_step === null ? null : publicPosition(plan, plan.current_step),
    steps,
    ...(plan.kind === "talk" && (plan.status === "running" || plan.status === "waiting")
      ? { supportsPendingSkip: true } : {}),
    ...(execution ? { activeExecution: { id: execution.id, status: executionStatus(execution) } } : {}),
  };
}
export function stepAuthorization(
  o: Owner,
  r: GroupRoom,
  plan: GroupPlan,
  step: GroupPlanStep,
): PlanStepAuthorization {
  if (step.authorization) return step.authorization;
  const member = groupMember(r, step.botId);
  requireValue(
    plan.creator_id === o.human.id && !member.foreignOwner,
    409,
    "PLAN_AUTHORIZATION_REQUIRED",
  );
  return { access_mode: "owner", access_revision: member.accessRevision };
}
