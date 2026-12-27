import { randomUUID } from "node:crypto";
import type {
  Actor,
  Execution,
  GroupRoom,
  GroupRound,
  Message,
  Owner,
  RequesterAuthorization,
} from "./state.ts";
import { resolveBotGroupEffectiveThreadRootId } from "./upstream/topicMode.ts";
import { executionTarget, isThreadRoot } from "./threads.ts";
import { joinedTrigger } from "./memberJoined.ts";
import { planOpen, planRows } from "./plans.ts";
import { groupMember } from "./groups.ts";
import { requireValue } from "./store.ts";
import { executionStatus, requestExecutionStop } from "./executionState.ts";

export function deferredWorkId(round: GroupRound, botId: string) {
  return `deferred:${round.id}:${botId}`;
}

interface RoundDependencies {
  bot(o: Owner, r: GroupRoom, id: string): Actor;
  mode(
    o: Owner,
    r: GroupRoom,
    requester: string,
    bot: string,
  ): Execution["access_mode"] | null;
  botAuthorizationCurrent(
    o: Owner,
    r: GroupRoom,
    id: string,
    proof: RequesterAuthorization,
  ): boolean;
  ownerAuthorization(
    o: Owner,
    r: GroupRoom,
    id: string,
  ): RequesterAuthorization;
  executionRevoked(o: Owner, r: GroupRoom, e: Execution): boolean;
  requesterCurrent(
    r: GroupRoom,
    requesterId: string,
    proof?: RequesterAuthorization,
  ): boolean;
  now(): number;
  singleSpeaker?: boolean;
  topicMode?: boolean;
  releaseDiscussion?(
    o: Owner,
    r: GroupRoom,
    round: GroupRound,
    bots: string[],
  ): boolean;
  notice(
    o: Owner,
    r: GroupRoom,
    type: string,
    id: string,
    data: Record<string, unknown>,
  ): void;
}
interface StartOptions {
  independent?: boolean;
  sequential?: boolean;
  requesterAuthorization?: RequesterAuthorization;
}
function repliesUnderSource(room: GroupRoom, source: Message) {
  return room.bot_reply_in_thread && source.origin === "user" && source.entry_mode !== "topic" &&
    isThreadRoot(source);
}

export function createGroupRounds({
  now,
  bot,
  mode,
  ownerAuthorization,
  botAuthorizationCurrent,
  notice,
  singleSpeaker = false,
  topicMode = false,
  releaseDiscussion,
  executionRevoked,
  requesterCurrent,
}: RoundDependencies) {
  const active = (e: Execution) =>
    !e.plan_id && (e.status === "queued" || e.status === "running");
  function availableBot(o: Owner, r: GroupRoom, id: string) {
    const actor = bot(o, r, id);
    return (
      actor.kind === "bot" && !actor.disabled && Boolean(actor.homeDeviceId)
    );
  }
  function changed(o: Owner, r: GroupRoom, e: Execution) {
    e.updated_at = new Date(now()).toISOString();
    notice(o, r, "execution.changed", e.id, {
      status: executionStatus(e),
      botId: e.bot_id,
    });
  }
  function cancel(
    o: Owner,
    r: GroupRoom,
    round?: GroupRound,
    options: { waitForExecutor?: boolean } = {},
  ) {
    for (const item of r.rounds)
      if (!round || item.id === round.id) {
        item.cancelled = true;
        delete item.deferredUntil;
      }
    for (const e of r.executions)
      if (active(e) && (!round || e.roundId === round.id)) {
        if (options.waitForExecutor) requestExecutionStop(e);
        else {
          e.status = "cancelled";
          e.epoch++;
          delete e.stopRequested;
        }
        changed(o, r, e);
      }
  }
  function stopBot(o: Owner, r: GroupRoom, e: Execution) {
    const round = r.rounds.find((item) => item.id === e.roundId)!;
    round.stoppedBotIds = [
      ...new Set([...(round.stoppedBotIds ?? []), e.bot_id]),
    ];
    for (const item of r.executions)
      if (
        item.roundId === round.id &&
        item.bot_id === e.bot_id &&
        active(item)
      ) {
        requestExecutionStop(item);
        changed(o, r, item);
      }
  }
  // 旧版即时轮次只在执行上保存主人证明。没有原证明时不能用当前权限补签。
  function ownerProof(r: GroupRoom, round: GroupRound, botId: string) {
    const proof = groupMember(r, botId).foreignOwner
      ? round.botOwnerAuthorizations?.[botId]
      : round.hostBotOwnerAuthorization;
    return proof ??
      r.executions.find(e => e.roundId === round.id && e.bot_id === botId)?.botOwnerAuthorization;
  }
  function eligibleBots(o: Owner, r: GroupRoom, round: GroupRound) {
    const source = r.messages.find((m) => m.id === round.sourceId)!;
    if (
      (source.authorId !== o.human.id || round.requesterAuthorization) &&
      !requesterCurrent(r, source.authorId, round.requesterAuthorization)
    )
      return null;
    return round.botIds.filter((id) => {
      const member = groupMember(r, id);
      if (round.stoppedBotIds?.includes(id) || member.state !== "joined") return false;
      // 延期结束时未获准进入首轮的伙伴，后续自动续轮也不能重新加入。
      if (round.cycle > 1 && !r.executions.some(e => e.roundId === round.id && e.bot_id === id))
        return false;
      if (member.foreignOwner || source.authorId !== o.human.id) {
        const proof = ownerProof(r, round, id);
        if (!round.requesterAuthorization || !proof || !botAuthorizationCurrent(o, r, id, proof))
          return false;
      }
      const access = mode(o, r, source.authorId, id);
      if (access === null) return false;
      if (access !== "owner" && (round.deferredUntil !== undefined || round.deferredAccessRevisions)) {
        // 旧轮次未记版本时，只接受从未变更过的初始聊天权限。
        const revision = round.deferredAccessRevisions?.[id] ?? (access === "chat" ? 1 : undefined);
        if (revision !== member.accessRevision) return false;
      }
      return (
        availableBot(o, r, id) &&
        !r.executions.some(
          (e) =>
            e.roundId === round.id &&
            e.bot_id === id &&
            (e.access_revision !== member.accessRevision ||
              (member.foreignOwner && executionRevoked(o, r, e))),
        )
      );
    });
  }
  function deferredWork(o: Owner, r: GroupRoom, botId: string, pendingIds?: ReadonlySet<string>) {
    return r.rounds.find(
      (round) =>
        !round.cancelled &&
        round.deferredUntil !== undefined &&
        round.deferredUntil <= now() &&
        round.botIds.includes(botId) &&
        (!pendingIds || pendingIds.has(deferredWorkId(round, botId))) &&
        eligibleBots(o, r, round)?.includes(botId),
    );
  }
  function schedule(o: Owner, r: GroupRoom, round: GroupRound, independent = false) {
    const eligible = eligibleBots(o, r, round);
    delete round.deferredUntil;
    if (!eligible) {
      cancel(o, r, round);
      return;
    }
    const source = r.messages.find((m) => m.id === round.sourceId)!;
    if (
      !source.threadRootId &&
      source.origin === "user" && source.entry_mode !== "topic" &&
      round.singleSpeaker && !independent && !round.replyInThread &&
      releaseDiscussion?.(o, r, round, eligible)
    )
      return;
    const shift = (round.cycle - 1) % (eligible.length || 1);
    const ordered = [...eligible.slice(shift), ...eligible.slice(0, shift)];
    for (const [position, botId] of ordered.entries()) {
      const date = new Date(now()).toISOString();
      const e: Execution = {
        id: randomUUID(),
        conversation_id: r.id,
        source_message_id: source.id,
        // 目标随源消息固定，切换群模式或锁定均不改变已接单的交付位置。
        ...(topicMode || r.chat_mode || round.replyInThread ? {
          target_thread_root_id: resolveBotGroupEffectiveThreadRootId({
            targetThreadRootId: round.replyInThread ? source.id : undefined,
            chatMode: source.entry_mode, sourceMessageId: source.id, sourceThreadRootId: source.threadRootId,
          }),
        } : {}),
        bot_id: botId,
        requester_id: source.authorId,
        context_seq: source.seq,
        epoch: 0,
        status: "queued",
        access_mode: mode(o, r, source.authorId, botId)!,
        access_revision: groupMember(r, botId).accessRevision,
        ...(groupMember(r, botId).foreignOwner || source.authorId !== o.human.id
          ? { botOwnerAuthorization: ownerProof(r, round, botId) }
          : {}),
        ...(source.origin === "system"
          ? {
              trigger_type: "member.joined" as const,
              trigger: joinedTrigger(source),
            }
          : {}),
        ...(round.requesterAuthorization
          ? { requesterAuthorization: round.requesterAuthorization }
          : {}),
        leaseUntil: 0,
        created_at: date,
        updated_at: date,
        roundId: round.id,
        cycle: round.cycle,
        position,
      };
      r.executions.push(e);
      changed(o, r, e);
    }
  }
  function start(
    o: Owner,
    r: GroupRoom,
    source: Message,
    mentions: string[],
    defer: boolean,
    { sequential = false, independent = false, requesterAuthorization }: StartOptions = {},
  ) {
    const joined = r.members
      .filter((m) => m.state === "joined")
      .map((m) => m.actorId);
    requireValue(
      mentions.every((id) => joined.includes(id)),
      400,
      "INVALID_MENTION",
    );
    const bots = joined.filter(
      (id) =>
        availableBot(o, r, id) && mode(o, r, source.authorId, id) !== null,
    );
    requireValue(
      !mentions.some(
        (id) =>
          bot(o, r, id).kind === "bot" &&
          mode(o, r, source.authorId, id) === null,
      ),
      403,
      "GUEST_ACCESS_DENIED",
    );
    const recipients = mentions.filter((id) => bots.includes(id));
    let botIds =
      source.origin === "system" || r.response_mode === "all" ? bots : [];
    // 群内只有发送者一名真人时，@所有人没有收件者，也不能落入自动唤醒 BOT 的分支。
    if (mentions.length || source.mentionAudience) botIds = [...new Set(recipients)];
    else if (source.origin === "user" && (r.chat_mode === "topic" || source.entry_mode === "topic"))
      botIds = source.threadRootId ? [] : botIds.slice(0, 1);
    else if (
      source.origin !== "system" &&
      singleSpeaker && !independent &&
      planRows(r).some(planOpen)
    )
      botIds = botIds.slice(0, 1);
    // 宿主也会请求其他账户的伙伴。冻结请求者和伙伴主人的授权，覆盖延期和后续轮次。
    const external = botIds.filter(id => groupMember(r, id).foreignOwner);
    if (external.length)
      requesterAuthorization ??= ownerAuthorization(o, r, source.authorId);
    const round: GroupRound = {
      id: randomUUID(),
      sourceId: source.id,
      ...(repliesUnderSource(r, source) ? { replyInThread: true } : {}),
      botIds,
      ...(source.authorId !== o.human.id && botIds.length > external.length
        ? { hostBotOwnerAuthorization: ownerAuthorization(o, r, o.human.id) }
        : {}),
      ...(external.length
        ? {
            botOwnerAuthorizations: Object.fromEntries(
              external.map(id => [id, ownerAuthorization(o, r, id)]),
            ),
          }
        : {}),
      // 独立回复仍遵守群的顺序发言设置。复用单轮标记，旧服务接管也不会自动续圈。
      sequential: sequential || r.speaking_mode === "sequential" ||
        (!independent && (singleSpeaker || recipients.length > 0)),
      cycle: 1,
      replies: 0,
      cancelled: false,
      ...(requesterAuthorization ? { requesterAuthorization } : {}),
      ...(defer ? {
        deferredUntil: now() + 120000,
        deferredAccessRevisions: Object.fromEntries(
          botIds.map(id => [id, groupMember(r, id).accessRevision]),
        ),
      } : {}),
      ...(singleSpeaker ? { singleSpeaker: true as const } : {}),
    };
    r.rounds.push(round);
    if (!defer) schedule(o, r, round, independent);
    return round;
  }
  function needsMaintenance(o: Owner, r: GroupRoom) {
    return (
      r.rounds.some(
        (round) =>
          !round.cancelled &&
          round.deferredUntil !== undefined &&
          round.deferredUntil <= now(),
      ) ||
      r.executions.some(
        (e) =>
          active(e) &&
          (r.archived ||
            r.dissolved_at ||
            executionRevoked(o, r, e) ||
            (e.status === "running" && e.leaseUntil <= now())),
      )
    );
  }
  function maintain(o: Owner, r: GroupRoom) {
    if (r.archived || r.dissolved_at) {
      cancel(o, r);
      return;
    }
    for (const e of r.executions)
      if (active(e)) {
        if (executionRevoked(o, r, e)) {
          e.status = "cancelled";
          e.epoch++;
          delete e.stopRequested;
          changed(o, r, e);
        } else if (e.status === "running" && e.leaseUntil <= now()) {
          e.status = e.stopRequested ? "cancelled" : "failed";
          if (!e.stopRequested) e.failure_code = "RUNTIME_TIMEOUT";
          delete e.stopRequested;
          changed(o, r, e);
        }
      }
    for (const round of r.rounds) {
      if (round.cancelled) continue;
      if (round.deferredUntil !== undefined) {
        if (round.deferredUntil > now()) continue;
        schedule(o, r, round);
      }
      const executions = r.executions.filter(
        (e) => e.roundId === round.id && e.cycle === round.cycle,
      );
      if (round.replies >= 10) {
        for (const e of executions)
          if (e.status === "queued") {
            e.status = "cancelled";
            changed(o, r, e);
          }
        continue;
      }
      if (
        !executions.length ||
        executions.some(active) ||
        round.singleSpeaker ||
        round.cycle >= 3 ||
        round.botIds.length < 2
      )
        continue;
      if (executions.some((e) => e.continueDiscussion && e.delivered)) {
        round.cycle++;
        round.sequential = true;
        schedule(o, r, round);
      }
    }
  }
  function canClaim(o: Owner, r: GroupRoom, e: Execution) {
    const round = r.rounds.find((item) => item.id === e.roundId);
    if (!round || round.cancelled || round.deferredUntil !== undefined)
      return false;
    // 补扫不会执行 maintain。已超时或已撤权的前序执行不能阻塞下一台设备。
    const peers = r.executions.filter(
      (item) =>
        item.roundId === round.id &&
        active(item) &&
        !(item.status === "running" && item.leaseUntil <= now()) &&
        !executionRevoked(o, r, item),
    );
    if (
      round.replies +
        peers.filter((item) => item.status === "running").length >=
      10
    )
      return false;
    if (
      round.sequential &&
      peers.some(
        (item) =>
          item.cycle === e.cycle && (item.position ?? 0) < (e.position ?? 0),
      )
    )
      return false;
    return true;
  }
  function finish(
    o: Owner,
    r: GroupRoom,
    e: Execution,
    delivered: boolean,
    continueDiscussion: boolean,
  ) {
    const round = r.rounds.find((item) => item.id === e.roundId)!;
    e.delivered = delivered;
    e.continueDiscussion = !e.trigger && continueDiscussion;
    if (delivered) round.replies++;
    maintain(o, r);
  }
  function resume(
    o: Owner,
    r: GroupRoom,
    source: Message,
    requesterAuthorization?: RequesterAuthorization,
  ) {
    const round = r.rounds.filter((item) => item.sourceId === source.id).at(-1);
    if (round?.deferredUntil !== undefined && !round.cancelled) {
      schedule(o, r, round);
      return round;
    }
    const target = source.entry_mode === "topic" || repliesUnderSource(r, source) ? source.id : source.threadRootId;
    requireValue(
      !r.executions.some(e => active(e) && !e.plan_id &&
        (e.source_message_id === source.id || executionTarget(r, e) === target)),
      409,
      (source.revision ?? 1) > 1 ? "DISCUSSION_ACTIVE" : "EXECUTION_BUSY",
    );
    return start(o, r, source, source.mentions ?? [], false, {
      sequential: true,
      requesterAuthorization,
    });
  }
  return {
    start,
    cancel,
    stopBot,
    deferredWork,
    needsMaintenance,
    maintain,
    canClaim,
    finish,
    resume,
  };
}
