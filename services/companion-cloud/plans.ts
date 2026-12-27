/**
 * 来源：makecindy/cindy@727afb1ad6902176e2ec55254154b900c489a998（Apache-2.0）。
 * 按 chatServer.actPlan / botGroupChatService.planAction 与 botGroupsTx 适配；
 * SQLite 与本机 Session 边界改为当前 JSON 事务和执行租约，非私有后端移植。
 */
import { randomUUID } from "node:crypto";
import type {
  Actor,
  Block,
  Execution,
  GroupPlan,
  GroupRoom,
  GroupRound,
  Message,
  Owner,
  RequesterAuthorization,
  PlanStepAuthorization,
} from "./state.ts";
import { groupMember, requireGroupManager } from "./groups.ts";
import { requestExecutionStop } from "./executionState.ts";
import { activeTalkExecution, publicPosition, stepAuthorization } from "./planAuthorization.ts";
import { object, requireValue, text } from "./store.ts";
import { hasControlCard } from "./quotes.ts";

interface Dependencies {
  actor(o: Owner, r: GroupRoom, id: string): Actor;
  creator(o: Owner, r: GroupRoom, id: string): RequesterAuthorization;
  step(
    o: Owner,
    r: GroupRoom,
    creator: string,
    id: string,
  ): PlanStepAuthorization;
  creatorCurrent(o: Owner, r: GroupRoom, plan: GroupPlan): boolean;
  creatorRevoked(o: Owner, r: GroupRoom, plan: GroupPlan): boolean;
  executionRevoked(o: Owner, r: GroupRoom, e: Execution): boolean;
  now(): number;
  notice(
    o: Owner,
    r: GroupRoom,
    type: string,
    id: string,
    data: Record<string, unknown>,
  ): void;
  append(
    o: Owner,
    r: GroupRoom,
    author: Actor,
    blocks: Block[],
    date: string,
  ): Message;
}
export const planOpen = (plan: GroupPlan) =>
  ["proposed", "running", "waiting"].includes(plan.status);
export const planRows = (r: GroupRoom) => r.plans ?? [];
export function getPlan(r: GroupRoom, id: string) {
  const plan = planRows(r).find((p) => p.id === id);
  requireValue(plan, 404, "PLAN_NOT_FOUND");
  return plan;
}
export function authorizePlan(r: GroupRoom, a: Actor, plan: GroupPlan) {
  if (plan.creator_id !== a.id) requireGroupManager(r, a);
}
export function createPlans({
  now,
  notice,
  append,
  actor,
  creator,
  step: authorizeStep,
  creatorCurrent,
  creatorRevoked,
  executionRevoked,
}: Dependencies) {
  const date = () => new Date(now()).toISOString();
  const active = (e: Execution) =>
    e.status === "queued" || e.status === "running";
  function changed(o: Owner, r: GroupRoom, plan: GroupPlan) {
    plan.revision++;
    plan.updated_at = date();
    notice(o, r, "plan.updated", plan.id, { status: plan.status });
  }
  function executionChanged(o: Owner, r: GroupRoom, e: Execution) {
    e.updated_at = date();
    notice(o, r, "execution.changed", e.id, {
      status: e.status,
      botId: e.bot_id,
    });
  }
  function requireCreatorIntent(
    o: Owner,
    r: GroupRoom,
    a: Actor,
    plan: GroupPlan,
  ) {
    if (!plan.requesterAuthorization) {
      requireValue(
        a.id === plan.creator_id,
        409,
        "PLAN_AUTHORIZATION_REQUIRED",
      );
      plan.requesterAuthorization = creator(o, r, plan.creator_id);
    }
    requireValue(creatorCurrent(o, r, plan), 409, "PLAN_AUTHORIZATION_REVOKED");
  }
  function available(o: Owner, r: GroupRoom, botId: string) {
    if (groupMember(r, botId).state !== "joined") return false;
    const bot = actor(o, r, botId);
    return !bot.disabled && Boolean(bot.homeDeviceId);
  }
  function accessLost(o: Owner, r: GroupRoom, e: Execution) {
    return (
      !available(o, r, e.bot_id) ||
      groupMember(r, e.bot_id).accessRevision !== e.access_revision ||
      executionRevoked(o, r, e)
    );
  }
  function appendPlanCard(
    o: Owner,
    r: GroupRoom,
    author: Actor,
    plan: GroupPlan,
  ) {
    append(
      o,
      r,
      author,
      [
        {
          type: "card",
          namespace: "cindy.plan",
          schemaRevision: 1,
          fallback: plan.kind === "work" ? "分工安排" : "讨论队列",
          data: { planId: plan.id },
        },
      ],
      date(),
    );
  }
  function begin(
    o: Owner,
    r: GroupRoom,
    plan: GroupPlan,
    position: number,
    keepNotes = false,
  ) {
    const step = plan.steps[position]!;
    if (!keepNotes) plan.note_message_ids = [];
    plan.current_step = position;
    plan.status = "running";
    step.status = "running";
    const source = r.messages.find((m) => m.id === plan.source_message_id)!;
    const e: Execution = {
      id: randomUUID(),
      conversation_id: r.id,
      source_message_id: source.id,
      requester_id: plan.creator_id,
      bot_id: step.botId,
      context_seq: r.messages.at(-1)?.seq ?? source.seq,
      epoch: 0,
      status: "queued",
      ...stepAuthorization(o, r, plan, step),
      ...(plan.requesterAuthorization
        ? { requesterAuthorization: plan.requesterAuthorization }
        : {}),
      leaseUntil: 0,
      created_at: date(),
      updated_at: date(),
      plan_id: plan.id,
      plan_step: position,
    };
    if (
      !available(o, r, step.botId) ||
      executionRevoked(o, r, e) ||
      creatorRevoked(o, r, plan)
    ) {
      e.status = "failed";
      e.failure_code = "RUNTIME_ERROR";
      step.status = "failed";
      plan.status = "waiting";
    }
    r.executions.push(e);
    executionChanged(o, r, e);
  }
  function stop(
    o: Owner,
    r: GroupRoom,
    plan: GroupPlan,
    status: "stopped" | "dismissed" | "superseded" = "stopped",
  ) {
    if (!planOpen(plan)) return;
    for (const e of r.executions)
      if (e.plan_id === plan.id && active(e)) {
        e.status = "cancelled";
        delete e.stopRequested;
        e.epoch++;
        executionChanged(o, r, e);
      }
    const step =
      plan.current_step === null ? undefined : plan.steps[plan.current_step];
    if (step?.status === "running") step.status = "failed";
    plan.status = status;
    changed(o, r, plan);
  }
  function create(
    o: Owner,
    r: GroupRoom,
    a: Actor,
    b: Record<string, unknown>,
  ) {
    requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
    requireValue(
      Object.keys(b).every((key) =>
        [
          "operationId",
          "sourceMessageId",
          "organizerId",
          "request",
          "steps",
        ].includes(key),
      ),
      501,
      "UNSUPPORTED_CAPABILITY",
    );
    const source = r.messages.find((m) => m.id === b.sourceMessageId);
    requireValue(
      source &&
        source.authorId === a.id &&
        source.origin === "user" &&
        source.threadRootId === null &&
        !hasControlCard(source.content),
      400,
      "INVALID_PLAN_SOURCE",
    );
    requireValue(!source.locked, 409, "TOPIC_LOCKED");
    requireValue(source.entry_mode !== "topic", 400, "INVALID_PLAN_SOURCE");
    const round = r.rounds
      .filter((round) => round.sourceId === source.id)
      .at(-1);
    requireValue(round && !round.cancelled, 409, "PLAN_CLOSED");
    const open = planRows(r).find(planOpen);
    requireValue(
      !open || (open.status === "proposed" && open.creator_id === a.id),
      409,
      "PLAN_OPEN",
    );
    const organizer = actor(o, r, text(b.organizerId));
    requireValue(
      organizer.kind === "bot" &&
        !organizer.disabled &&
        groupMember(r, organizer.id).state === "joined",
      403,
      "MEMBER_UNAVAILABLE",
    );
    requireValue(
      Array.isArray(b.steps) && b.steps.length >= 1 && b.steps.length <= 6,
    );
    const steps = b.steps.map((value, position) => {
      const draft = object(value);
      requireValue(
        Object.keys(draft).every((key) => ["botId", "task"].includes(key)),
      );
      const bot = actor(o, r, text(draft.botId));
      requireValue(
        bot.kind === "bot" &&
          !bot.disabled &&
          groupMember(r, bot.id).state === "joined",
        403,
        "MEMBER_UNAVAILABLE",
      );
      const task = text(draft.task, 200).trim();
      requireValue(task);
      return {
        position,
        botId: bot.id,
        botName: bot.name,
        authorization: authorizeStep(o, r, a.id, bot.id),
        task,
        status: "pending" as const,
        resultMessageId: null,
      };
    });
    const plan: GroupPlan = {
      id: randomUUID(),
      revision: 1,
      source_message_id: source.id,
      request_text: text(b.request, 8000),
      organizer_id: organizer.id,
      creator_id: a.id,
      requesterAuthorization: creator(o, r, a.id),
      status: "proposed",
      current_step: null,
      steps,
      kind: "work",
      note_message_ids: [],
      created_at: date(),
      updated_at: date(),
    };
    if (open) stop(o, r, open, "superseded");
    (r.plans ??= []).push(plan);
    appendPlanCard(o, r, a, plan);
    notice(o, r, "plan.created", plan.id, { status: plan.status });
    return plan;
  }
  function discussion(
    o: Owner,
    r: GroupRoom,
    round: GroupRound,
    botIds: string[],
  ) {
    if (botIds.length < 2 || planRows(r).some(planOpen)) return false;
    const source = r.messages.find((m) => m.id === round.sourceId)!;
    const plan: GroupPlan = {
      id: randomUUID(),
      revision: 1,
      source_message_id: source.id,
      request_text: source.content
        .map((block) => block.text ?? "")
        .filter(Boolean)
        .join("\n"),
      organizer_id: botIds[0]!,
      creator_id: source.authorId,
      requesterAuthorization: creator(o, r, source.authorId),
      status: "proposed",
      current_step: null,
      steps: botIds.map((botId, position) => ({
        position,
        botId,
        botName: actor(o, r, botId).name,
        authorization: authorizeStep(o, r, source.authorId, botId),
        task: "",
        status: "pending",
        resultMessageId: null,
      })),
      kind: "talk",
      note_message_ids: [],
      created_at: date(),
      updated_at: date(),
    };
    (r.plans ??= []).push(plan);
    round.cancelled = true;
    appendPlanCard(o, r, actor(o, r, source.authorId), plan);
    begin(o, r, plan, 0);
    notice(o, r, "plan.created", plan.id, { status: plan.status });
    return true;
  }
  function advance(o: Owner, r: GroupRoom, plan: GroupPlan, position: number) {
    if (position === plan.steps.length - 1) plan.status = "done";
    else if (plan.kind === "talk" && publicPosition(plan, position + 1) < 5)
      begin(o, r, plan, position + 1);
    else plan.status = "waiting";
  }
  // v206 chatServerClient.actPlan、canSkipBotGroupPlanStep 和 isOwnBotGroupWork。
  // 跳过尚未开始的发言，不能借计划管理权限停止其他账户的 BOT。
  function skipTalkTurn(
    o: Owner, r: GroupRoom, caller: Owner, plan: GroupPlan, b: Record<string, unknown>,
  ) {
    const current = plan.current_step;
    requireValue(plan.kind === "talk" && current !== null &&
      (plan.status === "running" || plan.status === "waiting"), 409, "PLAN_CLOSED");
    requireValue(Number.isSafeInteger(b.position) && b.botId === undefined);
    const step = plan.steps.find((s) => publicPosition(plan, s.position) === b.position);
    requireValue(step && step.position >= current, 409, "PLAN_CLOSED");
    requireValue(caller.actors.some((bot) => bot.id === step.botId && !bot.disabled), 403, "ROLE_REQUIRED");
    if (step.position !== current) {
      requireValue(step.status === "pending" && b.executionId === undefined, 409, "PLAN_CLOSED");
      const position = publicPosition(plan, step.position);
      (plan.omittedTalkTurns ??= []).push({ position, botId: step.botId, botName: step.botName });
      plan.omittedTalkTurns.sort((a, b) => a.position - b.position);
      plan.steps.splice(step.position, 1);
      plan.steps.forEach((remaining, index) => { remaining.position = index; });
      if (plan.status === "waiting" && plan.steps[current]!.status === "done" &&
          current === plan.steps.length - 1) plan.status = "done";
      return;
    }
    const execution = activeTalkExecution(r, plan);
    requireValue(execution && execution.id === b.executionId, 409, "PLAN_CLOSED");
    requireValue(execution.status === "queued", 409, "TURN_ALREADY_STARTED");
    requestExecutionStop(execution);
    executionChanged(o, r, execution);
    step.status = "done";
    step.skipped = true;
    advance(o, r, plan, current);
  }
  function act(
    o: Owner,
    r: GroupRoom,
    a: Actor,
    plan: GroupPlan,
    b: Record<string, unknown>,
    caller: Owner,
  ) {
    authorizePlan(r, a, plan);
    requireValue(
      b.expectedRevision === plan.revision,
      409,
      "REVISION_CONFLICT",
      { revision: plan.revision },
    );
    requireValue(planOpen(plan), 409, "PLAN_CLOSED");
    requireValue(
      Object.keys(b).every((key) =>
        [
          "operationId",
          "expectedRevision",
          "action",
          "position",
          "botId",
          ...(b.action === "skip" ? ["executionId"] : []),
        ].includes(key),
      ),
    );
    const action = text(b.action);
    const current =
      plan.current_step === null ? undefined : plan.steps[plan.current_step];
    if (action === "stop") {
      stop(o, r, plan);
      return plan;
    }
    if (action === "dismiss") {
      requireValue(plan.status === "proposed", 409, "PLAN_CLOSED");
      stop(o, r, plan, "dismissed");
      return plan;
    }
    requireCreatorIntent(o, r, a, plan);
    if (action === "skip") {
      skipTalkTurn(o, r, caller, plan, b);
    } else if (action === "start") {
      requireValue(plan.status === "proposed", 409, "PLAN_CLOSED");
      begin(o, r, plan, 0);
    } else if (action === "continue") {
      requireValue(
        plan.status === "waiting" &&
          current?.status === "done" &&
          current.position + 1 < plan.steps.length,
        409,
        "PLAN_CLOSED",
      );
      begin(o, r, plan, current.position + 1);
    } else if (action === "retry") {
      requireValue(
        plan.status === "waiting" && current?.status === "failed",
        409,
        "PLAN_CLOSED",
      );
      begin(o, r, plan, current.position, true);
    } else if (action === "remove" || action === "reassign") {
      requireValue(
        plan.kind === "work" && (plan.status === "proposed" || plan.status === "waiting"),
        409,
        "PLAN_CLOSED",
      );
      requireValue(
        Number.isSafeInteger(b.position) &&
          Number(b.position) >= 0 &&
          Number(b.position) < plan.steps.length,
      );
      const position = Number(b.position),
        step = plan.steps[position]!;
      if (action === "remove") {
        requireValue(
          plan.status === "proposed" && plan.steps.length > 1,
          409,
          "PLAN_CLOSED",
        );
        plan.steps.splice(position, 1);
        plan.steps.forEach((step, index) => {
          step.position = index;
        });
      } else {
        requireValue(
          step.status === "pending" || step.status === "failed",
          409,
          "PLAN_CLOSED",
        );
        const bot = actor(o, r, text(b.botId));
        requireValue(
          bot.kind === "bot" &&
            !bot.disabled &&
            groupMember(r, bot.id).state === "joined",
          403,
          "MEMBER_UNAVAILABLE",
        );
        step.authorization = authorizeStep(o, r, plan.creator_id, bot.id);
        step.botId = bot.id;
        step.botName = bot.name;
      }
    } else requireValue(false, 400, "INVALID_INPUT");
    changed(o, r, plan);
    return plan;
  }
  function addNote(
    o: Owner,
    r: GroupRoom,
    a: Actor,
    plan: GroupPlan,
    blocks: Block[],
  ) {
    requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
    requireValue(!hasControlCard(blocks), 501, "UNSUPPORTED_CONTENT");
    authorizePlan(r, a, plan);
    requireValue(
      plan.status === "running" ||
        (plan.kind === "work" && plan.status === "waiting"),
      409,
      "PLAN_CLOSED",
    );
    requireCreatorIntent(o, r, a, plan);
    const message = append(o, r, a, blocks, date());
    plan.note_message_ids.push(message.id);
    if (plan.status === "waiting") begin(o, r, plan, plan.current_step!, true);
    changed(o, r, plan);
    return message;
  }
  function canClaim(r: GroupRoom, e: Execution) {
    const plan = planRows(r).find((p) => p.id === e.plan_id);
    return (
      plan?.status === "running" &&
      plan.current_step === e.plan_step &&
      plan.steps[e.plan_step!]?.botId === e.bot_id
    );
  }
  function finish(
    o: Owner,
    r: GroupRoom,
    e: Execution,
    resultMessageId?: string,
  ) {
    const plan = getPlan(r, e.plan_id!);
    requireValue(canClaim(r, e), 409, "STALE_EXECUTOR");
    const step = plan.steps[e.plan_step!]!;
    if (e.status === "completed") {
      if (resultMessageId) step.resultMessageId = resultMessageId;
      const more = plan.note_message_ids.some(
        (id) =>
          BigInt(r.messages.find((m) => m.id === id)!.seq) >
          BigInt(e.context_seq),
      );
      if (more) begin(o, r, plan, step.position, true);
      else {
        step.status = "done";
        advance(o, r, plan, step.position);
      }
    } else {
      step.status = "failed";
      plan.status = "waiting";
    }
    changed(o, r, plan);
  }
  function stopStep(o: Owner, r: GroupRoom, e: Execution) {
    requestExecutionStop(e);
    executionChanged(o, r, e);
    if (e.status === "cancelled") finish(o, r, e);
  }
  function needsMaintenance(o: Owner, r: GroupRoom) {
    return (
      planRows(r).some(
        (plan) => planOpen(plan) && creatorRevoked(o, r, plan),
      ) ||
      r.executions.some(
        (e) =>
          e.plan_id &&
          active(e) &&
          (accessLost(o, r, e) ||
            (e.status === "running" && e.leaseUntil <= now())),
      )
    );
  }
  function maintain(o: Owner, r: GroupRoom) {
    if (r.archived || r.dissolved_at) {
      for (const plan of planRows(r)) stop(o, r, plan);
      return;
    }
    for (const plan of planRows(r))
      if (planOpen(plan) && creatorRevoked(o, r, plan)) stop(o, r, plan);
    for (const e of r.executions)
      if (e.plan_id && active(e)) {
        const lost = accessLost(o, r, e);
        if (!lost && !(e.status === "running" && e.leaseUntil <= now()))
          continue;
        e.status = lost ? "cancelled" : "failed";
        e.epoch++;
        e.failure_code = lost ? "RUNTIME_ERROR" : "RUNTIME_TIMEOUT";
        executionChanged(o, r, e);
        finish(o, r, e);
      }
  }
  return {
    create,
    discussion,
    stopStep,
    act,
    addNote,
    stop,
    finish,
    canClaim,
    needsMaintenance,
    maintain,
  };
}
