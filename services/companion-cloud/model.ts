import {
  currentWork,
  expiredWorkId,
  notificationTargets,
  type WorkSubscription,
  type WorkTargets,
} from "./workNotifications.ts";
import {
  decideJoin, joinPage, needsApproval, ownPending, pendingById, pendingJoins, removePending, setVerification, submitJoin,
} from "./joinRequests.ts";
import { createInbox } from "./inbox.ts";
import {
  markPersonalMentions, mentionPage, mentionQuery, mentionSnapshot, namedBroadcastRecipients,
} from "./personalMentions.ts";
import { normalizePeerInboxPreferences, PEER_INBOX_PREFERENCE_KEY } from "./upstream/peerInbox.ts";
import { editableMessage, editMessage } from "./messageEdit.ts";
import {
  actorChange,
  bindInstallation,
  checkInstallReceipt,
  checkLegacyDisable,
  type InstallationPrincipal,
  deletionKeyPrefix,
  installationKey,
  publicPreference,
  recordDeletion,
  updateHomeBinding,
  retirement,
} from "./retirement.ts";
import { ownershipTarget, transferOwnership } from "./groupOwnership.ts";
import {
  authorizeMemberProfile,
  updateMemberProfile,
  validGroupAvatar,
} from "./groupMemberProfile.ts";
import {
  dissolveGroup,
  dissolutionResult,
  validateDissolutionRequest,
} from "./groupDissolution.ts";
import {
  conversationListPage,
  hasListMembership,
  setConversationListState,
  validateListBody,
} from "./conversationList.ts";
import { randomUUID } from "node:crypto";
import { readBotGroupRuntimeFailureDetail } from "./upstream/runtimeFailure.ts";
import type { CloudAccountProfile, CloudPrincipal } from "../cloud-contract.ts";
import {
  canonical,
  CloudError,
  hash,
  object,
  requireValue,
  text,
} from "./store.ts";
import {
  openJsonModelStorage,
  type AuthorizationGroup,
  type ModelStorage,
  type ModelWriteScope,
} from "./modelStorage.ts";
import { historicalRoomActorIds } from "./profileProjection.ts";

import type {
  Actor,
  Change,
  Block,
  Message,
  Execution,
  Room,
  Owner,
  Preference,
  State,
  GroupRoom,
  GroupPlan,
  Invitation,
} from "./state.ts";
import {
  createGroup,
  updateGroup,
  changeGroupMember,
  groupMember,
  requireGroupManager,
  requireRoomAccess,
  validGroupRepository,
  requireNotDissolved,
  roomMemberIds,
  ownedActor,
} from "./groups.ts";
import {
  createPlans,
  getPlan,
  planRows,
  planOpen,
  authorizePlan,
} from "./plans.ts";
import { createPlanAuthorization, publicPlan, publicPosition } from "./planAuthorization.ts";
import { changeMentionPolicy, resolveMentions } from "./groupMentions.ts";
import { changeSlowmode, recordSlowmodePost } from "./slowmode.ts";
import { allowTopicPost, authorizeTopicLock, changeTopicMode, replyRoot, setTopicLock, topicTitle } from "./topicMode.ts";
import { createGroupRounds, deferredWorkId } from "./groupRounds.ts";
import { reactionSummary, reactorPage, setReaction } from "./reactions.ts";
import { quoteBlock, validateQuoteBody, validateThreadReply } from "./quotes.ts";
import { executionStatus, requestExecutionStop } from "./executionState.ts";
import {
  accountGeneration,
  readInvitationAccountProof,
  type InvitationAccountProof,
  type ReadAccountAuthorization,
} from "./invitationAccount.ts";
import { attachmentWatermark } from "./attachmentWatermark.ts";
import {
  executionLane,
  executionTarget,
  threadRoot,
  threadReadStates,
  writeThreadRead,
} from "./threads.ts";
import { messageReaders, otherReads, receiptAdvances, receiptFrame, type ReadReceipt } from "./messageReaders.ts";
import { threadShareBlock, isThreadShare } from "./threadShares.ts";
import { jsonThreadHistory, threadIndexPage, threadIndexQuery, roomReadBudget } from "./threadIndex.ts";
import { jsonRoomHistory, roomSearchPage, roomSearchQuery } from "./roomSearch.ts";
import { readBotGroupThreadShareCard } from "./upstream/threadShare.ts";
import {
  guestMode,
  changeGuestAccess,
  createGuestAuthorization,
} from "./guestAccess.ts";
import { validateJoinedExecution } from "./memberJoined.ts";
export interface Context {
  principal: CloudPrincipal;
  actorId?: string;
  approvedHomeDeviceId?: string;
  invitationAccountProof?: InvitationAccountProof;
  inviteeProfile?: CloudAccountProfile;
  /** 首次查询授权桥前冻结撤回目标，避免延迟的旧请求撤销后一次申请。 */
  withdrawalId?: string | null;
}
interface AppendOptions {
  sourceId?: string;
  threadRootId?: string | null;
  system?: true;
}
import {
  memberIdentity,
  ownerKey as keyOf,
  roomOwner as findRoomOwner,
} from "./sharedGroups.ts";
import {
  availableInvitation,
  createInvitation,
  findInvitation as locateInvitation,
  inviteBody,
  inviteManager,
  inviteIssuer,
  setMemberInvitePermission,
  setBotInvitePermission,
  requireBotInvitePermission,
  invitationToken,
  invitationAccount,
  verifyInvitationAccount,
  joinInvitation,
  previewInvitation,
  tokenHash,
  type InvitationPolicy,
} from "./invitations.ts";
const publicExecution = ({
  executorId: _x,
  deviceId: _d,
  sessionId: _s,
  leaseUntil: _l,
  roundId: _round,
  cycle: _cycle,
  position: _position,
  continueDiscussion: _continue,
  delivered: _delivered,
  stopRequested,
  requesterAuthorization: _requester,
  botOwnerAuthorization: _botOwner,
  ...e
}: Execution, plan?: GroupPlan) => ({
  ...e,
  ...(plan && e.plan_step !== undefined ? { plan_step: publicPosition(plan, e.plan_step) } : {}),
  status: executionStatus({ status: e.status, stopRequested }),
  output_message_id: e.output_message_id ?? null,
});
function publicMessage(stored: Message, actorId: string, room?: Room) {
  const {
    sourceId: _source,
    admissionRevision: _admission,
    reactionActors: _reactors,
    ...message
  } = stored;
  const reactions = reactionSummary(stored, actorId);
  const replyCount =
    room?.kind === "group" && !stored.threadRootId
      ? room.messages.filter(
          (reply) => reply.threadRootId === stored.id && !reply.deleted,
        ).length
      : undefined;
  return {
    ...message,
    ...(reactions === undefined ? {} : { reactions }),
    ...(replyCount === undefined ? {} : { replyCount }),
  };
}
const MAX_BOT_DISPLAY_NAME_LENGTH = 200;

/** 嵌入宿主缺省关闭，能力由宿主在启动时指定，不能由请求参数开启。 */
export interface ModelFeatures {
  companionInstallRetirement?: boolean;
  peerInbox?: boolean;
  /** existing 继续执行历史策略及处理申请，不允许新设或变更规则。 */
  groupJoinControl?: boolean | "existing";
  /** 兼容版可处理已有成员链接与申请，只有启用版可调整邀请权限和新签发。 */
  groupMemberInvites?: boolean;
  /** 管理员可单独设置谁能添加本人 BOT。关闭后仍执行已保存的策略。 */
  groupBotInvites?: boolean;
  groupAvatar?: boolean;
  /** 仅共享群项目的仓库标识，目录与 Git 操作均留在桌面。 */
  groupProject?: boolean;
  /** accept 仅兼容在途独立消息，true 同时对客户端声明。 */
  independentReplies?: boolean | "accept";
  /** 兼容入口始终遵守已生效的权限和锁，仅显式开启才允许新设规则。 */
  groupTopicMode?: boolean;
  groupSlowmode?: boolean;
  groupBotReplyInThread?: boolean;
  /** accept 识别在途的广播范围，统一校验权限，不开放设置或声明能力。 */
  groupMentionAudiences?: boolean | "accept";
  /** accept 接收在途点名和已读确认，不开放代回复或在 /me 声明个人提及。 */
  personalMentionHistory?: boolean | "accept";
}

export function createModel(
  dataDir: string,
  now: () => number,
  media?: {
    assertMedia(principal: CloudPrincipal, room: string, id: string): void;
    assertAvatar(principal: CloudPrincipal, url: string): void;
  },
  singleSpeaker = false,
  invitationPolicy: InvitationPolicy = { lifetimeMs: null },
  readAccountAuthorization?: ReadAccountAuthorization,
  storage?: ModelStorage,
  features: ModelFeatures = {},
  claimsPaused?: () => boolean,
) {
  const store = storage ?? openJsonModelStorage(dataDir);
  const joinReadOnly = features.groupJoinControl === "existing" && !!readAccountAuthorization;
  const joinControl = joinReadOnly || (features.groupJoinControl === true && !!readAccountAuthorization);
  const memberInvites = joinControl && !joinReadOnly && features.groupMemberInvites === true;
  const botInvites = joinControl && !joinReadOnly && features.groupBotInvites === true;
  const botReplyInThreadEnabled = singleSpeaker && features.groupBotReplyInThread === true;
  const groupProject = features.groupProject === true && !!readAccountAuthorization;
  const mentionAudiences = features.groupMentionAudiences === true;
  const personalHistory = !!readAccountAuthorization &&
    (features.personalMentionHistory === true || features.personalMentionHistory === "accept");
  const slowmode = features.groupSlowmode === true;
  const topicMode = singleSpeaker && features.groupTopicMode === true;
  const acceptIndependent = topicMode || (singleSpeaker && (features.independentReplies === true || features.independentReplies === "accept"));
  const allowThreadRead = roomReadBudget(now, 4, 8);
  // 单房间最多连续 10 页，独立计数，避免查历史耗尽话题读取预算。
  const allowSearch = roomReadBudget(now, 40, 30);
  const inbox = features.peerInbox && readAccountAuthorization
    ? createInbox(store, readAccountAuthorization,
        o => event(o, `actor:${o.human.id}`, "inbox.changed", o.human.id, {}))
    : undefined;
  interface CommittedEvents {
    scopes: Set<string>;
    workChanged: boolean;
    receipts?: Map<string, ReadReceipt>;
  }
  const listeners = new Set<(events: CommittedEvents) => void>();
  interface Transaction {
    scope: ModelWriteScope;
    keys: Map<Owner, string>;
    owners: Map<string, Owner>;
    rooms: Map<Owner, Map<string, Room>>;
    groupHosts: Set<string>;
    profiles: Set<string>;
    events: CommittedEvents;
  }
  let activeWrite: Transaction | undefined;
  function owner(state: State, p: CloudPrincipal): Owner {
    const key = keyOf(p);
    return (state.owners[key] ??= {
      human: {
        id: randomUUID(),
        kind: "human",
        externalId: p.ownerId,
        name: "OLUME",
        avatar: null,
        homeDeviceId: null,
        disabled: false,
      },
      actors: [],
      rooms: [],
      preferences: {},
      receipts: {},
      seq: 0,
      changes: [],
    });
  }
  function actor(o: Owner, id?: string): Actor {
    const found =
      !id || id === o.human.id ? o.human : o.actors.find((a) => a.id === id);
    requireValue(found && !found.disabled, 403, "PERMISSION_DENIED");
    return found;
  }
  function home(a: Actor, p: CloudPrincipal) {
    requireValue(
      a.kind === "bot" && a.homeDeviceId === p.deviceId,
      403,
      "NOT_HOME",
    );
  }
  function room(o: Owner, id: string): Room {
    const r = o.rooms.find((r) => r.id === id);
    requireValue(r, 404, "CONVERSATION_NOT_FOUND");
    return r;
  }
  function roomOwner(state: State, p: CloudPrincipal, a: Actor, id: string, missing?: string) {
    return findRoomOwner(state, p, a, id, missing, inOwnerOrder(store.roomOwnerKeys(id)));
  }
  function inviteRead(token: unknown) {
    const refs = store.invitationRoomRefs(tokenHash(token));
    requireValue(refs.length, 404, "INVITATION_NOT_FOUND");
    return store.invitationView?.(refs[0]!.roomId) ?? store.read();
  }
  function findInvitation(state: State, principal: CloudPrincipal, token: unknown) {
    return locateInvitation(state, principal, token, store.invitationRoomRefs);
  }
  function touchOwner(o: Owner): string {
    requireValue(activeWrite, 500, "INVALID_STORE");
    const existing = activeWrite.keys.get(o);
    if (existing && activeWrite.owners.has(existing)) return existing;
    const key = existing ?? store.ownerKeyForHuman(o.human.id);
    requireValue(key, 500, "INVALID_STORE");
    activeWrite.keys.set(o, key);
    activeWrite.owners.set(key, o);
    activeWrite.scope.touchOwner(key);
    return key;
  }
  function touchRoom(o: Owner, r: Room): string {
    const key = touchOwner(o);
    const { rooms, scope } = activeWrite!;
    let touched = rooms.get(o);
    if (!touched) rooms.set(o, touched = new Map());
    if (!touched.has(r.id)) {
      touched.set(r.id, r);
      scope.touchRoom(key, r.id);
    }
    return key;
  }
  function event(
    o: Owner,
    scope: string,
    type: string,
    entityId: string,
    data: unknown,
  ) {
    touchOwner(o);
    const { events } = activeWrite!;
    events.scopes.add(scope);
    if (type === "execution.changed" || type === "actor.changed") events.workChanged = true;
    o.changes.push({ seq: String(++o.seq), scope, type, entityId, data });
    if (o.changes.length > 2000) o.changes.splice(0, o.changes.length - 2000);
  }
  function assertOwnProfile(p: CloudPrincipal, profile: CloudAccountProfile) {
    requireValue(
      profile.ownerId === p.ownerId && profile.region === p.region,
      403,
      "PROFILE_OWNER_MISMATCH",
    );
    text(profile.displayName, 160);
    requireValue(
      profile.avatarUrl === null ||
        (typeof profile.avatarUrl === "string" && profile.avatarUrl.length <= 2048),
    );
  }
  function updateHumanProfile(o: Owner, profile: CloudAccountProfile) {
    if (setActorDisplay(o, o.human, profile.displayName, profile.avatarUrl))
      event(o, `actor:${o.human.id}`, "actor.changed", o.human.id, {});
    return o.human;
  }
  function setActorDisplay(o: Owner, target: Actor, name: string, avatar: string | null) {
    if (target.name === name && target.avatar === avatar) return false;
    target.name = name;
    target.avatar = avatar;
    touchOwner(o);
    activeWrite!.profiles.add(target.id);
    return true;
  }
  function notice(
    o: Owner,
    r: Room,
    type: string,
    entityId: string,
    data: unknown,
  ) {
    const hostKey = touchRoom(o, r);
    if (r.kind === "group") activeWrite!.groupHosts.add(hostKey);
    event(o, `conversation:${r.id}`, type, entityId, data);
    const cursor = String(o.seq);
    if (r.kind !== "group" || groupMember(r, o.human.id).state === "joined")
      event(o, `actor:${o.human.id}`, type, entityId, {
        conversationId: r.id,
        ...object(data),
      });
    return cursor;
  }
  function inOwnerOrder(keys: Iterable<string>) {
    return [...keys].sort((left, right) => store.ownerOrder(left) - store.ownerOrder(right));
  }
  function notifyProfileRooms(state: State, transaction: Transaction) {
    if (!transaction.profiles.size) return;
    const affected = new Map<string, Set<string>>();
    function include(ownerKey: string, roomId: string) {
      let rooms = affected.get(ownerKey);
      if (!rooms) affected.set(ownerKey, rooms = new Set());
      rooms.add(roomId);
    }
    for (const actorId of transaction.profiles)
      for (const ref of store.actorRoomRefs(actorId))
        include(ref.ownerKey, ref.roomId);
    // 例如接受邀请并更新资料时，刚加入的成员不在上一版索引中。
    for (const [owner, rooms] of transaction.rooms)
      for (const room of rooms.values())
        if (historicalRoomActorIds(owner, room).some(id => transaction.profiles.has(id)))
          include(transaction.keys.get(owner)!, room.id);
    for (const key of inOwnerOrder(affected.keys())) {
      const host = state.owners[key]!;
      for (const room of host.rooms)
        if (affected.get(key)!.has(room.id))
          notice(host, room, "conversation.updated", room.id, {});
    }
  }
  /** 房间事件使用宿主游标，成员账户只收到自己的 actor scope 通知。 */
  function notifySharedMembers(state: State, previous: State, transaction: Transaction) {
    for (const key of inOwnerOrder(transaction.groupHosts)) {
      const host = transaction.owners.get(key)!;
      const before = previous.owners[key];
      const appended = host.seq - (before?.seq ?? 0);
      if (!appended) continue;
      const changedRooms = new Set(
        host.changes.slice(-appended)
          .filter(c => Number(c.seq) > (before?.seq ?? 0) && c.scope.startsWith("conversation:"))
          .map((c) => c.scope.slice(13)),
      );
      for (const id of changedRooms) {
        const current = room(host, id);
        if (current.kind !== "group") continue;
        const oldRoom = before?.rooms.find((r) => r.id === id);
        const oldMembers = oldRoom?.kind === "group" ? oldRoom.members : [];
        const dissolved =
          current.dissolved_at &&
          oldRoom?.kind === "group" &&
          !oldRoom.dissolved_at;
        for (const member of current.members) {
          const isHost = member.actorId === host.human.id;
          if (!member.foreignOwner && !isHost) continue;
          if (
            member.foreignOwner &&
            state.owners[member.foreignOwner]?.human.id !== member.actorId
          )
            continue;
          const justRemoved = oldMembers.some(
            (old) => old.actorId === member.actorId && old.state === "joined",
          );
          if (member.state !== "joined" && !justRemoved) continue;
          if (isHost && (member.state === "joined" || !justRemoved)) continue;
          const account = isHost ? host : state.owners[member.foreignOwner!]!;
          event(
            account,
            `actor:${account.human.id}`,
            dissolved ? "conversation.updated" : "conversation.changed",
            id,
            {
              conversationId: id,
              ...(dissolved ? dissolutionResult(current) : {}),
            },
          );
        }
      }
    }
  }
  function write<T>(
    ctx: Context,
    action: (o: Owner, a: Actor, state: State) => T,
  ): T {
    const previous = store.read();
    const events: CommittedEvents = { scopes: new Set(), workChanged: false };
    const value = store.transaction((s, scope) => {
      const o = owner(s, ctx.principal);
      const transaction: Transaction = {
        scope,
        keys: new Map([[o, keyOf(ctx.principal)]]),
        owners: new Map(),
        rooms: new Map(),
        groupHosts: new Set(),
        profiles: new Set(),
        events,
      };
      requireValue(!activeWrite, 500, "INVALID_STORE");
      activeWrite = transaction;
      try {
        touchOwner(o);
        const result = action(o, actor(o, ctx.actorId), s);
        notifyProfileRooms(s, transaction);
        notifySharedMembers(s, previous, transaction);
        return result;
      } finally {
        activeWrite = undefined;
      }
    });
    if (events.scopes.size)
      for (const listener of listeners) listener(events);
    return value;
  }
  function writeRoom<T>(
    ctx: Context,
    id: string,
    action: (o: Owner, a: Actor, state: State) => T,
  ): T {
    return write(ctx, (_caller, a, state) => {
      const host = roomOwner(state, ctx.principal, a, id);
      const current = room(host, id);
      requireRoomAccess(host, current, a);
      touchRoom(host, current);
      return action(host, a, state);
    });
  }
  function plans(state: State) {
    return createPlans({
      now,
      notice,
      append,
      ...createPlanAuthorization(state, readAccountAuthorization),
      actor: (o, r, id) => memberIdentity(state, o, r, id).actor,
    });
  }
  const guestAuthorization = createGuestAuthorization(readAccountAuthorization);
  function groupRounds(state: State) {
    return createGroupRounds({
      now,
      notice,
      singleSpeaker,
      topicMode,
      bot: (o, r, id) => memberIdentity(state, o, r, id).actor,
      mode: (o, r, requester, bot) => guestMode(state, o, r, requester, bot),
      botAuthorizationCurrent: (o, r, id, proof) =>
        guestAuthorization.current(
          r,
          memberIdentity(state, o, r, id).owner.human.id,
          proof,
        ),
      ownerAuthorization: (o, r, id) =>
        guestAuthorization.capture(
          state,
          o,
          r,
          memberIdentity(state, o, r, id).owner.human.id,
        ),
      releaseDiscussion: plans(state).discussion,
      executionRevoked: (o, r, e) =>
        guestAuthorization.executionRevoked(state, o, r, e),
      requesterCurrent: guestAuthorization.current,
    });
  }
  function retireDepartedMembers(
    state: State,
    o: Owner,
    r: GroupRoom,
    joined: ReadonlySet<string>,
  ) {
    const departed = new Set(
      r.members
        .filter((m) => joined.has(m.actorId) && m.state !== "joined")
        .map((m) => m.actorId),
    );
    for (const round of r.rounds)
      if (
        departed.has(
          r.messages.find((m) => m.id === round.sourceId)!.authorId,
        ) ||
        round.botIds.some((id) => departed.has(id))
      )
        groupRounds(state).cancel(o, r, round);
    for (const plan of planRows(r))
      if (
        departed.has(plan.creator_id) ||
        plan.steps.some((step) => departed.has(step.botId))
      )
        plans(state).stop(o, r, plan);
    for (const invite of r.invitations ?? [])
      if (departed.has(invite.inviterId))
        invite.revokedAt ??= new Date(now()).toISOString();
  }
  function finishMembershipChange(
    state: State,
    host: Owner,
    group: GroupRoom,
    actorId: string,
    joinedBeforeDeparture?: ReadonlySet<string>,
  ) {
    if (joinedBeforeDeparture)
      retireDepartedMembers(state, host, group, joinedBeforeDeparture);
    groupRounds(state).maintain(host, group);
    plans(state).maintain(host, group);
    notice(host, group, "membership.changed", actorId, {});
  }
  function updatePersonalList(
    caller: Owner,
    roomId: string,
    input: { hidden: boolean; expectedRevision: number },
  ) {
    const { row, changed } = setConversationListState(caller, roomId, input);
    if (changed)
      event(caller, `actor:${caller.human.id}`, "conversation.list.changed", roomId, row);
    return row;
  }
  function checkRoomAccounts(ctx: Context, host: Owner) {
    requireValue(guestAuthorization.account(ctx.principal)?.active, 401, "UNAUTHENTICATED");
    if (host.human.externalId !== ctx.principal.ownerId) {
      const ref = { ownerId: host.human.externalId, region: ctx.principal.region };
      requireValue(guestAuthorization.account(ref)?.active, 403, "PERMISSION_DENIED");
    }
  }
  function checkMentionAccess(ctx: Context, host: Owner, requester: Actor) {
    requireValue(personalHistory, 501, "UNSUPPORTED_CAPABILITY");
    requireValue(requester.kind === "human", 403, "PERMISSION_DENIED");
    checkRoomAccounts(ctx, host);
  }
  function readChanged(account: Owner, actorId: string, roomId: string) {
    event(account, `actor:${actorId}`, "read.changed", roomId, { conversationId: roomId });
  }
  function actorRooms(state: State, account: Owner, actorId: string) {
    const ownerKey = store.ownerKeyForHuman(account.human.id);
    if (!ownerKey) return [];
    const roomsByOwner = new Map<string, Set<string>>();
    for (const ref of store.actorRoomRefs(actorId)) {
      let rooms = roomsByOwner.get(ref.ownerKey);
      if (!rooms) roomsByOwner.set(ref.ownerKey, rooms = new Set());
      rooms.add(ref.roomId);
    }
    return inOwnerOrder(roomsByOwner.keys()).flatMap((key) => {
      const host = state.owners[key]!;
      const ids = roomsByOwner.get(key)!;
      return host.rooms
        .filter(
          (r) =>
            ids.has(r.id) && roomMemberIds(host, r).includes(actorId) &&
            (host === account ||
              (r.kind === "group" &&
                r.members.some(
                  (m) =>
                    m.actorId === actorId &&
                    m.foreignOwner &&
                    m.foreignOwner === ownerKey,
                ))),
        )
        .map((r) => ({ host, r }));
    });
  }
  function disableActor(state: State, o: Owner, target: Actor) {
    target.disabled = true;
    for (const { host, r } of actorRooms(state, o, target.id)) {
      if (r.kind === "group") {
        touchRoom(host, r);
        groupRounds(state).maintain(host, r);
        plans(state).maintain(host, r);
      } else if (r.botId === target.id) {
        for (const e of r.executions)
          if (e.status === "queued" || e.status === "running") {
            e.status = "cancelled";
            e.epoch++;
            delete e.stopRequested;
            e.updated_at = new Date(now()).toISOString();
            notice(o, r, "execution.changed", e.id, {
              status: e.status,
              botId: target.id,
            });
          }
      }
    }
  }
  function once<T>(
    o: Owner,
    a: Actor,
    route: string,
    body: Record<string, unknown>,
    action: () => T,
    remember: (result: T) => boolean = () => true,
  ): T {
    const id = text(body.operationId, 240);
    const key = hash(`${a.id}\0${route}\0${id}`);
    const digest = hash(canonical(body));
    const known = o.receipts[key];
    if (known) {
      requireValue(known.digest === digest, 409, "OPERATION_CONFLICT");
      return known.result as T;
    }
    const result = action();
    if (remember(result)) {
      requireValue(
        Object.keys(o.receipts).length < 20000,
        507,
        "STORAGE_LIMIT",
      );
      o.receipts[key] = { digest, result };
    }
    return result;
  }
  function content(
    value: unknown,
    ctx: Context,
    roomId: string,
    threadRootId: string | null = null,
  ): Block[] {
    requireValue(
      Array.isArray(value) && value.length > 0 && value.length <= 40,
    );
    requireValue(Buffer.byteLength(JSON.stringify(value)) <= 64 * 1024);
    const blocks: Block[] = value.map((v) => {
      const b = object(v);
      if (b.type === "card") {
        const state = store.read();
        const caller = owner(state, ctx.principal);
        const host = roomOwner(
          state,
          ctx.principal,
          actor(caller, ctx.actorId),
          roomId,
        );
        if (b.namespace === "cindy.thread-share") {
          requireValue(
            actor(caller, ctx.actorId).kind === "human",
            403,
            "PERMISSION_DENIED",
          );
          return threadShareBlock(b, room(host, roomId));
        }
        return quoteBlock(b, room(host, roomId), threadRootId);
      }
      if (b.type === "media") {
        requireValue(media, 501, "MEDIA_NOT_IMPLEMENTED");
        const mediaId = text(b.mediaId);
        media.assertMedia(ctx.principal, roomId, mediaId);
        requireValue(
          Object.keys(b).every((key) =>
            ["type", "mediaId", "caption"].includes(key),
          ),
        );
        return {
          type: "media",
          mediaId,
          ...(b.caption === undefined ? {} : { caption: text(b.caption, 240) }),
        };
      }
      requireValue(b.type === "text", 501, "UNSUPPORTED_CONTENT");
      requireValue(
        Object.keys(b).every((key) => ["type", "text"].includes(key)),
      );
      return { type: "text", text: text(b.text, 64000) };
    });
    validateQuoteBody(blocks);
    return blocks;
  }
  function append(
    o: Owner,
    r: Room,
    author: Actor,
    blocks: Block[],
    date: string,
    { sourceId, threadRootId = null, system }: AppendOptions = {},
  ): Message {
    // 成员消息和分工补充共用事务入口。系统通知、计划卡与导入内容不占用发言间隔。
    const planCard = blocks.some(block => block.namespace === "cindy.plan");
    if (r.kind === "group" && !sourceId && !system && !planCard)
      recordSlowmodePost(r, author, threadRootId, now());
    const m: Message = {
      id: randomUUID(),
      seq: String(++o.seq),
      authorId: author.id,
      author: { kind: author.kind, name: author.name },
      content: blocks,
      createdAt: date,
      deleted: false,
      threadRootId,
      // 切换前排队的普通回复与计划卡仍落在原主线，不能投影成新话题。
      ...(!threadRootId && !system && r.kind === "group" && r.chat_mode ? {
        entry_mode: author.kind === "bot" || planCard
          ? "standard" : r.chat_mode,
      } : {}),
      origin: system
        ? "system"
        : sourceId
          ? "import"
          : author.kind === "bot"
            ? "bot"
            : "user",
      ...(sourceId ? { sourceId } : {}),
    };
    r.messages.push(m);
    r.updated_at = new Date(now()).toISOString();
    notice(
      o,
      r,
      system ? "message.system.created" : "message.created",
      m.id,
      {},
    );
    if (threadRootId) notice(o, r, "message.updated", threadRootId, {});
    return m;
  }
  function members(o: Owner, r: Room, state = store.read(), viewer = o) {
    const identities =
      r.kind === "direct"
        ? [o.human, ownedActor(o, r.botId)].map((actor) => ({ actor, owner: o }))
        : r.members.map((m) => memberIdentity(state, o, r, m.actorId));
    return identities.map(({ actor: a, owner: account }) => {
      const membership = r.kind === "group" ? groupMember(r, a.id) : undefined;
      return {
        id: a.id,
        kind: a.kind,
        name: membership?.nickname || a.name,
        avatar: membership?.groupAvatar ?? a.avatar,
        ...(membership
          ? {
              groupAvatar: membership.groupAvatar ?? null,
              defaultAvatarUrl: a.avatar,
            }
          : {}),
        disabled: a.disabled,
        ...(account.human.id === viewer.human.id
          ? { externalId: a.externalId, homeDeviceId: a.homeDeviceId }
          : {}),
        state: membership?.state ?? "joined",
        role: membership?.role ?? (a.kind === "human" ? "owner" : "member"),
        displayName: a.name,
        nickname: membership?.nickname ?? null,
        ownerActorId: account.human.id,
        ownerName: account.human.name,
        guestAccess: membership?.guestAccess ?? "none",
        accessRevision: membership?.accessRevision ?? 1,
      };
    });
  }
  function roomView(o: Owner, r: Room, viewer?: Actor) {
    const { messages: _m, executions: _e, ...stored } = r;
    const common = { state: "joined", head: String(o.seq) };
    if (stored.kind === "direct") {
      const { botId: _bot, ownerReadSeq: _read, ...view } = stored;
      return { ...view, topic: "", description: "", ...common };
    }
    const {
      members: _members,
      rounds: _rounds,
      plans: _plans,
      reads: _reads,
      threadReads: _threadReads,
      region: _region,
      invitations: _invitations,
      memberInvitePermission,
      project,
      historicalMutationCursor: _mutationCursor,
      ...view
    } = stored;
    const manager = viewer && stored.members.some(m => m.actorId === viewer.id &&
      m.state === "joined" && m.role !== "member");
    return {
      ...view, ...common,
      ...(groupProject ? { project: project ?? null } : {}),
      ...(memberInvites && memberInvitePermission ? {
        member_invite_permission: memberInvitePermission, allow_member_invites: memberInvitePermission === "all_members",
      } : {}),
      ...(joinControl && manager && r.kind === "group" ? { pending_join_request_count: [...pendingJoins(r, now())].length } : {}),
    };
  }

  function page(r: Room, query: URLSearchParams, actorId: string) {
    requireValue(
      (!query.has("all") || query.get("all") === "true") &&
        !(query.has("all") && query.has("threadRootId")),
    );
    const rootId = query.has("threadRootId")
      ? threadRoot(r, query.get("threadRootId")).id
      : null;
    const limit = Number(query.get("limit") ?? 100);
    const before = query.get("before") || null;
    const after = query.get("after");
    // v206 旧云锚点读取即使只要一条消息，也会并行请求 after=N&limit=0。
    // 先校验房间、话题与游标；普通历史翻页仍要求正数。
    const emptyForward = r.kind === "group" && after !== null && before === null && query.get("limit") === "0";
    requireValue(
      Number.isInteger(limit) &&
        (emptyForward || limit >= 1) &&
        limit <= 100 &&
        (before === null || /^\d{1,16}$/.test(before)) &&
        (after === null || /^\d{1,16}$/.test(after)),
    );
    if (emptyForward) return [];
    // v206 chatServer.ts 取最后一条的 seq 作为继续游标。向前追读从游标后第一条升序返回，
    // 历史翻页和未指定游标的旧客户端保持倒序。
    const lower = after === null ? null : BigInt(after);
    const upper = before === null ? null : BigInt(before);
    const all = query.get("all") === "true";
    const rows = [];
    const step = lower === null ? -1 : 1;
    for (let i = lower === null ? r.messages.length - 1 : 0; i >= 0 && i < r.messages.length; i += step) {
      const message = r.messages[i]!;
      if (!all && message.threadRootId !== rootId) continue;
      if (lower !== null && BigInt(message.seq) <= lower) continue;
      if (upper !== null && BigInt(message.seq) >= upper) continue;
      rows.push(publicMessage(message, actorId, r));
      if (rows.length === limit) break;
    }
    return rows;
  }
  function installationPrincipal(principal: CloudPrincipal): InstallationPrincipal {
    if (!features.companionInstallRetirement) return principal;
    const access = readAccountAuthorization?.(principal);
    requireValue(access?.active === true, 401, "UNAUTHENTICATED");
    requireValue(Number.isSafeInteger(access.generation) && access.generation >= 0, 503, "AUTHORIZATION_UNAVAILABLE");
    return { ...principal, installGeneration: access.generation };
  }
  function actorRequest(
    ctx: Context,
    route: string,
    method: string,
    b: Record<string, unknown>,
    query: URLSearchParams,
  ): unknown {
    const o = owner(store.read(), ctx.principal);
    const a = actor(o, ctx.actorId);
    const parts = route.split("/").filter(Boolean);
    const principal = installationPrincipal(ctx.principal);
    if (route === "/actors" && method === "POST")
      return write(ctx, (o, a) => {
        const registration = once(o, a, route, b, () => {
          requireValue(
            a.kind === "human" && b.kind === "bot",
            403,
            "PERMISSION_DENIED",
          );
          const externalId = text(b.externalId);
          const existing = o.actors.find((a) => a.externalId === externalId);
          if (existing) {
            requireValue(!existing.disabled, 409, "ACTOR_DISABLED");
            return existing;
          }
          requireValue(o.actors.length < 100, 507, "STORAGE_LIMIT");
          const result: Actor = {
            id: randomUUID(),
            kind: "bot",
            externalId,
            name: text(b.name, MAX_BOT_DISPLAY_NAME_LENGTH),
            avatar: null,
            homeDeviceId: null,
            disabled: false,
          };
          o.actors.push(result);
          event(o, `actor:${o.human.id}`, "actor.changed", result.id, {});
          return result;
        });
        // 重放只认回执中的 ID，不能把创建时的旧主力或未停用状态交还给客户端。
        const current = o.actors.find(bot => bot.id === registration.id);
        requireValue(current && !current.disabled, 409, "ACTOR_DISABLED");
        return current;
      });
    if (
      parts[0] === "actors" &&
      parts.length === 3 &&
      parts[2] === "profile" &&
      method === "POST"
    )
      return write(ctx, (o, a) => {
        requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
        const target = actor(o, parts[1]);
        home(target, ctx.principal);
        requireValue(
          Object.keys(b).every((key) =>
            ["name", "avatar", "avatarSource"].includes(key),
          ),
        );
        const name = text(b.name, MAX_BOT_DISPLAY_NAME_LENGTH);
        requireValue(
          b.avatarSource === null ||
            (typeof b.avatarSource === "string" &&
              /^[a-f\d]{64}$/.test(b.avatarSource)),
        );
        if (b.avatar !== null) {
          requireValue(media, 501, "AVATAR_NOT_IMPLEMENTED");
          media.assertAvatar(ctx.principal, text(b.avatar, 2048));
        }
        setActorDisplay(o, target, name, b.avatar as string | null);
        target.avatarSource = b.avatarSource as string | null;
        event(o, `actor:${o.human.id}`, "actor.changed", target.id, {});
        return target;
      });
    if (parts[0] === "actors" && parts.length === 2 && method === "PATCH") {
      requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
      if (b.disabled === true && b.homeDeviceId === null) {
        const result = write(ctx, (o, _actor, state) => {
          const target = retirement(o, parts[1]!, b, principal);
          if (target instanceof CloudError || target.disabled) return target;
          disableActor(state, o, target);
          event(o, `actor:${o.human.id}`, "actor.changed", target.id, actorChange(target));
          return target;
        });
        if (result instanceof CloudError) throw result;
        return result;
      }
      return write(ctx, (o, a, state) => {
        const target = actor(o, parts[1]);
        requireValue(target.kind === "bot");
        if ("homeDeviceId" in b) {
          requireValue(
            Object.keys(b).every((key) =>
              ["homeDeviceId", "expectedHomeDeviceId", "disabled"].includes(
                key,
              ),
            ),
          );
          requireValue(
            b.expectedHomeDeviceId === null ||
              typeof b.expectedHomeDeviceId === "string",
          );
          requireValue(
            target.homeDeviceId === b.expectedHomeDeviceId,
            409,
            "HOME_DEVICE_CONFLICT",
            { homeDeviceId: target.homeDeviceId },
          );
          if ("disabled" in b) {
            home(target, ctx.principal);
            requireValue(b.homeDeviceId === target.homeDeviceId);
          }
          // 其他目标设备必须经过宿主可信目录验证，仍在当前事务内执行 CAS。
          requireValue(
            b.homeDeviceId === ctx.principal.deviceId ||
              b.homeDeviceId === ctx.approvedHomeDeviceId,
            501,
            "REMOTE_HOME_NOT_IMPLEMENTED",
          );
          if (
            (target.homeDeviceId && target.homeDeviceId !== b.homeDeviceId) ||
            b.homeDeviceId !== ctx.principal.deviceId
          )
            requireValue(
              o.preferences[target.id]?.some(
                (p) =>
                  p.key === "companion.profile.v1" &&
                  p.value &&
                  typeof p.value === "object" &&
                  ["name", "description", "soul", "systemPrompt", "user"].every(
                    (key) =>
                      typeof (p.value as Record<string, unknown>)[key] ===
                      "string",
                  ),
              ),
              409,
              "PROFILE_REQUIRED",
            );
          const changedHome = target.homeDeviceId !== b.homeDeviceId;
          target.homeDeviceId = text(b.homeDeviceId);
          if (!("disabled" in b) && updateHomeBinding(o, target.id, changedHome, principal.installGeneration !== undefined))
            event(o, `actor:${a.id}`, "preference.changed", a.id, {});
          if (changedHome)
            for (const { host, r } of actorRooms(state, o, target.id)) {
              touchRoom(host, r);
              for (const e of r.executions.filter(
                (e) => e.bot_id === target.id && e.status === "running",
              )) {
                e.status = "failed";
                e.updated_at = new Date(now()).toISOString();
                e.failure_code = "RUNTIME_ERROR";
                delete e.stopRequested;
                e.epoch++;
                notice(host, r, "execution.changed", e.id, {
                  status: e.status,
                  botId: e.bot_id,
                });
                if (r.kind === "group" && e.plan_id)
                  plans(state).finish(host, r, e);
              }
              if (r.kind === "group") {
                groupRounds(state).maintain(host, r);
                plans(state).maintain(host, r);
              }
            }
        } else {
          home(target, ctx.principal);
          if ("expectedHomeDeviceId" in b)
            requireValue(
              target.homeDeviceId === b.expectedHomeDeviceId,
              409,
              "HOME_DEVICE_CONFLICT",
              { homeDeviceId: target.homeDeviceId },
            );
          requireValue(
            Object.keys(b).every((k) =>
              ["name", "avatar", "disabled", "expectedHomeDeviceId"].includes(
                k,
              ),
            ),
          );
          const name = "name" in b ? text(b.name, MAX_BOT_DISPLAY_NAME_LENGTH) : target.name;
          let avatar = target.avatar;
          if ("avatar" in b) {
            if (b.avatar !== null) {
              requireValue(media, 501, "AVATAR_NOT_IMPLEMENTED");
              media.assertAvatar(ctx.principal, text(b.avatar, 2048));
            }
            avatar = b.avatar as string | null;
            target.avatarSource = null;
          }
          setActorDisplay(o, target, name, avatar);
        }
        if ("disabled" in b) {
          requireValue(b.disabled === true);
          checkLegacyDisable(o, target, principal.installGeneration !== undefined);
          disableActor(state, o, target);
        }
        event(o, `actor:${o.human.id}`, "actor.changed", target.id, actorChange(target));
        return target;
      });
    }
    if (route === "/preferences" && method === "GET") {
      const rows = o.preferences[a.id] ?? [];
      const key = query.get("key");
      return rows.filter(row => key === null || row.key === key).map(publicPreference);
    }
    if (route === "/preferences" && method === "POST")
      return write(ctx, (o, a) => {
        const key = text(b.key, 160);
        if (key.startsWith(deletionKeyPrefix)) {
          requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
          const { row, created } = recordDeletion(o, key, b, principal);
          if (created) event(o, `actor:${a.id}`, "preference.changed", a.id, {});
          return publicPreference(row);
        }
        const personal = inbox && key === PEER_INBOX_PREFERENCE_KEY;
        if (personal) requireValue(a.kind === "human", 403, "HUMAN_REQUIRED");
        else home(a, ctx.principal);
        let replay = true;
        const receipt = once(o, a, route, b, () => {
          replay = false;
          requireValue(
            (personal || key.startsWith("companion.")) &&
              Object.hasOwn(b, "value") &&
              Buffer.byteLength(JSON.stringify(b.value)) <= 60 * 1024,
          );
          const rows = (o.preferences[a.id] ??= []);
          const index = rows.findIndex(r => r.key === key);
          const old = rows[index];
          requireValue(
            b.expectedRevision === (old?.revision ?? 0),
            409,
            "REVISION_CONFLICT",
            { revision: old?.revision ?? 0 },
          );
          const row: Preference = {
            key,
            value: personal ? normalizePeerInboxPreferences(b.value) : b.value,
            revision: (old?.revision ?? 0) + 1,
          };
          if (key === installationKey && bindInstallation(o, a.id, row, principal))
            event(o, `actor:${o.human.id}`, "preference.changed", o.human.id, {});
          if (old) rows[index] = row;
          else rows.push(row);
          event(o, `actor:${o.human.id}`, "preference.changed", personal ? key : a.id, {});
          return publicPreference(row);
        });
        if (key === installationKey)
          checkInstallReceipt(o, a.id, receipt, principal, replay);
        return receipt;
      });
    requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
  }
  function assertExecutionReporter(
    ctx: Context, state: State, owner: Owner, r: Room, reporter: Actor, e: Execution,
    validRoute: boolean,
  ) {
    home(reporter, ctx.principal);
    requireValue(reporter.id === e.bot_id, 403, "PERMISSION_DENIED");
    requireValue(validRoute, 501, "UNSUPPORTED_CAPABILITY");
    const source = r.messages.find(message => message.id === e.source_message_id);
    requireValue(source, 500, "INVALID_STORE");
    validateJoinedExecution(e, source);
    if (r.kind === "group") requireValue(
      guestAuthorization.executionCurrent(state, owner, r, e) && !r.archived,
      409, "STALE_EXECUTOR",
    );
  }
  function assertExecutionUpdate(ctx: Context, state: State, r: Room, e: Execution, b: Record<string, unknown>) {
    requireValue(
      e.executorId === b.executorId && e.deviceId === ctx.principal.deviceId &&
        e.sessionId === ctx.principal.sessionId && e.epoch === b.epoch &&
        e.status === "running" && e.leaseUntil > now(),
      409, "STALE_EXECUTOR",
    );
    requireValue(["heartbeat", "complete", "fail", "cancel"].includes(String(b.action)));
    requireValue(!e.stopRequested || b.action === "cancel", 409, "STOP_REQUESTED");
    requireValue(r.kind === "group" || !b.content, 501, "DIRECT_COMPLETION_CONTENT_UNSUPPORTED");
    if (r.kind === "group" && e.plan_id)
      requireValue(plans(state).canClaim(r, e), 409, "STALE_EXECUTOR");
  }
  function resultForExecution(e: Execution) {
    return { id: e.id, status: executionStatus(e), epoch: e.epoch };
  }
  function executionHeartbeat(
    ctx: Context, roomId: string, executionId: string, b: Record<string, unknown>,
  ) {
    // SQLite 续租未产生事件，无需令所有连接重新认证。
    return store.heartbeat!(roomId, executionId, state => {
      const caller = state.owners[keyOf(ctx.principal)];
      requireValue(caller, 500, "INVALID_STORE");
      const a = actor(caller, ctx.actorId);
      const host = roomOwner(state, ctx.principal, a, roomId);
      const r = room(host, roomId);
      requireRoomAccess(host, r, a);
      requireNotDissolved(r);
      const e = r.executions.find(item => item.id === executionId);
      requireValue(e, 404, "EXECUTION_NOT_FOUND");
      assertExecutionReporter(ctx, state, host, r, a, e, true);
      text(b.operationId, 240);
      assertExecutionUpdate(ctx, state, r, e, b);
      e.leaseUntil = now() + 60_000;
      e.updated_at = new Date(now()).toISOString();
      const ownerKey = store.ownerKeyForHuman(host.human.id);
      requireValue(ownerKey, 500, "INVALID_STORE");
      return { ownerKey, execution: e, result: resultForExecution(e) };
    });
  }
  // 直接接受与审批通过共用成员变更、入群事件和欢迎轮次。申请阶段没有成员权限。
  function admit(state: State, o: Owner, r: GroupRoom, invite: Invitation, a: Actor, ownerKey: string, ctx?: Context) {
    if (joinInvitation(r, invite, a, ownerKey)) {
      removePending(r, a.id, now());
      if (ctx?.inviteeProfile) {
        assertOwnProfile(ctx.principal, ctx.inviteeProfile);
        updateHumanProfile(owner(state, ctx.principal), ctx.inviteeProfile);
      }
      const proof =
        a.id === o.human.id
          ? undefined
          : guestAuthorization.capture(state, o, r, a.id);
      const source = append(
        o,
        r,
        a,
        [
          {
            type: "card",
            namespace: "cindy.membership",
            schemaRevision: 1,
            fallback: `${a.name} 加入了群聊`,
            data: {
              type: "member.joined",
              actorId: a.id,
              displayName: a.name,
            },
          },
        ],
        new Date(now()).toISOString(),
        { system: true },
      );
      source.admissionRevision = groupMember(r, a.id).accessRevision;
      groupRounds(state).start(o, r, source, [], false, {
        requesterAuthorization: proof,
      });
    }
    notice(o, r, "membership.changed", a.id, {});
  }
  function conversationRequest(
    ctx: Context,
    route: string,
    method: string,
    b: Record<string, unknown>,
    query: URLSearchParams,
  ): unknown {
    const parts = route.split("/").filter(Boolean);
    const settingInvitePermission = b.memberInvitePermission !== undefined || b.allowMemberInvites !== undefined;
    if ((method === "POST" && route === "/conversations") || (method === "PATCH" && parts.length === 2)) {
      if (joinReadOnly && (b.joinVerification !== undefined || settingInvitePermission || b.botInvitePermission !== undefined))
        requireValue(false, 409, "JOIN_POLICY_READ_ONLY", { message: "当前无法更改入群审核规则。" });
      if (settingInvitePermission) requireValue(memberInvites, 501, "UNSUPPORTED_CAPABILITY");
      if (b.botInvitePermission !== undefined)
        requireValue(botInvites && b.botInvitePermission !== "org_members", 501, "UNSUPPORTED_CAPABILITY");
    }
    if (
      parts.length === 3 && parts[2] === "members" &&
      method === "POST" && b.transferOwnerTo !== undefined
    ) {
      requireValue(readAccountAuthorization, 501, "UNSUPPORTED_CAPABILITY");
      requireValue(
        b.action === "leave" && Object.keys(b).every((key) =>
          ["operationId", "actorId", "action", "transferOwnerTo"].includes(key),
        ),
      );
      // 退群后不能再查询群数据。回执只保存在申请人名下，重复提交只返回原版本号。
      return write(ctx, (caller, a, state) => {
        requireValue(a.kind === "human" && a.id === b.actorId, 403, "PERMISSION_DENIED");
        return once(caller, a, route, b, () => {
          const host = roomOwner(state, ctx.principal, a, parts[1]!);
          const group = room(host, parts[1]!);
          requireValue(group.kind === "group", 404, "CONVERSATION_NOT_FOUND");
          requireRoomAccess(host, group, a, true);
          requireGroupManager(group, a, true);
          const target = ownershipTarget(state, host, group, a, { actorId: b.transferOwnerTo });
          const joined = new Set(roomMemberIds(host, group));
          transferOwnership(group, a, target, ctx.principal.region, readAccountAuthorization, new Date(now()).toISOString());
          changeGroupMember(host, group, a, { actorId: a.id, action: "leave" }, a, caller);
          finishMembershipChange(state, host, group, a.id, joined);
          const result = { revision: group.revision };
          notice(host, group, "conversation.updated", group.id, result);
          return result;
        });
      });
    }
    if (parts[2] === "join-requests" && parts[3] === "mine" && parts.length === 4 && method === "DELETE") {
      requireValue(joinControl, 501, "UNSUPPORTED_CAPABILITY");
      inviteBody(b, ["operationId"]);
      // 申请人尚非成员，撤回只按自身身份匹配，不借此查询群、成员或其他申请。
      return write(ctx, (applicant, a, state) => once(applicant, a, route, b, () => {
        requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
        for (const key of store.roomOwnerKeys(parts[1]!)) {
          const host = state.owners[key]!;
          const group = room(host, parts[1]!);
          if (group.kind !== "group" || group.region !== ctx.principal.region) continue;
          const item = ownPending(group, a, readInvitationAccountProof(readAccountAuthorization, ctx.principal).generation, now());
          if (!item) continue;
          requireValue(ctx.withdrawalId === undefined || ctx.withdrawalId === item.id, 409, "JOIN_REQUEST_ALREADY_DECIDED");
          removePending(group, a.id, now());
          notice(host, group, "conversation.changed", group.id, {});
        }
        return { status: "withdrawn" };
      }));
    }
    const state = store.read();
    const caller = owner(state, ctx.principal);
    const requester = actor(caller, ctx.actorId);
    if (route === "/conversations" && method === "GET") {
      const limit = Number(query.get("limit") ?? 100);
      requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100);
      return actorRooms(state, caller, requester.id)
        .filter(({ host, r }) => host === caller || (r.kind === "group" && r.region === ctx.principal.region))
        .filter(({ r }) => !query.get("after") || r.id > query.get("after")!)
        .sort((a, b) => a.r.id.localeCompare(b.r.id))
        .slice(0, limit)
        .map(({ host, r }) => {
          const view = roomView(host, r, requester);
          if (query.get("includeHidden") !== "true" || requester.id !== caller.human.id) return view;
          // v206 隐藏群恢复读取请求者的个人列表，不跟随房间宿主或群主。
          const row = caller.conversationList?.[r.id];
          return { ...view, list_hidden: row?.hidden ?? false, list_revision: row?.revision ?? 0 };
        });
    }
    if (route === "/conversations" && method === "POST")
      return write(ctx, (o, a) =>
        once(o, a, route, b, () => {
          if (b.kind === "group") {
            requireValue(
              Object.keys(b).every((key) =>
                ["operationId", "kind", "name", "participants"].includes(key) ||
                (joinControl && ["joinVerification", "memberInvitePermission", "allowMemberInvites", "botInvitePermission"].includes(key)),
              ),
              501,
              "UNSUPPORTED_CAPABILITY",
            );
            requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
            const r = createGroup(
              o,
              b.name,
              b.participants,
              new Date(now()).toISOString(),
            );
            r.region = ctx.principal.region;
            if (b.joinVerification !== undefined) setVerification(r, b.joinVerification);
            setMemberInvitePermission(r, b.memberInvitePermission, b.allowMemberInvites, now());
            setBotInvitePermission(r, b.botInvitePermission);
            requireValue(r.name);
            o.rooms.push(r);
            notice(o, r, "membership.changed", r.id, {});
            return roomView(o, r);
          }
          requireValue(
            a.kind === "human" && b.kind === "direct",
            501,
            "GROUPS_NOT_IMPLEMENTED",
          );
          requireValue(
            Array.isArray(b.participants) &&
              b.participants.length === 1 &&
              b.participants[0] === b.sourceId,
          );
          const bot = actor(o, text(b.sourceId));
          requireValue(bot.kind === "bot");
          const existing = o.rooms.find(
            (r) => r.kind === "direct" && r.botId === bot.id,
          );
          if (existing) return roomView(o, existing);
          const date = new Date(now()).toISOString();
          const r: Room = {
            id: randomUUID(),
            name: text(b.name, 160),
            kind: "direct",
            revision: 1,
            archived: false,
            created_at: date,
            updated_at: date,
            response_mode: "all",
            speaking_mode: "auto",
            botId: bot.id,
            messages: [],
            executions: [],
          };
          o.rooms.push(r);
          touchRoom(o, r);
          event(o, `actor:${o.human.id}`, "membership.changed", r.id, {});
          return roomView(o, r);
        }),
      );
    if (parts[0] === "conversations" && parts.length >= 2) {
      const o = roomOwner(state, ctx.principal, requester, parts[1]!);
      const r = room(o, parts[1]!);
      requireRoomAccess(o, r, requester);
      if (
        r.kind === "group" &&
        parts[2] === "invite-links" &&
        method === "POST"
      )
        return writeRoom(ctx, r.id, (o, a, state) => {
          const group = room(o, r.id) as GroupRoom;
          if (memberInvites || (joinControl && parts[3] === "revoke")) inviteIssuer(group, a);
          else inviteManager(group, a);
          inviteBody(
            b,
            parts.length === 3 ? ["operationId"] : ["operationId", "token"],
          );
          if (parts.length === 3) {
            requireValue(group.join_verification !== "closed", 403, "JOIN_DISABLED");
            accountGeneration(ctx.invitationAccountProof, ctx.principal);
            const receipt = once(o, a, route, b, () => ({
              id: createInvitation(
                state,
                group,
                a,
                ctx.principal,
                now(),
                invitationPolicy,
                ctx.invitationAccountProof!,
              ).id,
            }));
            const invite = group.invitations!.find((i) => i.id === receipt.id)!;
            verifyInvitationAccount(
              state,
              o,
              group,
              invite,
              ctx.invitationAccountProof,
            );
            availableInvitation(group, invite, a, now());
            return {
              token: invitationToken(state, invite),
              expiresAt: invite.expiresAt,
              reusable: invite.reusable,
            };
          }
          requireValue(
            parts.length === 4 && parts[3] === "revoke",
            404,
            "NOT_FOUND",
          );
          const digest = tokenHash(b.token);
          const invite = group.invitations?.find((i) => i.tokenHash === digest);
          requireValue(invite, 404, "INVITATION_NOT_FOUND");
          if (invite.inviterId !== a.id) inviteManager(group, a);
          return once(o, a, route, { ...b, token: digest }, () => {
            invite.revokedAt ??= new Date(now()).toISOString();
            if (invite.pending) {
              delete invite.pending;
              notice(o, group, "conversation.changed", group.id, {});
            }
            return { revoked: true };
          });
        });
      if (parts[2] === "join-requests" && parts[4] === "decide" && parts.length === 5 && method === "POST") {
        requireValue(joinControl, 501, "UNSUPPORTED_CAPABILITY");
        return writeRoom(ctx, r.id, (host, a, state) => {
          const group = room(host, r.id);
          requireValue(group.kind === "group", 404, "CONVERSATION_NOT_FOUND");
          inviteManager(group, a);
          const receipt = once(host, a, route, b, () => {
            const result = decideJoin(state, host, group, a, parts[3]!, b, readAccountAuthorization, now());
            if (result.approve) {
              admit(state, host, group, result.link, result.target, result.item.ownerKey);
              return { status: "approved", actorId: result.target.id, revision: groupMember(group, result.target.id).accessRevision };
            }
            notice(host, group, "conversation.changed", group.id, {});
            return { status: "rejected" };
          });
          if (!receipt.actorId) return { status: "rejected" };
          const admitted = groupMember(group, receipt.actorId);
          requireValue(admitted.state === "joined" && admitted.accessRevision === receipt.revision,
            409, "JOIN_REQUEST_ALREADY_DECIDED");
          return { status: "approved", room: { id: group.id } };
        });
      }
      if (parts.length === 3 && parts[2] === "dissolve" && method === "POST") {
        requireValue(r.kind === "group", 404, "CONVERSATION_NOT_FOUND");
        return writeRoom(ctx, r.id, (o, a, state) => {
          const group = room(o, r.id) as GroupRoom;
          validateDissolutionRequest(group, a, b);
          return once(o, a, route, b, () => {
            const result = dissolveGroup(
              group,
              a,
              b,
              new Date(now()).toISOString(),
            );
            groupRounds(state).cancel(o, group);
            plans(state).maintain(o, group);
            notice(o, group, "conversation.updated", group.id, result);
            if (b.hideFromList === true) {
              // 群主可能来自其他账户，隐藏仅作用于其本人，不能跟随群事件广播。
              const caller = owner(state, ctx.principal);
              requireValue(caller.human.id === a.id, 403, "PERMISSION_DENIED");
              const listState = updatePersonalList(caller, group.id, {
                hidden: true,
                expectedRevision: caller.conversationList?.[group.id]?.revision ?? 0,
              });
              return { ...result, listState };
            }
            return result;
          });
        });
      }
      if (r.kind === "group" && method !== "GET" && parts[2] !== "executions") {
        return writeRoom(ctx, parts[1]!, (o, a, state) => {
          const r = room(o, parts[1]!);
          requireValue(r.kind === "group");
          if (parts[2] === "mentions" && parts[3] === "read" && parts.length === 4 && method === "POST") {
            checkMentionAccess(ctx, o, a);
            return once(o, a, route, b, () => {
              if (markPersonalMentions(r, groupMember(r, a.id), b))
                readChanged(owner(state, ctx.principal), a.id, r.id);
              return {};
            });
          }
          if (parts[2] !== "read") requireNotDissolved(r);
          requireRoomAccess(o, r, a, parts.length !== 2 && parts[2] !== "read");
          if (parts[2] === "messages" && parts.length === 5 && parts[4] === "lock" && method === "PATCH") {
            authorizeTopicLock(r, a);
            const target = r.messages.find(message => message.id === parts[3]);
            requireValue(target, 404, "MESSAGE_NOT_FOUND");
            const apply = () => {
              if (setTopicLock(r, a, target, topicMode, b, now()))
                r.historicalMutationCursor = notice(o, r, "message.updated", target.id, { locked: target.locked === true });
              return { id: target.id, locked: target.locked === true };
            };
            return b.operationId === undefined ? apply() : once(o, a, route, b, apply);
          }
          if (parts[2] === "messages" && parts.length === 4 && method === "PATCH") {
            const source = editableMessage(r, a, parts[3]!);
            return once(o, a, route, b, () => {
              if (editMessage(source, b, r.chat_mode === "topic")) {
                const rounds = groupRounds(state);
                for (const round of r.rounds)
                  if (!round.cancelled && round.sourceId === source.id)
                    rounds.cancel(o, r, round, { waitForExecutor: true });
                // 分工以旧请求为依据。只停止该请求对应的未结束计划，保留原卡片和已交付内容。
                for (const plan of planRows(r))
                  if (plan.source_message_id === source.id && planOpen(plan))
                    plans(state).stop(o, r, plan);
                r.historicalMutationCursor = notice(o, r, "message.updated", source.id, {
                  revision: source.revision, threadRootId: source.threadRootId,
                });
              }
              return { id: source.id, revision: source.revision ?? 1 };
            });
          }
          // 幂等重放仍须满足当前角色，降权不保留旧管理权。
          if (parts.length === 2 && method === "PATCH") {
            requireGroupManager(r, a, b.allowMentionAllBots !== undefined);
            if (b.project !== undefined) {
              requireValue(groupProject, 501, "UNSUPPORTED_CAPABILITY");
              checkRoomAccounts(ctx, o);
            }
          }
          if (
            parts[2] === "members" &&
            !["leave", "invite"].includes(String(b.action))
          )
            requireGroupManager(r, a, b.action === "role");
          if (parts[2] === "plans") {
            if (parts.length === 3)
              requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
            else authorizePlan(r, a, getPlan(r, parts[3]!));
          }
          const inviteTarget =
            parts[2] === "members" && b.action === "invite"
              ? ownedActor(owner(state, ctx.principal), text(b.actorId))
              : undefined;
          if (inviteTarget) {
            if (a.kind !== "human") requireGroupManager(r, a);
            requireValue(
              inviteTarget.kind === "bot" && !inviteTarget.disabled,
              403,
              "MEMBER_UNAVAILABLE",
            );
            const account = owner(state, ctx.principal);
            requireValue(
              r.members.find((m) => m.actorId === inviteTarget.id)?.state !==
                "banned",
              403,
              "MEMBER_BANNED",
            );
            requireValue(
              r.members.some(
                (m) => m.actorId === account.human.id && m.state === "joined",
              ),
              409,
              "BOT_OWNER_NOT_IN_GROUP",
            );
            requireBotInvitePermission(r, account);
            if (account !== o)
              guestAuthorization.capture(state, o, r, account.human.id);
          }
          const profileMember =
            parts.length === 3 && parts[2] === "nickname" && method === "POST"
              ? authorizeMemberProfile(state, o, r, caller, b)
              : undefined;
          const transferTarget =
            parts.length === 3 && parts[2] === "transfer" && method === "POST"
              ? ownershipTarget(state, o, r, a, b)
              : undefined;
          return once(o, a, route, b, () => {
            if (transferTarget) {
              const result = transferOwnership(
                r,
                a,
                transferTarget,
                ctx.principal.region,
                readAccountAuthorization,
                new Date(now()).toISOString(),
              );
              groupRounds(state).maintain(o, r);
              plans(state).maintain(o, r);
              notice(o, r, "conversation.updated", r.id, result);
              return result;
            }
            if (profileMember) {
              if (
                updateMemberProfile(
                  r,
                  profileMember,
                  b,
                  media
                    ? (url) => media.assertAvatar(ctx.principal, url)
                    : undefined,
                )
              )
                notice(o, r, "membership.changed", profileMember.actorId, {});
              return members(o, r, state, caller).find(
                (m) => m.id === profileMember.actorId,
              );
            }
            if (
              parts[2] === "messages" &&
              parts.length === 5 &&
              parts[4] === "reactions" &&
              method === "POST"
            ) {
              const target = r.messages.find((m) => m.id === parts[3]);
              requireValue(target && !target.deleted, 404, "MESSAGE_NOT_FOUND");
              requireValue(
                target.origin !== "system",
                400,
                "INVALID_REACTION_TARGET",
              );
              if (setReaction(target, a.id, b))
                notice(o, r, "reaction.changed", target.id, {
                  emoji: b.emoji,
                  present: b.present,
                });
              return {};
            }
            if (parts[2] === "plans" && method === "POST") {
              if (parts.length === 3) {
                requireValue(r.chat_mode !== "topic", 409, "PLAN_UNAVAILABLE");
                const plan = plans(state).create(o, r, a, b);
                const round = r.rounds.find(
                  (round) => round.sourceId === plan.source_message_id,
                );
                if (round) groupRounds(state).cancel(o, r, round);
                return publicPlan(plan, r);
              }
              const plan = getPlan(r, parts[3]!);
              if (parts.length === 4)
                return publicPlan(plans(state).act(o, r, a, plan, b, caller), r);
              if (parts.length === 5 && parts[4] === "messages") {
                requireValue(r.chat_mode !== "topic", 409, "PLAN_UNAVAILABLE");
                requireValue(
                  Object.keys(b).every((key) =>
                    [
                      "operationId",
                      "content",
                      "mentions",
                      "deferExecution",
                    ].includes(key),
                  ),
                  501,
                  "UNSUPPORTED_CAPABILITY",
                );
                requireValue(
                  b.mentions === undefined ||
                    (Array.isArray(b.mentions) && b.mentions.length === 0),
                );
                requireValue(
                  b.deferExecution === undefined || b.deferExecution === false,
                );
                return publicMessage(
                  plans(state).addNote(
                    o,
                    r,
                    a,
                    plan,
                    content(b.content, ctx, r.id),
                  ),
                  a.id,
                );
              }
            }
            if (
              parts[2] === "read" &&
              parts.length === 3 &&
              method === "POST"
            ) {
              requireValue(
                Object.keys(b).every((key) =>
                  [
                    "operationId",
                    "readSeq",
                    "notificationMode",
                    "threadRootId",
                    "following",
                  ].includes(key),
                ),
                501,
                "UNSUPPORTED_CAPABILITY",
              );
              if (b.threadRootId !== undefined) {
                requireValue(b.notificationMode === undefined);
                const root = text(b.threadRootId);
                const previous = r.threadReads?.[a.id]?.[root]?.readSeq ?? "0";
                const read = writeThreadRead(r, a.id, b);
                if (listeners.size) activeWrite!.events.receipts = receiptAdvances(touchOwner(o), r, a.id, root, previous, read.readSeq);
                readChanged(owner(state, ctx.principal), a.id, r.id);
                return read;
              }
              requireValue(b.following === undefined);
              requireValue(
                typeof b.readSeq === "string" &&
                  /^\d{1,16}$/.test(b.readSeq) &&
                  BigInt(b.readSeq) <= BigInt(o.seq),
              );
              requireValue(
                Object.keys(b).every((key) =>
                  ["operationId", "readSeq", "notificationMode"].includes(key),
                ),
                501,
                "UNSUPPORTED_CAPABILITY",
              );
              if (b.notificationMode !== undefined) {
                requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
                const mode = b.notificationMode;
                requireValue(mode === "all" || mode === "mentions" || mode === "none");
                groupMember(r, a.id).notificationMode = mode;
              }
              const previous = r.reads[a.id] ?? "0";
              if (BigInt(b.readSeq) > BigInt(previous)) {
                r.reads[a.id] = b.readSeq;
                if (listeners.size) activeWrite!.events.receipts = receiptAdvances(touchOwner(o), r, a.id, null, previous, b.readSeq);
              }
              readChanged(owner(state, ctx.principal), a.id, r.id);
              return { readSeq: r.reads[a.id] ?? "0" };
            }
            if (parts.length === 2 && method === "PATCH") {
              const {
                joinVerification, memberInvitePermission, allowMemberInvites, botInvitePermission, avatar, project, chatMode, topicPostPermission,
                slowmodeSeconds, topicPostSlowmodeSeconds, botReplyInThread, allowMemberMentionAll, allowMentionAllBots, ...patch
              } = b;
              if (joinVerification !== undefined || settingInvitePermission)
                requireValue(joinControl, 501, "UNSUPPORTED_CAPABILITY");
              if (joinVerification !== undefined) setVerification(r, joinVerification);
              setMemberInvitePermission(r, memberInvitePermission, allowMemberInvites, now());
              setBotInvitePermission(r, botInvitePermission);
              updateGroup(
                o,
                r,
                a,
                patch,
                (id) => memberIdentity(state, o, r, id).actor,
              );
              if (project === null) delete r.project;
              else if (project !== undefined) {
                requireValue(validGroupRepository(project), 400, "INVALID_REPOSITORY");
                r.project = project;
              }
              const changingMentions = allowMemberMentionAll !== undefined || allowMentionAllBots !== undefined;
              if (changingMentions) changeMentionPolicy(r, a, mentionAudiences, allowMemberMentionAll, allowMentionAllBots);
              if (botReplyInThread !== undefined) {
                requireValue(a.kind === "human", 403, "ADMIN_REQUIRED");
                requireValue(botReplyInThreadEnabled || (r.bot_reply_in_thread && botReplyInThread === false),
                  501, "UNSUPPORTED_CAPABILITY");
                requireValue(typeof botReplyInThread === "boolean");
                r.bot_reply_in_thread = botReplyInThread;
              }
              const changingSlowmode = slowmodeSeconds !== undefined || topicPostSlowmodeSeconds !== undefined;
              if (changingSlowmode) changeSlowmode(r, a, slowmode, slowmodeSeconds, topicPostSlowmodeSeconds);
              const card = changeTopicMode(r, a, topicMode, chatMode, topicPostPermission);
              if (card) {
                const event = append(o, r, a, [card], new Date(now()).toISOString(), { system: true });
                r.chat_mode_changed_seq = event.seq;
              }
              if (avatar !== undefined) {
                requireValue(features.groupAvatar && media, 501, "UNSUPPORTED_CAPABILITY");
                requireValue(avatar === null || validGroupAvatar(avatar), 400, "INVALID_AVATAR");
                if (avatar !== null) media.assertAvatar(ctx.principal, avatar);
                r.avatar = avatar;
              }
              if (r.archived) {
                groupRounds(state).cancel(o, r);
                plans(state).maintain(o, r);
              }
              const changedSettings = changingSlowmode || changingMentions || botReplyInThread !== undefined ||
                chatMode !== undefined || topicPostPermission !== undefined;
              notice(o, r, changedSettings ? "conversation.updated" : "conversation.changed", r.id, {});
              return roomView(o, r);
            }
            if (
              parts[2] === "bot-access" &&
              parts.length === 3 &&
              method === "POST"
            ) {
              const identity = memberIdentity(state, o, r, text(b.actorId));
              const changed = changeGuestAccess(identity.owner, r, a, b);
              groupRounds(state).maintain(o, r);
              plans(state).maintain(o, r);
              notice(o, r, "membership.changed", changed.actorId, {});
              return members(o, r, state, caller).find(
                (m) => m.id === changed.actorId,
              );
            }
            if (
              parts[2] === "members" &&
              parts.length === 3 &&
              method === "POST"
            ) {
              const identity = inviteTarget
                ? { actor: inviteTarget, owner: owner(state, ctx.principal) }
                : memberIdentity(state, o, r, text(b.actorId));
              const target = identity.actor;
              const joined = new Set(roomMemberIds(o, r));
              const changed = changeGroupMember(
                o,
                r,
                a,
                b,
                target,
                identity.owner,
                identity.owner === o ? undefined : keyOf(ctx.principal),
              );
              finishMembershipChange(
                state, o, r, changed.actorId,
                target.kind === "human" && changed.state !== "joined" ? joined : undefined,
              );
              return members(o, r, state, caller).find(
                (m) => m.id === changed.actorId,
              );
            }
            if (
              parts[2] === "messages" &&
              parts.length === 3 &&
              method === "POST"
            ) {
              requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
              requireValue(
                Object.keys(b).every((key) =>
                  [
                    "operationId",
                    "content",
                    "mentions",
                    "deferExecution",
                    "threadRootId",
                    ...(acceptIndependent || r.chat_mode === "topic" ? ["independentReplies", "replyToId"] : []),
                    ...(topicMode || r.chat_mode === "topic" ? ["title"] : []),
                    ...(mentionAudiences || features.groupMentionAudiences === "accept" ? ["mentionAudience"] : []),
                    ...(personalHistory ? ["namedMentions"] : []),
                  ].includes(key),
                ),
                501,
                "UNSUPPORTED_CAPABILITY",
              );
              requireValue(
                b.deferExecution === undefined ||
                  typeof b.deferExecution === "boolean",
              );
              requireValue(b.independentReplies === undefined || typeof b.independentReplies === "boolean");
              const independent = b.independentReplies === true || r.chat_mode === "topic";
              const { mentions, mentionAudience } = resolveMentions(
                r, a, b.mentions, b.mentionAudience, id => memberIdentity(state, o, r, id).actor,
              );
              const named = namedBroadcastRecipients(r, mentionAudience, b.mentions, b.namedMentions);
              const rootId =
                b.threadRootId === undefined
                  ? null
                  : replyRoot(r, b.threadRootId).id;
              // v206 普通消息不加入分工。显式安排仍由原延期、建计划与取消流程处理。
              if (rootId || independent) requireValue(b.deferExecution !== true);
              const blocks = content(b.content, ctx, r.id, rootId);
              allowTopicPost(r, a, rootId, blocks);
              const title = b.title === undefined ? undefined : topicTitle(b.title, !rootId && r.chat_mode === "topic");
              if (b.replyToId !== undefined)
                validateThreadReply(r, blocks, rootId, b.replyToId);
              if (isThreadShare(blocks, rootId, mentions, a.id)) {
                requireValue(!mentionAudience, 400, "SHARE_UNAVAILABLE");
                const sourceId = readBotGroupThreadShareCard({
                  content: blocks,
                })!.messageId;
                const existing = r.messages.find(
                  (message) =>
                    message.authorId === a.id &&
                    readBotGroupThreadShareCard(message)?.messageId ===
                      sourceId,
                );
                if (existing) return publicMessage(existing, a.id, r);
                const shared = append(
                  o,
                  r,
                  a,
                  blocks,
                  new Date(now()).toISOString(),
                );
                shared.mentions = [a.id];
                return publicMessage(shared, a.id, r);
              }
              const requesterAuthorization =
                a.id === o.human.id
                  ? undefined
                  : guestAuthorization.capture(state, o, r, a.id);
              const open =
                singleSpeaker && !rootId && !independent
                  ? planRows(r).find(planOpen)
                  : undefined;
              const unaddressed =
                !mentionAudience && mentions.length === 0 && r.response_mode === "all";
              const managesOpen =
                open &&
                (open.creator_id === a.id ||
                  ["owner", "admin"].includes(groupMember(r, a.id).role));
              if (
                open &&
                managesOpen &&
                unaddressed &&
                (open.status === "running" ||
                  (open.kind === "work" && open.status === "waiting"))
              ) {
                return publicMessage(
                  plans(state).addNote(o, r, a, open, blocks),
                  a.id,
                );
              }
              const addressed = mentions.some((id) => {
                if (
                  !r.members.some(
                    (m) => m.actorId === id && m.state === "joined",
                  )
                )
                  return false;
                const bot = memberIdentity(state, o, r, String(id)).actor;
                return (
                  bot.kind === "bot" &&
                  !bot.disabled &&
                  Boolean(bot.homeDeviceId)
                );
              });
              if (
                managesOpen &&
                open?.kind === "talk" &&
                open.status === "waiting" &&
                (unaddressed || addressed)
              )
                plans(state).stop(o, r, open);
              const m = append(o, r, a, blocks, new Date(now()).toISOString(), {
                threadRootId: rootId,
              });
              if (title) m.title = title;
              m.mentions = mentions;
              if (mentionAudience) m.mentionAudience = mentionAudience;
              if (named?.length) m.namedMentions = named;
              // 延期轮次目前只有消息事件，订阅要记住首次到期时间。
              if (b.deferExecution) activeWrite!.events.workChanged = true;
              groupRounds(state).start(
                o,
                r,
                m,
                m.mentions,
                b.deferExecution === true,
                { requesterAuthorization, independent },
              );
              return publicMessage(m, a.id);
            }
            if (
              parts[2] === "messages" &&
              parts.length === 5 &&
              method === "POST"
            ) {
              const source = r.messages.find((m) => m.id === parts[3]);
              requireValue(source, 404, "MESSAGE_NOT_FOUND");
              requireValue(
                source.authorId === a.id && a.kind === "human",
                403,
                "PERMISSION_DENIED",
              );
              if (parts[4] === "continue") {
                if (source.threadRootId) replyRoot(r, source.threadRootId);
                requireValue(!source.locked, 409, "TOPIC_LOCKED");
                requireValue(
                  source.origin === "user",
                  400,
                  "INVALID_EXECUTION_TRIGGER",
                );
                requireValue(
                  a.id === o.human.id ||
                    r.rounds
                      .filter((round) => round.sourceId === source.id)
                      .at(-1)
                      ?.botIds.every(
                        (id) =>
                          memberIdentity(state, o, r, id).owner.human.id ===
                          a.id,
                      ),
                  403,
                  "GUEST_ACCESS_DENIED",
                );
                requireValue(
                  source.threadRootId || !planRows(r).some(planOpen),
                  409,
                  "PLAN_OPEN",
                );
                groupRounds(state).resume(
                  o,
                  r,
                  source,
                  a.id === o.human.id
                    ? undefined
                    : guestAuthorization.capture(state, o, r, a.id),
                );
                return { id: source.id };
              }
              if (parts[4] === "cancel-planning") {
                const round = r.rounds
                  .filter((item) => item.sourceId === source.id)
                  .at(-1);
                if (round) groupRounds(state).cancel(o, r, round);
                const proposal = planRows(r).find(
                  (plan) =>
                    plan.source_message_id === source.id &&
                    plan.status === "proposed",
                );
                if (proposal) plans(state).stop(o, r, proposal, "dismissed");
                return { id: source.id };
              }
            }
            requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
          });
        });
      }
      if (method === "GET") {
        if (parts[2] === "snapshot" && parts.length === 3)
          return {
            room: roomView(o, r, requester),
            members: members(o, r, state, caller),
            messages: page(
              r,
              new URLSearchParams({ all: "true" }),
              requester.id,
            ),
            cursor: String(o.seq),
            ...(r.kind === "group" && r.historicalMutationCursor
              ? { historicalMutationCursor: r.historicalMutationCursor } : {}),
            reads: r.kind === "group" ? threadReadStates(r, requester.id)
              : requester.id === o.human.id && r.ownerReadSeq
                ? [{ thread_key: "main", read_seq: r.ownerReadSeq }] : [],
            ...(r.kind === "group" && requester.kind === "human" ? { othersRead: otherReads(r, requester.id) } : {}),
            ...(r.kind === "group" && personalHistory ? mentionSnapshot(r, groupMember(r, requester.id)) : {}),
          };
        if (parts[2] === "messages" && parts.length === 5 && parts[4] === "readers") {
          requireValue(r.kind === "group", 400, "NOT_A_GROUP");
          return messageReaders(r, requester, parts[3]!);
        }
        if (parts[2] === "members" && parts.length === 3)
          return members(o, r, state, caller);
        if (parts[2] === "plans" && parts.length === 3 && r.kind === "group") {
          const ids = query.get("ids")?.split(",");
          requireValue(
            !ids ||
              (ids.length <= 100 &&
                ids.every((id) => /^[a-f\d-]{36}$/i.test(id))),
          );
          return planRows(r)
            .filter((plan) => !ids || ids.includes(plan.id))
            .map((plan) => publicPlan(plan, r));
        }
        if (
          parts[2] === "messages" &&
          parts.length === 5 &&
          parts[4] === "reactions"
        ) {
          requireValue(r.kind === "group", 400, "NOT_A_GROUP");
          const target = r.messages.find((m) => m.id === parts[3]);
          requireValue(target && !target.deleted, 404, "MESSAGE_NOT_FOUND");
          return reactorPage(target, query);
        }
        if (parts[2] === "messages" && parts.length <= 4) {
          if (parts[3]) {
            const m = r.messages.find((m) => m.id === parts[3]);
            requireValue(m, 404, "MESSAGE_NOT_FOUND");
            return publicMessage(m, requester.id, r);
          }
          return page(r, query, requester.id);
        }
        if (parts[2] === "executions" || parts[2] === "execution-failures") {
          // v206 双端按显示中的消息分批查询。旧版不传 sourceIds 时仍读取本会话全部失败。
          const failures = parts[2] === "execution-failures";
          const batches = failures ? query.getAll("sourceIds") : [];
          const sources = batches.length ? new Set(batches.flatMap(batch => batch.split(","))) : undefined;
          const plans = new Map(r.kind === "group"
            ? planRows(r).filter((p) => p.omittedTalkTurns).map((p) => [p.id, p]) : []);
          return r.executions
            .filter(e => !failures || (e.status === "failed" && (!sources || sources.has(e.source_message_id))))
            .map((e) => publicExecution(e, e.plan_id ? plans.get(e.plan_id) : undefined));
        }
      }
      if (parts[2] === "read" && parts.length === 3 && method === "POST")
        return writeRoom(ctx, parts[1]!, (o, a) => {
          const r = room(o, parts[1]!);
          requireValue(r.kind === "direct" && a.id === o.human.id, 403, "PERMISSION_DENIED");
          requireValue(Object.keys(b).every(key => key === "operationId" || key === "readSeq"),
            501, "UNSUPPORTED_CAPABILITY");
          const seq = b.readSeq;
          requireValue(typeof seq === "string" && /^\d{1,16}$/.test(seq) &&
            (seq === "0" || r.messages.some(m => m.seq === seq)));
          return once(o, a, route, b, () => {
            if (BigInt(seq) > BigInt(r.ownerReadSeq ?? "0")) {
              r.ownerReadSeq = seq;
              readChanged(o, a.id, r.id);
            }
            return { readSeq: r.ownerReadSeq ?? "0" };
          });
        });
      if (parts[2] === "import" && parts.length === 3 && method === "POST")
        return writeRoom(ctx, parts[1]!, (o, a, state) => {
          const r = room(o, parts[1]!);
          requireValue(
            r.kind === "direct",
            501,
            "GROUP_IMPORT_NOT_IMPLEMENTED",
          );
          home(actor(o, r.botId), ctx.principal);
          requireValue(a.id === o.human.id);
          return once(o, a, route, b, () => {
            requireValue(Array.isArray(b.messages) && b.messages.length <= 100);
            let imported = 0;
            for (const value of b.messages) {
              const m = object(value);
              const source = text(m.sourceId, 200);
              const author = actor(o, text(m.authorId));
              requireValue(
                [r.botId, o.human.id].includes(author.id),
                403,
                "PERMISSION_DENIED",
              );
              const date = text(m.createdAt, 40);
              requireValue(Number.isFinite(Date.parse(date)));
              const blocks = content(m.content, ctx, r.id);
              const previous = r.messages.find((v) => v.sourceId === source);
              if (previous) {
                requireValue(
                  previous.authorId === author.id &&
                    previous.createdAt === date &&
                    canonical(previous.content) === canonical(blocks),
                  409,
                  "OPERATION_CONFLICT",
                );
                continue;
              }
              append(o, r, author, blocks, date, { sourceId: source });
              imported++;
            }
            return { imported };
          });
        });
      if (parts[2] === "messages" && parts.length === 3 && method === "POST")
        return writeRoom(ctx, parts[1]!, (o, a, state) => {
          const r = room(o, parts[1]!);
          requireValue(r.kind === "direct");
          requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
          const bot = actor(o, r.botId);
          requireValue(bot.homeDeviceId, 409, "HOME_REQUIRED");
          return once(o, a, route, b, () => {
            requireValue(
              Object.keys(b).every((k) =>
                // v206 桌面直聊显式传 false，手机省略。直聊仍不接受延期或群分工。
                ["operationId", "content", "mentions"].includes(k) ||
                (k === "deferExecution" && b.deferExecution === false),
              ),
              501,
              "UNSUPPORTED_CAPABILITY",
            );
            const mentions = b.mentions;
            requireValue(
              mentions === undefined ||
                (Array.isArray(mentions) &&
                  mentions.every((id) => [r.botId, o.human.id].includes(id))),
            );
            const m = append(
              o,
              r,
              a,
              content(b.content, ctx, r.id),
              new Date(now()).toISOString(),
            );
            const date = new Date(now()).toISOString();
            const e: Execution = {
              id: randomUUID(),
              conversation_id: r.id,
              source_message_id: m.id,
              bot_id: r.botId,
              requester_id: a.id,
              context_seq: m.seq,
              epoch: 0,
              status: "queued",
              access_mode: "owner",
              access_revision: 1,
              leaseUntil: 0,
              created_at: date,
              updated_at: date,
            };
            r.executions.push(e);
            notice(o, r, "execution.changed", e.id, {
              status: "queued",
              botId: r.botId,
            });
            return publicMessage(m, a.id);
          });
        });
      if (parts[2] === "executions" && parts[3] && method === "POST")
        return writeRoom(ctx, parts[1]!, (o, a, state) => {
          const r = room(o, parts[1]!);
          requireRoomAccess(o, r, a);
          requireNotDissolved(r);
          const e = r.executions.find((e) => e.id === parts[3]);
          requireValue(e, 404, "EXECUTION_NOT_FOUND");
          if (parts[4] === "control" && parts.length === 5) {
            const manager =
              r.kind === "group" &&
              ["owner", "admin"].includes(groupMember(r, a.id).role);
            requireValue(
              manager ||
                a.kind === "human" ||
                (r.kind === "group" && a.id === e.bot_id),
              403,
              "PERMISSION_DENIED",
            );
            // v206 按执行代次逐个停止本人 BOT。兼容旧版未指定代次的整轮停止。
            const controlsRound = !query.has("runEpoch") && (manager || a.id === e.requester_id);
            requireValue(
              controlsRound ||
                (r.kind === "group"
                  ? a.id === memberIdentity(state, o, r, e.bot_id).owner.human.id
                  : a.id === o.human.id) ||
                a.id === e.bot_id,
              403,
              "PERMISSION_DENIED",
            );
            requireValue(b.action === "stop");
            const epochs = query.getAll("runEpoch");
            const [runEpoch] = epochs;
            requireValue(epochs.length <= 1 && (runEpoch === undefined ||
              (/^\d+$/.test(runEpoch) && Number.isSafeInteger(Number(runEpoch)))));
            const intent = runEpoch === undefined ? b : { ...b, runEpoch };
            return once(o, a, route, intent, () => {
              if (["queued", "running"].includes(e.status)) {
                // v206 botGroupStopRunEpoch：排队时预指下一次领取，旧客户端不带代次。
                const target = e.status === "queued" ? e.epoch + 1 : e.epoch;
                requireValue(runEpoch === undefined || Number(runEpoch) === target, 409, "STALE_EXECUTION");
                if (r.kind === "group") {
                  if (e.plan_id) {
                    if (controlsRound)
                      plans(state).stop(o, r, getPlan(r, e.plan_id));
                    else plans(state).stopStep(o, r, e);
                    return { id: e.id, status: executionStatus(e) };
                  }
                  if (controlsRound)
                    groupRounds(state).cancel(
                      o,
                      r,
                      r.rounds.find((item) => item.id === e.roundId),
                      { waitForExecutor: true },
                    );
                  else groupRounds(state).stopBot(o, r, e);
                  return { id: e.id, status: executionStatus(e) };
                }
                requestExecutionStop(e);
                e.updated_at = new Date(now()).toISOString();
                notice(o, r, "execution.changed", e.id, {
                  status: executionStatus(e),
                  botId: e.bot_id,
                });
              }
              return { id: e.id, status: executionStatus(e) };
            });
          }
          assertExecutionReporter(ctx, state, o, r, a, e, parts.length === 4);
          const update = () => {
            assertExecutionUpdate(ctx, state, r, e, b);
            if (b.action === "heartbeat") e.leaseUntil = now() + 60000;
            else {
              delete e.stopRequested;
              e.status =
                b.action === "complete"
                  ? "completed"
                  : b.action === "cancel"
                    ? "cancelled"
                    : "failed";
              if (r.kind === "group") {
                const member = groupMember(r, e.bot_id);
                requireValue(
                  member.state === "joined" &&
                    member.accessRevision === e.access_revision &&
                    !r.archived,
                  409,
                  "STALE_EXECUTOR",
                );
                requireValue(
                  b.continueDiscussion === undefined ||
                    typeof b.continueDiscussion === "boolean",
                );
                const delivered =
                  b.action === "complete" && b.content !== undefined;
                const threadRootId = executionTarget(r, e);
                const reply = delivered
                  ? append(
                      o,
                      r,
                      a,
                      content(b.content, ctx, r.id, threadRootId),
                      new Date(now()).toISOString(),
                      { threadRootId },
                    )
                  : undefined;
                if (reply) e.output_message_id = reply.id;
                if (e.plan_id) plans(state).finish(o, r, e, reply?.id);
                else
                  groupRounds(state).finish(
                    o,
                    r,
                    e,
                    delivered,
                    b.continueDiscussion === true,
                  );
              }
              if (e.status === "failed") e.failure_code = readBotGroupRuntimeFailureDetail(b.detail) ?? "RUNTIME_ERROR";
              notice(o, r, "execution.changed", e.id, {
                status: executionStatus(e),
                botId: e.bot_id,
              });
            }
            e.updated_at = new Date(now()).toISOString();
            return resultForExecution(e);
          };
          text(b.operationId, 240);
          const result =
            b.action === "heartbeat" ? update() : once(o, a, route, b, update);
          return { ...result, status: executionStatus(result) };
        });
    }
    requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
  }
  function candidates(rooms: ReturnType<typeof actorRooms>, a: Actor, b: Record<string, unknown>) {
    return rooms
      .filter(({ r }) => r.kind === "group" || b.directRoomVersion === 1)
      .flatMap(({ host, r }) =>
        r.executions
          .filter(
            (e) =>
              e.bot_id === a.id &&
              (e.status === "queued" || e.status === "running") &&
              (!e.plan_id || b.planVersion === 1) &&
              (!e.trigger ||
                b.memberJoinedVersion === 1 ||
                e.status !== "queued"),
          )
          .map((e, position) => ({
            host,
            r,
            e,
            position,
            lane: executionLane(r, e),
          })),
      )
      .sort(
        (left, right) =>
          left.e.created_at.localeCompare(right.e.created_at) ||
          (left.r.id === right.r.id
            ? left.position - right.position
            : Number(
                BigInt(left.e.context_seq) - BigInt(right.e.context_seq),
              )) ||
          left.e.id.localeCompare(right.e.id),
      );
  }
  function findQueued(
    state: State,
    all: ReturnType<typeof candidates>,
    executionId?: unknown,
    pendingIds?: ReadonlySet<string>,
  ) {
    return all.find(
      ({ host, r, e, lane }, index) =>
        e.status === "queued" &&
        (!executionId || e.id === executionId) &&
        (!pendingIds || pendingIds.has(e.id)) &&
        !all.some(
          (item, earlier) =>
            item.r.id === r.id &&
            item.lane === lane &&
            (item.e.status === "running" ||
              (item.e.status === "queued" && earlier < index)),
        ) &&
        (r.kind === "direct" ||
          ((e.plan_id
            ? plans(state).canClaim(r, e)
            : groupRounds(state).canClaim(host, r, e)) &&
            guestAuthorization.executionCurrent(state, host, r, e))),
    );
  }
  function workTargets(ctx: Context, body: unknown) {
    const b = object(body);
    requireValue(Object.keys(b).every(key => key === "botIds" || key === "deviceName"));
    if (b.deviceName !== undefined) text(b.deviceName, 160);
    requireValue(Array.isArray(b.botIds) && b.botIds.length > 0 && b.botIds.length <= 128);
    const ids = b.botIds.map(id => text(id));
    requireValue(ids.every(id => id.trim().length > 0));
    requireValue(new Set(ids).size === ids.length);
    const state = store.accessView?.() ?? store.read();
    const account = state.owners[keyOf(ctx.principal)];
    requireValue(!ctx.actorId || ctx.actorId === account?.human.id, 403, "PERMISSION_DENIED");
    const homeBots = new Map(account?.actors.filter(a =>
      !a.disabled && a.homeDeviceId === ctx.principal.deviceId,
    ).map(a => [a.id, a]));
    return { ids, homeBots, fullState: store.accessView ? undefined : state };
  }
  const workVersions = { directRoomVersion: 1, planVersion: 1, memberJoinedVersion: 1 };
  // 只给出领取提示。延期排程、过期回收和实际租约都留在 claim 事务内。
  function pendingWorkId(
    state: State,
    rooms: ReturnType<typeof actorRooms>,
    a: Actor,
    pendingIds?: ReadonlySet<string>,
  ) {
    const rounds = groupRounds(state);
    for (const { host, r } of rooms) {
      if (r.kind !== "group" || r.archived || r.dissolved_at) continue;
      const round = rounds.deferredWork(host, r, a.id, pendingIds);
      if (round) return deferredWorkId(round, a.id);
    }
    const all = candidates(rooms, a, workVersions).filter(({host, r, e}) =>
      r.kind === "direct" || (!r.archived && !r.dissolved_at &&
        guestAuthorization.executionCurrent(state, host, r, e)),
    );
    const at = now();
    for (const { e } of all) {
      if (e.status !== "running" || e.leaseUntil > at) continue;
      const id = expiredWorkId(e);
      if (!pendingIds || (!e.stopRequested && pendingIds.has(id))) return id;
    }
    // 领取会先回收过期租约。已停止的旧执行不能触发提示，也不能挡住后续工作。
    const active = all.filter(({ e }) => e.status !== "running" || e.leaseUntil > at);
    return findQueued(state, active, undefined, pendingIds)?.e.id;
  }
  function claimExecution(
    ctx: Context,
    a: Actor,
    route: string,
    b: Record<string, unknown>,
  ): unknown {
    home(a, ctx.principal);
    requireValue(
      b.directRoomVersion === 1 || b.accessPolicyVersion === 1,
      501,
      "DIRECT_ROOM_VERSION_REQUIRED",
    );
    text(b.executorId);
    requireValue(
      b.memberJoinedVersion === undefined || b.memberJoinedVersion === 1,
    );
    const operation = text(b.operationId, 240);
    const receiptKey = hash(`${a.id}\0${route}\0${operation}`);
    if (store.mayHaveWork && !store.mayHaveWork(keyOf(ctx.principal), a.id, receiptKey))
      return { execution: null };
    const state = store.read();
    const o = owner(state, ctx.principal);
    const rooms = actorRooms(state, o, a.id);
    const all = candidates(rooms, a, b);
    const maintenance =
      rooms.some(
        ({ host, r }) =>
          r.kind === "group" &&
          (groupRounds(state).needsMaintenance(host, r) ||
            plans(state).needsMaintenance(host, r)),
      ) || all.some(({ e }) => e.status === "running" && e.leaseUntil <= now());
    // 空轮询不落盘、不消耗幂等额度；延期到期与租约超时仍进入事务。
    if (!o.receipts[receiptKey] && !maintenance && !findQueued(state, all, b.executionId))
      return { execution: null };
    return write(ctx, (o, a, state) => {
      home(a, ctx.principal);
      requireValue(
        b.directRoomVersion === 1 || b.accessPolicyVersion === 1,
        501,
        "DIRECT_ROOM_VERSION_REQUIRED",
      );
      const executorId = text(b.executorId);
      const cached = o.receipts[receiptKey]?.result as
        { execution?: Execution } | undefined;
      if (cached?.execution) {
        const host = roomOwner(
          state,
          ctx.principal,
          a,
          cached.execution.conversation_id,
        );
        const r = room(host, cached.execution.conversation_id);
        requireRoomAccess(host, r, a);
        requireNotDissolved(r);
        const e = r.executions.find((e) => e.id === cached.execution!.id);
        if (r.kind === "group")
          requireValue(
            e && guestAuthorization.executionCurrent(state, host, r, e),
            409,
            "STALE_EXECUTOR",
          );
      }
      return once(
        o,
        a,
        route,
        b,
        () => {
          const rooms = actorRooms(state, o, a.id);
          for (const { host, r } of rooms)
            if (r.kind === "group") {
              touchRoom(host, r);
              groupRounds(state).maintain(host, r);
              plans(state).maintain(host, r);
            }
          const all = candidates(rooms, a, b);
          for (const { host, r, e } of all)
            if (e.status === "running" && e.leaseUntil <= now()) {
              e.status = e.stopRequested ? "cancelled" : "failed";
              e.updated_at = new Date(now()).toISOString();
              if (!e.stopRequested) e.failure_code = "RUNTIME_TIMEOUT";
              delete e.stopRequested;
              notice(host, r, "execution.changed", e.id, {
                status: e.status,
                botId: a.id,
              });
            }
          // 外部授权可能跨过暂停边界。在幂等回放和超时回收之后，签发新租约之前复核。
          if (claimsPaused?.()) return { execution: null };
          const found = findQueued(state, all, b.executionId);
          if (!found) return { execution: null };
          const { host, r, e } = found;
          if (
            r.kind === "group" &&
            !e.trigger &&
            (e.plan_id ||
              r.rounds.find((item) => item.id === e.roundId)?.sequential)
          )
            e.context_seq = r.messages.at(-1)?.seq ?? e.context_seq;
          if (r.kind === "group")
            e.attachment_after_seq = attachmentWatermark(r, e);
          e.epoch++;
          e.status = "running";
          e.executorId = executorId;
          e.deviceId = ctx.principal.deviceId;
          e.sessionId = ctx.principal.sessionId;
          e.leaseUntil = now() + 60000;
          e.updated_at = new Date(now()).toISOString();
          notice(host, r, "execution.changed", e.id, {
            status: "running",
            botId: a.id,
          });
          return { execution: publicExecution(e,
            e.plan_id && r.kind === "group" ? getPlan(r, e.plan_id) : undefined,
          ) };
        },
        (result) => result.execution !== null,
      );
    });
  }
  function changes(ctx: Context, scope: string, after: string, resetAhead = false, limit?: number) {
    const roomId = scope.startsWith("conversation:") ? scope.slice(13) : undefined;
    const index = store.changeIndex;
    const state = index && store.accessView ? store.accessView(roomId) : store.read();
    const caller = owner(state, ctx.principal);
    const a = actor(caller, ctx.actorId);
    let o = caller;
    if (scope !== `actor:${caller.human.id}`) {
      requireValue(roomId !== undefined, 403, "PERMISSION_DENIED");
      o = roomOwner(state, ctx.principal, a, roomId, "PERMISSION_DENIED");
      requireRoomAccess(o, room(o, roomId), a);
    }
    requireValue(/^\d{1,16}$/.test(after));
    if (resetAhead) requireValue(BigInt(after) <= BigInt(o.seq), 409, "CURSOR_AHEAD");
    else requireValue(BigInt(after) <= BigInt(o.seq));
    // 已追平时也必须先核对当前成员资格，不能复用上次订阅的权限。
    if (BigInt(after) === BigInt(o.seq)) return { cursor: String(o.seq), changes: [] };
    const key = index && store.ownerKeyForHuman(o.human.id);
    requireValue(!index || key, 500, "INVALID_STORE");
    const first = index && key ? index.first(key) : o.changes[0]?.seq;
    requireValue(
      first === undefined || after === "0" || BigInt(after) >= BigInt(first) - 1n,
      409,
      "RESET_REQUIRED",
      { head: String(o.seq) },
    );
    return {
      cursor: String(o.seq),
      changes: index && key
        ? index.after(key, scope, Number(after), limit)
        : o.changes.filter((c) => c.scope === scope && BigInt(c.seq) > BigInt(after)),
    };
  }
  function changePage(ctx: Context, query: URLSearchParams) {
    requireValue(
      [...query.keys()].every((key) =>
        ["scope", "after", "limit"].includes(key),
      ),
    );
    const scope = text(query.get("scope"));
    const after = query.get("after") ?? "0";
    const limit = Number(query.get("limit") ?? 100);
    requireValue(
      /^\d{1,16}$/.test(after) &&
        Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 100,
    );
    const batch = changes(ctx, scope, after, true, limit + 1);
    const page = batch.changes.slice(0, limit);
    const hasMore = batch.changes.length > page.length;
    return {
      cursor: hasMore ? page.at(-1)!.seq : batch.cursor,
      head: batch.cursor,
      changes: page,
      hasMore,
    };
  }
  function request(
    ctx: Context,
    route: string,
    method: string,
    body: unknown,
    query: URLSearchParams,
  ): unknown {
    const parts = route.split("/").filter(Boolean);
    if (method === "GET" && parts[0] === "conversations" && parts[2] === "join-requests" && parts.length === 3) {
      requireValue(joinControl, 501, "UNSUPPORTED_CAPABILITY");
      const roomId = parts[1]!;
      const state = store.invitationView?.(roomId) ?? store.read();
      const caller = state.owners[keyOf(ctx.principal)];
      requireValue(caller, 404, "CONVERSATION_NOT_FOUND");
      const a = actor(caller, ctx.actorId);
      const group = room(roomOwner(state, ctx.principal, a, roomId), roomId);
      requireValue(group.kind === "group", 404, "CONVERSATION_NOT_FOUND");
      inviteManager(group, a);
      return joinPage(group, query, now());
    }
    if (method === "GET" && parts[0] === "conversations" &&
        parts.length === 3 && (parts[2] === "threads" || parts[2] === "search" || parts[2] === "mentions")) {
      const roomId = parts[1]!;
      const state = store.accessView?.(roomId) ?? store.read();
      const caller = state.owners[keyOf(ctx.principal)];
      requireValue(caller, 404, "CONVERSATION_NOT_FOUND");
      const requester = actor(caller, ctx.actorId);
      const host = roomOwner(state, ctx.principal, requester, roomId);
      const targetRoom = room(host, roomId);
      requireRoomAccess(host, targetRoom, requester);
      const hostKey = store.ownerKeyForHuman(host.human.id);
      requireValue(hostKey, 500, "INVALID_STORE");
      const historyBefore = (before: bigint) =>
        store.threadIndex?.messagesBefore(hostKey, roomId, before) ?? jsonRoomHistory(targetRoom.messages, before);
      if (parts[2] === "search") {
        checkRoomAccounts(ctx, host);
        if (requester.kind === "bot") home(requester, ctx.principal);
        const search = roomSearchQuery(query);
        allowSearch(keyOf(ctx.principal));
        return roomSearchPage(historyBefore(search.before), search).map(message => publicMessage(message, requester.id));
      }
      requireValue(targetRoom.kind === "group", 400, "NOT_A_GROUP");
      const member = groupMember(targetRoom, requester.id);
      if (parts[2] === "mentions") {
        checkMentionAccess(ctx, host, requester);
        const page = mentionQuery(query);
        allowSearch(keyOf(ctx.principal));
        return mentionPage(historyBefore(page.before), member, page, message => publicMessage(message, requester.id));
      }
      const pagination = threadIndexQuery(query);
      allowThreadRead(keyOf(ctx.principal));
      const history = store.threadIndex?.history(hostKey, roomId, requester.id) ??
        jsonThreadHistory(targetRoom, requester.id);
      const topicHistory = targetRoom.chat_mode === "topic"
        ? historyBefore(pagination.cursor ?? BigInt(Number.MAX_SAFE_INTEGER) + 1n) : undefined;
      return threadIndexPage(history, requester.id, pagination, message => publicMessage(message, requester.id), topicHistory,
        personalHistory && member.readMentionSeqs ? new Set(member.readMentionSeqs) : undefined);
    }
    if (route === "/executions/availability" && method === "POST") {
      const { ids, homeBots, fullState } = workTargets(ctx, body);
      const key = keyOf(ctx.principal);
      let state = fullState;
      return { items: ids.map(botId => {
        const bot = homeBots.get(botId);
        // 仅筛掉确定空闲的 BOT，候选仍按当前主力、成员权限、延期与过期租约完整判断。
        if (!bot || store.mayHaveWork?.(key, botId) === false)
          return { botId, enabled: Boolean(bot), pending: false };
        state ??= store.read();
        const account = state.owners[key];
        const pending = account && pendingWorkId(state, actorRooms(state, account, bot.id), bot);
        return { botId, enabled: true, pending: Boolean(pending) };
      }) };
    }
    // 初始化身份只写一次，随后 GET 不落盘。
    if (store.ownerOrder(keyOf(ctx.principal)) === Number.MAX_SAFE_INTEGER) write(ctx, () => null);
    if (store.heartbeat && method === "POST" && parts.length === 4 &&
        parts[0] === "conversations" && parts[2] === "executions" &&
        body && typeof body === "object" && !Array.isArray(body)) {
      const input = object(body);
      if (input.action === "heartbeat")
        return executionHeartbeat(ctx, parts[1]!, parts[3]!, input);
    }
    // 收件箱和会话列表依赖账户明细，身份校验与轮询只取轻量视图。
    const state = route === "/conversation-list-state" || parts[0] === "inbox"
      ? store.read()
      : (store.accessView?.() ?? store.read());
    const o = owner(state, ctx.principal);
    const requester = actor(o, ctx.actorId);
    const b = method === "GET" ? {} : object(body);
    if (route === "/actors" && method === "GET") {
      installationPrincipal(ctx.principal);
      return [o.human, ...o.actors];
    }
    if (parts[0] === "inbox") {
      requireValue(inbox, 404, "INBOX_UNAVAILABLE");
      requireValue(requester.kind === "human", 403, "HUMAN_REQUIRED");
      if (method === "GET" || (method === "POST" && route === "/inbox/card/preview"))
        return inbox.request(state, o, ctx.principal, route, method, b, query, now());
      requireValue(method === "POST", 405, "METHOD_NOT_ALLOWED");
      return write(ctx, (account, human, draft) => {
        const run = () => inbox.request(draft, account, ctx.principal, route, method, b, query, now());
        if (/^\/inbox\/messages\/[^/]+\/(claim|release)$/.test(route)) return run();
        const result = once(account, human, route, b, run);
        if (route === "/inbox/card") {
          const card = account.inbox?.card;
          requireValue(card && card.generation === object(result).generation &&
            card.generation === readAccountAuthorization?.(ctx.principal)?.generation, 409, "CARD_NOT_FOUND");
          return { token: card.token };
        }
        return result;
      });
    }
    if (route === "/me" && method === "GET") {
      installationPrincipal(ctx.principal);
      return {
        actor: o.human,
        deviceId: ctx.principal.deviceId,
        capabilities: {
          companionHome: true,
          companionDeleteDisposition: 1,
          ...(features.companionInstallRetirement ? { companionInstallRetirementVersion: 1 } : {}),
          workAvailabilityVersion: 1,
          directRoomClaim: true,
          conversationListStateVersion: 1,
          // 旧版仅支持个人列表同步。H5 通过此项区分是否可安全打开隐藏群恢复入口。
          groupListRecovery: 1,
          groupStopRunEpoch: 1,
          groupLifecycleVersion: 1,
          groupDissolveHide: 1,
          groupNotificationSettings: 1,
          messageReaders: 1,
          ...(readAccountAuthorization ? { groupOwnerTransferLeave: 1 } : {}),
          groupThreadIndex: 1,
          ...(joinControl ? { groupJoinControl: 1 } : {}),
          ...(memberInvites ? { groupMemberInvites: 1 } : {}),
          ...(botInvites ? { groupBotInvites: 1 } : {}),
          ...(personalHistory && mentionAudiences && features.personalMentionHistory === true
            ? { personalMentionHistory: 1 } : {}),
          ...(joinReadOnly ? { groupJoinControlReadOnly: 1 } : {}),
          // 取消挂起与单发言编排独立协商，不能用讨论能力代替。
          groupCancelPlanning: 1,
          ...(media ? { groupMemberAvatar: 1 } : {}),
          ...(features.groupAvatar && media ? { groupAvatar: 1 } : {}),
          ...(groupProject ? { groupProject: 1, groupProjectGit: 1 } : {}),
          ...(singleSpeaker ? { groupSingleSpeaker: 1 } : {}),
          ...(mentionAudiences ? { groupMentionAudiences: 1, groupMemberMentionAll: 1 } : {}),
          ...(botReplyInThreadEnabled ? { groupBotReplyInThread: 1 } : {}),
          ...(slowmode ? { groupSlowmode: 1 } : {}),
          ...(topicMode ? { groupTopicMode: 1, groupTopicLock: 1 } : {}),
          ...(acceptIndependent && features.independentReplies === true ? { independentReplies: 1 } : {}),
        },
      };
    }
    if (route === "/conversation-list-state" && method === "GET")
      return conversationListPage(o, query);
    if (
      parts.length === 3 &&
      parts[0] === "conversations" &&
      parts[2] === "list-state" &&
      method === "POST"
    ) {
      validateListBody(b);
      return write(ctx, (caller, _acting, state) => {
        const roomId = parts[1]!;
        requireValue(
          hasListMembership(state, keyOf(ctx.principal), roomId, store.roomOwnerKeys(roomId)),
          404,
          "CONVERSATION_NOT_FOUND",
        );
        // 代演身份不改变个人列表归属；回执与事件都绑定账号的真人。
        return once(caller, caller.human, route, b, () =>
          updatePersonalList(caller, roomId, b),
        );
      });
    }
    if (parts[0] === "invite-links" && method === "POST") {
      const a = requester;
      requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
      const applying = route === "/invite-links/request";
      if (applying) requireValue(joinControl, 501, "UNSUPPORTED_CAPABILITY");
      inviteBody(b, route === "/invite-links/preview" ? ["token"] :
        applying ? ["token", "operationId", "note"] : ["token", "operationId"]);
      const view = inviteRead(b.token);
      const found = findInvitation(view, ctx.principal, b.token);
      verifyInvitationAccount(view, found.o, found.r, found.invite, ctx.invitationAccountProof);
      availableInvitation(found.r, found.invite, a, now());
      const preview = previewInvitation(view, found.o, found.r, found.invite, a);
      requireValue(preview.joined || found.r.join_verification !== "closed", 403, "JOIN_DISABLED");
      const requiresApproval = !preview.joined && needsApproval(found.r);
      if (requiresApproval && (!joinControl || route === "/invite-links/accept"))
        requireValue(false, 409, "JOIN_APPROVAL_REQUIRED", { message: "此群需要审核，请更新客户端后提交入群申请。" });
      if (route === "/invite-links/preview" && !joinControl) return preview;
      if (route === "/invite-links/preview" || applying) {
        const generation = readInvitationAccountProof(readAccountAuthorization, ctx.principal).generation;
        if (!applying) {
          const item = ownPending(found.r, a, generation, now());
          return {
            ...preview, joinScope: "any", joinVerification: found.r.join_verification ?? "open", requiresApproval,
            pendingRequest: item ? {
              id: item.id, status: "pending", note: item.note, createdAt: item.createdAt, expiresAt: item.expiresAt,
            } : null,
          };
        }
        if (preview.joined) return { groupId: found.r.id, status: "joined" };
        return write(ctx, (caller, actor, state) => {
          const { o, r, invite } = findInvitation(state, ctx.principal, b.token);
          verifyInvitationAccount(state, o, r, invite, ctx.invitationAccountProof);
          availableInvitation(r, invite, actor, now());
          const result = once(caller, actor, route, { ...b, token: invite.tokenHash }, () => {
            if (ctx.inviteeProfile) {
              assertOwnProfile(ctx.principal, ctx.inviteeProfile);
              updateHumanProfile(caller, ctx.inviteeProfile);
            }
            const { item, created } = submitJoin(r, invite, actor, keyOf(ctx.principal), generation, b.note, now());
            if (created) notice(o, r, "conversation.changed", r.id, {});
            return { groupId: r.id, status: "pending", requestId: item.id, expiresAt: item.expiresAt };
          });
          requireValue(ownPending(r, actor, generation, now())?.id === result.requestId,
            409, "JOIN_REQUEST_ALREADY_DECIDED");
          return result;
        });
      }
      requireValue(route === "/invite-links/accept", 404, "NOT_FOUND");
      return write(ctx, (caller, a, state) => {
        const { o, r, invite } = findInvitation(state, ctx.principal, b.token);
        verifyInvitationAccount(
          state,
          o,
          r,
          invite,
          ctx.invitationAccountProof,
        );
        availableInvitation(r, invite, a, now());
        const result = once(
          caller,
          a,
          route,
          { ...b, token: invite.tokenHash },
          () => {
            admit(state, o, r, invite, a, keyOf(ctx.principal), ctx);
            return { groupId: r.id };
          },
        );
        // 已退出/移除后的旧接受回执只能报失效；新的用户确认必须使用新的操作ID。
        requireValue(
          groupMember(r, a.id).state === "joined",
          409,
          "INVITATION_UNAVAILABLE",
        );
        return result;
      });
    }
    if (route === "/changes" && method === "GET") return changePage(ctx, query);
    if (parts[0] === "actors" || route === "/preferences")
      return actorRequest(ctx, route, method, b, query);
    if (parts[0] === "conversations")
      return conversationRequest(ctx, route, method, b, query);
    if (route === "/executions/claim" && method === "POST")
      return claimExecution(ctx, requester, route, b);
    requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
  }
  return {
    request,
    authorizationKeys(ctx: Context, route: string, method: string, body: unknown): string[] {
      const { principal } = ctx;
      const caller = keyOf(principal);
      if (inbox && route.startsWith("/inbox/")) return inbox.authorizationKeys(caller, route, body);
      const confirm = method === "POST" && /^\/conversations\/([^/]+)\/mentions\/read$/.exec(route);
      if (method === "GET" || confirm) {
        // 查询或确认个人提及只需要调用账户和所在共享群的宿主。
        const history = confirm || /^\/conversations\/([^/]+)\/(?:search|mentions)$/.exec(route);
        if (!history) return [caller];
        const id = history[1]!;
        const hosts = store.roomOwnerKeys(id);
        if (hosts.includes(caller)) return [caller];
        return [caller, ...hosts.filter(host => {
          const group = store.authorizationGroup(host, id);
          return group?.region === principal.region && group.members.some(member =>
            member.foreignOwner === caller && member.state === "joined");
        })];
      }
      const keys = new Set([caller]);
      function addGroup(host: string, group: AuthorizationGroup) {
        keys.add(host);
        // 计划、轮次与执行中的冻结证明也属于已离群的历史成员。
        for (const member of group.members) if (member.foreignOwner) keys.add(member.foreignOwner);
      }
      const parts = route.split("/").filter(Boolean);
      if (parts[0] === "conversations" && parts[1] && parts[2] !== "list-state") {
        const roomId = parts[1];
        const hosts = store.roomOwnerKeys(roomId);
        if (joinControl && method === "DELETE" && parts[2] === "join-requests" && parts[3] === "mine") {
          if (ctx.withdrawalId === undefined) {
            ctx.withdrawalId = null;
            const view = store.invitationView?.(roomId) ?? store.read();
            for (const host of hosts) {
              const current = room(view.owners[host]!, roomId);
              if (current.kind !== "group" || current.region !== principal.region) continue;
              for (const { item } of pendingJoins(current, now()))
                if (item.ownerKey === caller) ctx.withdrawalId = item.id;
            }
          }
          return [caller];
        }
        for (const host of hosts.includes(caller) ? [caller] : hosts) {
          const group = store.authorizationGroup(host, roomId);
          if (group && (host === caller || (group.region === principal.region &&
              group.members.some(member => member.foreignOwner === caller)))) {
            addGroup(host, group);
            if (joinControl && method === "POST" && parts[2] === "join-requests" && parts[4] === "decide") {
              const view = store.invitationView?.(roomId) ?? store.read();
              const current = room(view.owners[host]!, roomId);
              if (current.kind === "group") {
                const applicant = pendingById(current, parts[3]!, now());
                if (applicant) keys.add(applicant.item.ownerKey);
              }
            }
          }
        }
      } else if (method === "POST" && ["/invite-links/preview", "/invite-links/accept", "/invite-links/request"].includes(route)) {
        for (const ref of store.invitationRoomRefs(tokenHash(object(body).token))) {
          const group = store.authorizationGroup(ref.ownerKey, ref.roomId);
          if (group?.region === principal.region) addGroup(ref.ownerKey, group);
        }
      } else {
        const actorIds: string[] = [];
        if (route === "/executions/claim" && method === "POST" && ctx.actorId) actorIds.push(ctx.actorId);
        if (parts[0] === "actors" && parts.length === 2 && method === "PATCH") actorIds.push(parts[1]!);
        if (route === "/executions/availability" && method === "POST") {
          const { ids, homeBots } = workTargets(ctx, body);
          actorIds.push(...ids.filter(id => homeBots.has(id)));
        }
        const seen = new Set<string>();
        for (const actorId of actorIds) {
          for (const ref of store.actorRoomRefs(actorId)) {
            const key = ref.ownerKey + ":" + ref.roomId;
            if (seen.has(key)) continue;
            const group = store.authorizationGroup(ref.ownerKey, ref.roomId);
            if (!group) continue;
            if (ref.ownerKey !== caller && (group.region !== principal.region ||
                !group.members.some(member => member.actorId === actorId && member.foreignOwner === caller)))
              continue;
            seen.add(key);
            addGroup(ref.ownerKey, group);
          }
        }
      }
      return [...keys];
    },
    invitationAccount(
      ctx: Context,
      route: string,
      method: string,
      body: unknown,
    ) {
      if (method !== "POST") return null;
      if (/^\/conversations\/[^/]+\/invite-links$/.test(route))
        return { ownerId: ctx.principal.ownerId, region: ctx.principal.region };
      if (!["/invite-links/preview", "/invite-links/accept", "/invite-links/request"].includes(route))
        return null;
      const token = object(body).token;
      const view = inviteRead(token);
      const { o, r, invite } = findInvitation(view, ctx.principal, token);
      return invitationAccount(view, o, r, invite);
    },
    authorizeMedia(
      principal: CloudPrincipal,
      roomId: string,
      actorId: string | undefined,
      writeAccess: boolean,
    ) {
      const o = store.read().owners[keyOf(principal)];
      requireValue(o, 404, "CONVERSATION_NOT_FOUND");
      const a = actor(o, actorId);
      const host = roomOwner(store.read(), principal, a, roomId);
      const r = room(host, roomId);
      requireRoomAccess(host, r, a, writeAccess);
      if (writeAccess && a.kind === "bot") home(a, principal);
      return `${r.id}:${a.id}:${r.kind === "group" ? groupMember(r, a.id).accessRevision : 1}`;
    },
    publishedMedia(principal: CloudPrincipal, roomId: string, id: string) {
      const caller = store.read().owners[keyOf(principal)];
      requireValue(caller, 404, "MEDIA_NOT_FOUND");
      const host = roomOwner(store.read(), principal, actor(caller), roomId);
      return room(host, roomId).messages.some((m) =>
        m.content.some((b) => b.type === "media" && b.mediaId === id),
      );
    },
    referencedMedia() {
      if (store.referencedMedia) return store.referencedMedia();
      return new Set(
        Object.values(store.read().owners).flatMap((o) =>
          o.rooms.flatMap((r) =>
            r.messages.flatMap((m) =>
              m.content.flatMap((b) => (b.mediaId ? [b.mediaId] : [])),
            ),
          ),
        ),
      );
    },
    referencedAvatars() {
      if (store.referencedAvatars) return store.referencedAvatars();
      const avatars = new Set<string>();
      for (const owner of Object.values(store.read().owners)) {
        for (const actor of [owner.human, ...owner.actors])
          if (actor.avatar) avatars.add(actor.avatar);
        // 历史成员仍有可见资料，离群或解散不等于删除头像引用。
        for (const room of owner.rooms) {
          if (room.kind !== "group") continue;
          if (room.avatar) avatars.add(room.avatar);
          for (const member of room.members)
            if (member.groupAvatar) avatars.add(member.groupAvatar);
        }
      }
      return avatars;
    },
    refreshProfile(ctx: Context, profile: CloudAccountProfile) {
      assertOwnProfile(ctx.principal, profile);
      const existing = (store.accessView?.() ?? store.read()).owners[keyOf(ctx.principal)]?.human;
      if (
        existing?.name === profile.displayName &&
        existing.avatar === profile.avatarUrl
      )
        return { actor: existing };
      return write(ctx, (o) => ({ actor: updateHumanProfile(o, profile) }));
    },
    close: () => store.close(),
    listen(fn: (events: CommittedEvents) => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    changes,
    receiptFrame: (principal: CloudPrincipal, receipt: ReadReceipt) => receiptFrame(store, principal, receipt),
    notificationTargets: (principal: CloudPrincipal, changes: Change[], subscription: WorkSubscription) =>
      notificationTargets(store, principal, changes, subscription, now()),
    currentWork(principal: CloudPrincipal, targets: WorkTargets) {
      const state = store.read();
      return currentWork(state, principal, targets, (host, r, bot, pendingIds) =>
        pendingWorkId(state, [{ host, r }], bot, pendingIds),
      );
    },
  };
}
