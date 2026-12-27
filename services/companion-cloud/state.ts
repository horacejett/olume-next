import { BOT_GROUP_JOIN_REQUEST_NOTE_MAX_CHARS, type BotGroupJoinVerification } from "./upstream/groupJoin.ts";
import { validGroupRepository } from "./groups.ts";
import type { GroupRepository } from "./upstream/groupRepository.ts";
import { personalMention } from "./personalMentions.ts";
import { validateInboxes, type Inbox } from "./inboxState.ts";
import { deletionKeyPrefix, installationId, installationKey, isDisposition } from "./retirement.ts";
import { validGroupAvatar } from "./groupMemberProfile.ts";
import {
  hasListMembership,
  type ConversationListState,
} from "./conversationList.ts";
import {
  BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE, normalizeBotGroupTopicTitle,
  readBotGroupChatModeChangeEvent, resolveBotGroupEffectiveThreadRootId,
  type BotGroupChatMode, type BotGroupTopicPostPermission,
} from "./upstream/topicMode.ts";
import { BOT_GROUP_SLOWMODE_MAX_SECONDS } from "./upstream/slowmode.ts";
import { readBotGroupQuoteCard } from "./upstream/botGroupQuote.ts";
import { validateQuoteBody } from "./quotes.ts";
import { readBotGroupThreadShareCard } from "./upstream/threadShare.ts";
import { joinedTrigger, validateJoinedExecution } from "./memberJoined.ts";

export interface Actor {
  id: string;
  kind: "human" | "bot";
  externalId: string;
  name: string;
  avatar: string | null;
  avatarSource?: string | null;
  homeDeviceId: string | null;
  disabled: boolean;
  deleteDisposition?: "purge" | "keep_project";
}
export interface Block {
  type: "text" | "media" | "card";
  namespace?:
    "cindy.plan" | "cindy.quote" | "cindy.thread-share" | "cindy.membership" | typeof BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE;
  schemaRevision?: 1;
  fallback?: string;
  data?: Record<string, unknown>;
  text?: string;
  mediaId?: string;
  caption?: string;
}
export interface StoredReaction {
  emoji: string;
  actorIds: string[];
}
export interface Message {
  entry_mode?: BotGroupChatMode;
  title?: string | null;
  locked?: true;
  lockedAt?: string;
  lockedBy?: string;
  revision?: number;
  admissionRevision?: number;
  reactionActors?: StoredReaction[];
  id: string;
  seq: string;
  authorId: string;
  author: { kind: string; name: string };
  content: Block[];
  createdAt: string;
  deleted: boolean;
  threadRootId: string | null;
  origin: string;
  sourceId?: string;
  mentions?: string[];
  namedMentions?: string[];
  mentionAudience?: "humans" | "bots" | "everyone";
}
export interface Execution {
  target_thread_root_id?: string | null;
  botOwnerAuthorization?: RequesterAuthorization;
  trigger_type?: "member.joined";
  trigger?: MemberJoinedTrigger;
  requesterAuthorization?: RequesterAuthorization;
  id: string;
  conversation_id: string;
  source_message_id: string;
  bot_id: string;
  requester_id: string;
  context_seq: string;
  attachment_after_seq?: string;
  epoch: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  access_mode: "owner" | "chat" | "tools";
  access_revision: number;
  executorId?: string;
  deviceId?: string;
  sessionId?: string;
  leaseUntil: number;
  created_at: string;
  updated_at: string;
  failure_code?: string;
  stopRequested?: true;
  output_message_id?: string | null;
  plan_id?: string;
  plan_step?: number;
  roundId?: string;
  cycle?: number;
  position?: number;
  continueDiscussion?: boolean;
  delivered?: boolean;
}
export interface MemberJoinedTrigger {
  type: "member.joined";
  messageId: string;
  actorId: string;
  displayName: string;
}
interface RoomBase {
  id: string;
  name: string;
  revision: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
  response_mode: "all" | "mentioned";
  speaking_mode: "auto" | "sequential";
  messages: Message[];
  executions: Execution[];
}
export interface DirectRoom extends RoomBase {
  kind: "direct";
  botId: string;
  /** 仅账户本人，旧房间没有该字段。 */
  ownerReadSeq?: string;
}
/** 待审申请不授予任何成员权限。仅保留未处置申请，处置回执复用操作账本。 */
export interface PendingJoin {
  id: string;
  actorId: string;
  ownerKey: string;
  generation: number;
  displayName: string;
  createdAt: string;
  expiresAt: string;
  note?: string;
}
export interface Invitation {
  pending?: PendingJoin[];
  issuerAuthorization?: {
    ownerId: string;
    region: "cn" | "global";
    generation: number;
  };
  id: string;
  tokenHash: string;
  inviterId: string;
  inviterRevision: number;
  expiresAt: string | null;
  reusable: boolean;
  revokedAt: string | null;
  usedBy: string | null;
}
export interface GroupMember {
  readMentionSeqs?: number[];
  lastSlowMessageAt?: number;
  lastSlowTopicAt?: number;
  notificationMode?: "all" | "mentions" | "none";
  guestAccess?: "none" | "chat" | "tools";
  foreignOwner?: string;
  actorId: string;
  role: "owner" | "admin" | "member";
  state: "joined" | "left" | "removed" | "banned";
  accessRevision: number;
  nickname: string | null;
  groupAvatar?: string | null;
}
export interface GroupRound {
  /** 按收信时的普通群设置冻结新回复位置，包括尚未下发的延迟轮次。 */
  replyInThread?: true;
  /** 延期期间尚无执行可核对 access_revision，单独保留发起时的伙伴权限版本。 */
  deferredAccessRevisions?: Record<string, number>;
  /** 访客请求宿主的伙伴时，同一轮的本地伙伴共用宿主原始证明。 */
  hostBotOwnerAuthorization?: RequesterAuthorization;
  botOwnerAuthorizations?: Record<string, RequesterAuthorization>;
  stoppedBotIds?: string[];
  requesterAuthorization?: RequesterAuthorization;
  id: string;
  sourceId: string;
  botIds: string[];
  sequential: boolean;
  cycle: number;
  replies: number;
  cancelled: boolean;
  deferredUntil?: number;
  singleSpeaker?: true;
}
export interface RequesterAuthorization {
  ownerId: string;
  region: "cn" | "global";
  generation: number;
  memberRevision: number;
}
export interface PlanStepAuthorization {
  access_mode: Execution["access_mode"];
  access_revision: number;
  botOwnerAuthorization?: RequesterAuthorization;
}
export interface GroupPlanStep {
  authorization?: PlanStepAuthorization;
  position: number;
  botId: string;
  botName: string;
  task: string;
  status: "pending" | "running" | "done" | "failed";
  skipped?: true;
  resultMessageId: string | null;
}
export interface GroupPlan {
  requesterAuthorization?: RequesterAuthorization;
  id: string;
  revision: number;
  source_message_id: string;
  request_text: string;
  organizer_id: string;
  creator_id: string;
  status:
    | "proposed"
    | "running"
    | "waiting"
    | "done"
    | "stopped"
    | "dismissed"
    | "superseded";
  current_step: number | null;
  steps: GroupPlanStep[];
  // 已略过的后续发言只留展示字段。旧服务回退时也不能重新执行这些步骤。
  omittedTalkTurns?: { position: number; botId: string; botName: string }[];
  kind: "work" | "talk";
  note_message_ids: string[];
  created_at: string;
  updated_at: string;
}
export interface ThreadRead {
  readSeq: string;
  following: boolean;
}
export interface GroupRoom extends RoomBase {
  project?: GroupRepository;
  allow_member_mention_all?: boolean;
  allow_mention_all_bots?: boolean;
  bot_reply_in_thread?: boolean;
  slowmode_seconds?: number;
  topic_post_slowmode_seconds?: number;
  chat_mode?: BotGroupChatMode;
  topic_post_permission?: BotGroupTopicPostPermission;
  chat_mode_changed_seq?: string;
  avatar?: string | null;
  join_verification?: BotGroupJoinVerification;
  memberInvitePermission?: "managers_only" | "all_members";
  bot_invite_permission?: "managers_only" | "all_members";
  historicalMutationCursor?: string;
  region?: "cn" | "global";
  invitations?: Invitation[];
  plans?: GroupPlan[];
  kind: "group";
  members: GroupMember[];
  rounds: GroupRound[];
  topic: string;
  description: string;
  organizer_id: string | null;
  dissolved_at: string | null;
  dissolved_by?: string | null;
  reads: Record<string, string>;
  threadReads?: Record<string, Record<string, ThreadRead>>;
}
export type Room = DirectRoom | GroupRoom;
export interface Preference {
  pendingDeviceId?: string;
  pendingInstallRevision?: number;
  /** 认领会话与安装记录的摘要，仅内部持久化。 */
  installBinding?: string;
  /** 仅限启用安装保护时的认领。关闭协商不能让旧端接管未完成的本机停用。 */
  installGeneration?: number;
  /** 原保护已失效，须在开启协商时重新认领，不能退回仅核对设备。 */
  installReclaimRequired?: true;
  key: string;
  value: unknown;
  revision: number;
}
interface Receipt {
  digest: string;
  result: unknown;
}
export interface Change {
  seq: string;
  scope: string;
  type: string;
  entityId: string;
  data: unknown;
}
export interface Owner {
  inbox?: Inbox;
  conversationList?: Record<string, ConversationListState>;
  human: Actor;
  actors: Actor[];
  rooms: Room[];
  preferences: Record<string, Preference[]>;
  receipts: Record<string, Receipt>;
  seq: number;
  changes: Change[];
}
export interface State {
  invitationSecret?: string;
  version: 1;
  owners: Record<string, Owner>;
}

import { createHmac } from "node:crypto";
import { canonical, CloudError, hash, requireValue } from "./store.ts";

function record(value: unknown): Record<string, unknown> {
  requireValue(
    value && typeof value === "object" && !Array.isArray(value),
    500,
    "INVALID_STORE",
  );
  return value as Record<string, unknown>;
}
function rows(value: unknown): unknown[] {
  requireValue(Array.isArray(value), 500, "INVALID_STORE");
  return value;
}
function string(value: unknown): asserts value is string {
  requireValue(typeof value === "string", 500, "INVALID_STORE");
}
function integer(value: unknown, minimum = 0): asserts value is number {
  requireValue(
    Number.isSafeInteger(value) && Number(value) >= minimum,
    500,
    "INVALID_STORE",
  );
}
function id(value: unknown): asserts value is string {
  string(value);
  requireValue(
    /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value),
    500,
    "INVALID_STORE",
  );
}
function date(value: unknown) {
  string(value);
  requireValue(Number.isFinite(Date.parse(value)), 500, "INVALID_STORE");
}
function validateActor(value: unknown) {
  const actor = record(value);
  id(actor.id);
  for (const key of ["externalId", "name"]) string(actor[key]);
  requireValue(
    ["human", "bot"].includes(String(actor.kind)) &&
      typeof actor.disabled === "boolean",
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.avatar === null || typeof actor.avatar === "string",
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.avatarSource === undefined ||
      actor.avatarSource === null ||
      (typeof actor.avatarSource === "string" &&
        /^[a-f\d]{64}$/.test(actor.avatarSource)),
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.homeDeviceId === null || typeof actor.homeDeviceId === "string",
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.deleteDisposition === undefined ||
      (actor.kind === "bot" && actor.disabled === true && actor.homeDeviceId === null &&
        isDisposition(actor.deleteDisposition)),
    500, "INVALID_STORE",
  );
  return actor;
}

function validatePlanProgress(
  plan: Record<string, unknown>,
  steps: Array<Record<string, unknown>>,
) {
  if (plan.current_step !== null) {
    integer(plan.current_step);
    requireValue(Number(plan.current_step) < steps.length);
  }
  requireValue(
    !["running", "waiting", "done"].includes(String(plan.status)) ||
      plan.current_step !== null,
  );
  if (plan.status === "proposed")
    requireValue(
      plan.current_step === null &&
        steps.every((step) => step.status === "pending"),
    );
  if (plan.status === "done")
    requireValue(
      plan.current_step === steps.length - 1 &&
        steps.every((step) => step.status === "done"),
    );
  if (plan.status === "running" || plan.status === "waiting") {
    const current = Number(plan.current_step);
    requireValue(
      steps.slice(0, current).every((step) => step.status === "done") &&
        steps.slice(current + 1).every((step) => step.status === "pending"),
    );
    requireValue(
      plan.status === "running"
        ? steps[current]!.status === "running"
        : ["done", "failed"].includes(String(steps[current]!.status)),
    );
  }
  requireValue(
    steps.filter((step) => step.status === "running").length ===
      (plan.status === "running" ? 1 : 0),
  );
}

/** 失败即停服，不能把语法正确但结构损坏的快照当空库覆盖。 */
export function validateState(value: unknown): void {
  try {
    const state = record(value);
    requireValue(state.version === 1);
    requireValue(
      state.invitationSecret === undefined ||
        (typeof state.invitationSecret === "string" &&
          /^[a-f\d]{64}$/.test(state.invitationSecret)),
    );
    const owners = record(state.owners);
    const globalIds = new Set<unknown>();
    const globalInviteIds = new Set<unknown>();
    for (const raw of Object.values(owners)) {
      const o = record(raw);
      for (const actor of [o.human, ...rows(o.actors)].map(record)) {
        requireValue(!globalIds.has(actor.id));
        globalIds.add(actor.id);
      }
    }
    validateInboxes(owners as Record<string, Owner>);
    for (const [key, rawOwner] of Object.entries(record(state.owners))) {
      requireValue(/^[a-f\d]{64}$/.test(key));
      const owner = record(rawOwner);
      const human = validateActor(owner.human);
      requireValue(human.kind === "human");
      const actors = rows(owner.actors).map(validateActor);
      requireValue(
        actors.length <= 100 && actors.every((actor) => actor.kind === "bot"),
      );
      const actorIds = new Set([human.id, ...actors.map((actor) => actor.id)]);
      requireValue(actorIds.size === actors.length + 1);
      integer(owner.seq);
      for (const [actorId, values] of Object.entries(
        record(owner.preferences),
      )) {
        requireValue(actorIds.has(actorId));
        const keys = new Set();
        for (const value of rows(values)) {
          const preference = record(value);
          string(preference.key);
          requireValue(
            !keys.has(preference.key) && Object.hasOwn(preference, "value"),
          );
          keys.add(preference.key);
          integer(preference.revision, 1);
          if (preference.installReclaimRequired !== undefined)
            requireValue(preference.installReclaimRequired === true && preference.key === installationKey &&
              actorId !== human.id && preference.installBinding === undefined);
          if (preference.installGeneration !== undefined) {
            integer(preference.installGeneration);
            requireValue(preference.installBinding !== undefined);
          }
          if (preference.installBinding !== undefined) {
            const bot = actors.find(actor => actor.id === actorId);
            const device = record(preference.value).deviceId;
            requireValue(preference.key === installationKey && bot &&
              typeof device === "string" && (bot.homeDeviceId === device || (bot.disabled && bot.homeDeviceId === null)) &&
              installationId(preference.value, device) &&
              typeof preference.installBinding === "string" && /^[a-f\d]{64}$/.test(preference.installBinding));
          }
          if (preference.pendingInstallRevision !== undefined)
            requireValue(actorId === human.id && preference.key.startsWith(deletionKeyPrefix));
        }
      }
      // 退休处置和真人标记是同一事务的结果。备份损坏时不能把保留项目还原成清除。
      const preferences = record(owner.preferences);
      const markers = rows(preferences[String(human.id)] ?? []).map(record)
        .filter(row => String(row.key).startsWith(deletionKeyPrefix));
      for (const marker of markers) {
        const value = record(marker.value);
        const bot = actors.find(actor => actor.id === value.actorId);
        requireValue(bot && marker.key === deletionKeyPrefix + bot.id && marker.revision === 1 &&
          isDisposition(value.disposition) && Object.keys(value).length === 2);
        if (bot.disabled && bot.homeDeviceId === null) {
          requireValue(bot.deleteDisposition === value.disposition &&
            marker.pendingDeviceId === undefined && marker.pendingInstallRevision === undefined);
          continue;
        }
        requireValue(typeof marker.pendingDeviceId === "string" && marker.pendingDeviceId.length > 0);
        if (marker.pendingInstallRevision !== undefined) {
          const current = rows(preferences[String(bot.id)] ?? []).map(record)
            .find(row => row.key === installationKey);
          requireValue(current?.installBinding && current.revision === marker.pendingInstallRevision &&
            bot.homeDeviceId === marker.pendingDeviceId);
        }
      }
      for (const bot of actors)
        if (bot.deleteDisposition !== undefined)
          requireValue(markers.some(row => row.key === deletionKeyPrefix + bot.id));
      const roomIds = new Set<string>();
      for (const rawRoom of rows(owner.rooms)) {
        const room = record(rawRoom);
        id(room.id);
        requireValue(
          !roomIds.has(room.id) &&
            ["direct", "group"].includes(String(room.kind)) &&
            typeof room.archived === "boolean",
        );
        let roomActors = new Set<unknown>([human.id]);
        const humanIds = new Set<unknown>([human.id]);
        const mentionReaders = new Map<number, string[]>();
        const foreignActorIds = new Set<unknown>();
        const botOwners = new Map<unknown, Record<string, unknown>>();
        requireValue(room.project === undefined || (room.kind === "group" && validGroupRepository(room.project)));
        if (room.kind === "direct") {
          requireValue(
            actorIds.has(room.botId) &&
              room.botId !== human.id &&
              room.archived === false,
          );
          roomActors.add(room.botId);
        } else {
          const memberships = rows(room.members).map(record);
          roomActors = new Set(memberships.map((m) => m.actorId));
          requireValue(
            memberships.length === roomActors.size && roomActors.has(human.id),
          );
          for (const member of memberships) {
            if (member.foreignOwner !== undefined) {
              requireValue(
                ["cn", "global"].includes(String(room.region)) &&
                  member.foreignOwner !== key,
              );
              const foreign = record(owners[String(member.foreignOwner)]);
              const identity = record(foreign.human);
              requireValue(
                (identity.id === member.actorId ||
                  rows(foreign.actors).some(
                    (a) => record(a).id === member.actorId,
                  )) &&
                  hash(`${room.region}\0${identity.externalId}`) ===
                    member.foreignOwner,
              );
              foreignActorIds.add(member.actorId);
              if (identity.id === member.actorId) humanIds.add(member.actorId);
              else botOwners.set(member.actorId, identity);
            }
            requireValue(
              (actorIds.has(member.actorId) ||
                foreignActorIds.has(member.actorId)) &&
                ["joined", "left", "removed", "banned"].includes(
                  String(member.state),
                ) &&
                ["owner", "admin", "member"].includes(String(member.role)),
            );
            integer(member.accessRevision, 1);
            if (member.readMentionSeqs !== undefined) {
              const reads = rows(member.readMentionSeqs);
              requireValue(humanIds.has(member.actorId) && reads.length === new Set(reads).size);
              for (const seq of reads) {
                integer(seq, 1);
                const readers = mentionReaders.get(seq) ?? [];
                readers.push(String(member.actorId));
                mentionReaders.set(seq, readers);
              }
            }
            for (const sentAt of [member.lastSlowMessageAt, member.lastSlowTopicAt]) {
              if (sentAt === undefined) continue;
              requireValue(humanIds.has(member.actorId));
              integer(sentAt);
            }
            requireValue(
              member.guestAccess === undefined ||
                (!humanIds.has(member.actorId) &&
                  ["none", "chat", "tools"].includes(
                    String(member.guestAccess),
                  )),
            );
            requireValue(
              member.nickname === null ||
                (typeof member.nickname === "string" &&
                  member.nickname.length <= 40),
            );
            requireValue(
              member.notificationMode === undefined ||
                (humanIds.has(member.actorId) && typeof member.notificationMode === "string" &&
                  ["all", "mentions", "none"].includes(member.notificationMode)),
            );
            requireValue(
              member.groupAvatar === undefined ||
                member.groupAvatar === null ||
                validGroupAvatar(member.groupAvatar),
            );
          }
          const groupOwners = memberships.filter((m) => m.role === "owner");
          requireValue(
            groupOwners.length === 1 &&
              groupOwners[0]!.state === "joined" &&
              humanIds.has(groupOwners[0]!.actorId),
          );
          for (const member of memberships.filter(
            (m) => m.state === "joined" && !humanIds.has(m.actorId),
          )) {
            const botOwner = botOwners.get(member.actorId) ?? human;
            requireValue(
              memberships.some(
                (m) => m.actorId === botOwner.id && m.state === "joined",
              ) && !botOwner.disabled,
            );
          }
          requireValue(
            memberships.filter((m) => m.state === "joined").length <= 7,
          );
          requireValue(
            room.region === undefined ||
              ["cn", "global"].includes(String(room.region)),
          );
          const invitations =
            room.invitations === undefined
              ? []
              : rows(room.invitations).map(record);
          requireValue(
            invitations.length <= 100 &&
              (!invitations.length || (state.invitationSecret && room.region)),
          );
          if (room.region)
            requireValue(hash(`${room.region}\0${human.externalId}`) === key);
          const applicants = new Set<string>();
          const requestIds = new Set<string>();
          requireValue(room.avatar === undefined || room.avatar === null || validGroupAvatar(room.avatar));
          requireValue(room.bot_invite_permission === undefined ||
            room.bot_invite_permission === "managers_only" || room.bot_invite_permission === "all_members");
          requireValue(room.memberInvitePermission === undefined ||
            room.memberInvitePermission === "managers_only" || room.memberInvitePermission === "all_members");
          requireValue(room.join_verification === undefined ||
            (typeof room.join_verification === "string" &&
              ["open", "external_approval", "approval_required", "closed"].includes(room.join_verification)));
          for (const invite of invitations) {
            id(invite.id);
            requireValue(
              !globalInviteIds.has(invite.id) &&
                roomActors.has(invite.inviterId) &&
                typeof invite.tokenHash === "string" &&
                /^[a-f\d]{64}$/.test(invite.tokenHash) &&
                typeof invite.reusable === "boolean" &&
                (invite.expiresAt !== null || invite.reusable) &&
                (invite.usedBy === null || humanIds.has(invite.usedBy)),
            );
            globalInviteIds.add(invite.id);
            integer(invite.inviterRevision, 1);
            if (invite.issuerAuthorization !== undefined) {
              const authorization = record(invite.issuerAuthorization);
              const membership = memberships.find(
                (m) => m.actorId === invite.inviterId,
              )!;
              const issuer = membership.foreignOwner
                ? record(record(state.owners)[String(membership.foreignOwner)])
                : owner;
              const issuerHuman = record(issuer.human);
              requireValue(
                authorization.ownerId === issuerHuman.externalId &&
                  authorization.region === room.region,
              );
              integer(authorization.generation);
            }
            requireValue(
              hash(
                createHmac(
                  "sha256",
                  Buffer.from(String(state.invitationSecret), "hex"),
                )
                  .update(String(invite.id))
                  .digest("base64url"),
              ) === invite.tokenHash,
            );
            if (invite.expiresAt !== null) date(invite.expiresAt);
            if (invite.revokedAt !== null) date(invite.revokedAt);
            for (const request of rows(invite.pending ?? []).map(record)) {
              id(request.id);
              id(request.actorId);
              string(request.ownerKey);
              integer(request.generation);
              string(request.displayName);
              date(request.createdAt);
              date(request.expiresAt);
              const applicant = record(record(owners[request.ownerKey]).human);
              requireValue(!applicants.has(request.actorId) && !requestIds.has(request.id) &&
                applicant.id === request.actorId && hash(`${room.region}\0${applicant.externalId}`) === request.ownerKey &&
                (room.join_verification === "approval_required" || room.join_verification === "external_approval") &&
                Date.parse(String(request.expiresAt)) > Date.parse(String(request.createdAt)) &&
                (invite.expiresAt === null || Date.parse(String(request.expiresAt)) <= Date.parse(String(invite.expiresAt))) &&
                (request.note === undefined || (typeof request.note === "string" && Array.from(request.note).length <= BOT_GROUP_JOIN_REQUEST_NOTE_MAX_CHARS)));
              applicants.add(request.actorId);
              requestIds.add(request.id);
            }
          }
          string(room.topic);
          string(room.description);
          requireValue(
            room.organizer_id === null || roomActors.has(room.organizer_id),
          );
          requireValue(
            room.dissolved_at === null || typeof room.dissolved_at === "string",
          );
          for (const [actorId, read] of Object.entries(record(room.reads))) {
            requireValue(
              roomActors.has(actorId) &&
                typeof read === "string" &&
                /^\d{1,16}$/.test(read) &&
                BigInt(read) <= BigInt(Number(owner.seq)),
            );
          }
        }
        roomIds.add(room.id);
        string(room.name);
        integer(room.revision, 1);
        date(room.created_at);
        date(room.updated_at);
        requireValue(
          ["all", "mentioned"].includes(String(room.response_mode)) &&
            ["auto", "sequential"].includes(String(room.speaking_mode)),
        );
        if (room.historicalMutationCursor !== undefined) {
          const cursor = room.historicalMutationCursor;
          requireValue(room.kind === "group" && typeof cursor === "string" &&
            /^[1-9]\d{0,15}$/.test(cursor) && Number(cursor) <= owner.seq);
        }
        const messages = new Map<string, Record<string, unknown>>();
        const sourceIds = new Set<string>();
        const admissions = new Set<string>();
        let lastMode: BotGroupChatMode | undefined;
        let lastModeSeq: string | undefined;
        for (const setting of [room.bot_reply_in_thread, room.allow_member_mention_all, room.allow_mention_all_bots]) {
          if (setting !== undefined) requireValue(room.kind === "group" && typeof setting === "boolean");
        }
        for (const seconds of [room.slowmode_seconds, room.topic_post_slowmode_seconds]) {
          if (seconds === undefined) continue;
          integer(seconds);
          requireValue(room.kind === "group" && seconds <= BOT_GROUP_SLOWMODE_MAX_SECONDS);
        }
        if (room.topic_post_permission !== undefined)
          requireValue(room.kind === "group" && (room.topic_post_permission === "all" || room.topic_post_permission === "managers"));
        let previousSeq = 0;
        for (const rawMessage of rows(room.messages)) {
          const message = record(rawMessage);
          id(message.id);
          string(message.seq);
          const seq = Number(message.seq);
          integer(seq, 1);
          requireValue(
            seq > previousSeq && seq <= owner.seq && !messages.has(message.id),
          );
          previousSeq = seq;
          requireValue(
            roomActors.has(message.authorId) &&
              message.deleted === false &&
              (message.threadRootId === null ||
                typeof message.threadRootId === "string"),
          );
          if (message.entry_mode !== undefined || message.title !== undefined || message.locked !== undefined) {
            requireValue(room.kind === "group" && message.threadRootId === null && message.origin !== "system");
            if (message.entry_mode !== undefined) {
              const priorDelivery = message.origin === "bot" ||
                rows(message.content).some(block => record(block).namespace === "cindy.plan");
              requireValue(message.entry_mode === (priorDelivery ? "standard" : lastMode));
            }
            if (message.title !== undefined)
              requireValue(message.title === null || (typeof message.title === "string" &&
                normalizeBotGroupTopicTitle(message.title) === message.title));
          }
          if (message.locked !== undefined) {
            requireValue(message.locked === true && typeof message.lockedBy === "string" &&
              humanIds.has(message.lockedBy) && roomActors.has(message.lockedBy));
            date(message.lockedAt);
          } else requireValue(message.lockedAt === undefined && message.lockedBy === undefined);
          if (message.threadRootId !== null) {
            const root = messages.get(String(message.threadRootId));
            requireValue(
              room.kind === "group" &&
                root &&
                root.threadRootId === null &&
                root.origin !== "system" &&
                !rows(root.content).some(
                  (block) =>
                    record(block).type === "card" &&
                    record(block).namespace !== "cindy.quote",
                ),
            );
          }
          if (message.revision !== undefined) {
            integer(message.revision, 1);
            requireValue(room.kind === "group" && message.origin === "user" && humanIds.has(message.authorId));
          }
          if (message.reactionActors !== undefined) {
            requireValue(room.kind === "group");
            const reactions = rows(message.reactionActors).map(record);
            const emojis = new Set<string>();
            for (const reaction of reactions) {
              string(reaction.emoji);
              requireValue(
                reaction.emoji.length > 0 &&
                  reaction.emoji.length <= 128 &&
                  !emojis.has(reaction.emoji),
              );
              emojis.add(reaction.emoji);
              const reactors = rows(reaction.actorIds);
              requireValue(
                reactors.length > 0 &&
                  new Set(reactors).size === reactors.length &&
                  reactors.every((id) => roomActors.has(id)),
              );
            }
          }
          const author = record(message.author);
          requireValue(
            author.kind === (humanIds.has(message.authorId) ? "human" : "bot"),
          );
          string(author.name);
          date(message.createdAt);
          const blocks = rows(message.content);
          requireValue(blocks.length > 0 && blocks.length <= 40);
          for (const rawBlock of blocks) {
            const block = record(rawBlock);
            requireValue(
              ["text", "media", "card"].includes(String(block.type)),
            );
            if (block.type === "text") string(block.text);
            else if (block.type === "card") {
              if (block.namespace === BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE) {
                const mode = readBotGroupChatModeChangeEvent(message as unknown as Message);
                requireValue(room.kind === "group" && mode && mode.chatMode !== (lastMode ?? "standard") &&
                  message.origin === "system" && message.threadRootId === null && humanIds.has(message.authorId) &&
                  blocks.length === 1 && message.admissionRevision === undefined);
                string(block.fallback);
                lastMode = mode.chatMode;
                lastModeSeq = message.seq;
                continue;
              }
              if (block.namespace === "cindy.membership") {
                requireValue(
                  room.kind === "group" && message.origin === "system",
                );
                string(block.fallback);
                continue;
              } else if (block.namespace === "cindy.thread-share") {
                const share = readBotGroupThreadShareCard({
                  threadRootId: message.threadRootId,
                  content: blocks as Block[],
                });
                const source = share && messages.get(share.messageId);
                requireValue(
                  room.kind === "group" &&
                    share &&
                    source &&
                    source.threadRootId === share.threadRootId &&
                    source.origin !== "system" &&
                    !source.deleted &&
                    rows(message.mentions).length === 1 &&
                    rows(message.mentions)[0] === message.authorId,
                );
                string(block.fallback);
                requireValue(
                  block.fallback.length > 0 && block.fallback.length <= 4000,
                );
                continue;
              }
              if (block.namespace === "cindy.quote") {
                requireValue(readBotGroupQuoteCard(block));
                string(block.fallback);
                requireValue(
                  block.fallback.length > 0 && block.fallback.length <= 4000,
                );
                continue;
              }
              requireValue(
                room.kind === "group" &&
                  humanIds.has(message.authorId) &&
                  block.namespace === "cindy.plan" &&
                  block.schemaRevision === 1,
              );
              string(block.fallback);
              id(record(block.data).planId);
            } else {
              id(block.mediaId);
              if (block.caption !== undefined) string(block.caption);
            }
          }
          validateQuoteBody(blocks as Block[]);
          requireValue(
            ["user", "import", "bot", "system"].includes(
              String(message.origin),
            ),
          );
          if (message.origin === "system") {
            requireValue(
              room.kind === "group" &&
                message.reactionActors === undefined &&
                message.sourceId === undefined &&
                message.mentions === undefined,
            );
            if (message.seq !== lastModeSeq) {
              joinedTrigger(message as unknown as Message);
              integer(message.admissionRevision, 1);
              const membership = rows(room.members)
                .map(record)
                .find((m) => m.actorId === message.authorId)!;
              requireValue(
                Number(message.admissionRevision) <=
                  Number(membership.accessRevision),
              );
              const key = `${message.authorId}:${message.admissionRevision}`;
              requireValue(!admissions.has(key));
              admissions.add(key);
            }
          } else requireValue(message.admissionRevision === undefined);
          if (message.mentionAudience !== undefined)
            requireValue(room.kind === "group" && message.origin === "user" && Array.isArray(message.mentions) &&
              (message.mentionAudience === "humans" || message.mentionAudience === "bots" || message.mentionAudience === "everyone"));
          if (message.namedMentions !== undefined)
            requireValue((message.mentionAudience === "humans" || message.mentionAudience === "everyone") &&
              rows(message.namedMentions).every(id => rows(message.mentions).includes(id)));
          if (message.mentions !== undefined)
            requireValue(
              rows(message.mentions).every((id) => roomActors.has(id)),
            );
          if (message.sourceId !== undefined) {
            string(message.sourceId);
            requireValue(!sourceIds.has(message.sourceId));
            sourceIds.add(message.sourceId);
          }
          for (const reader of mentionReaders.get(seq) ?? [])
            requireValue(personalMention(message as unknown as Message, reader));
          mentionReaders.delete(seq);
          messages.set(message.id, message);
        }
        requireValue(!mentionReaders.size);
        if (room.ownerReadSeq !== undefined)
          requireValue(room.kind === "direct" && typeof room.ownerReadSeq === "string" &&
            /^[1-9]\d{0,15}$/.test(room.ownerReadSeq) &&
            rows(room.messages).some(m => record(m).seq === room.ownerReadSeq));
        requireValue(room.chat_mode === lastMode && room.chat_mode_changed_seq === lastModeSeq);
        if (room.threadReads !== undefined) {
          requireValue(room.kind === "group");
          for (const [actorId, roots] of Object.entries(
            record(room.threadReads),
          )) {
            requireValue(roomActors.has(actorId));
            for (const [rootId, rawRead] of Object.entries(record(roots))) {
              const root = messages.get(rootId),
                read = record(rawRead);
              requireValue(
                root &&
                  root.threadRootId === null &&
                  root.origin !== "system" &&
                  !rows(root.content).some(
                    (block) =>
                      record(block).type === "card" &&
                      record(block).namespace !== "cindy.quote",
                  ) &&
                  typeof read.readSeq === "string" &&
                  /^\d{1,16}$/.test(read.readSeq) &&
                  typeof read.following === "boolean",
              );
              const lastReply =
                [...messages.values()]
                  .filter((message) => message.threadRootId === rootId)
                  .at(-1) ?? root;
              requireValue(
                BigInt(String(read.readSeq)) <= BigInt(String(lastReply.seq)),
              );
            }
          }
        }
        function validateRequesterAuthorization(
          requesterId: unknown,
          value: unknown,
        ) {
          if (requesterId === human.id && value === undefined) return;
          requireValue(room.kind === "group" && humanIds.has(requesterId));
          const proof = record(value);
          const member = rows(room.members)
            .map(record)
            .find((m) => m.actorId === requesterId)!;
          const identity =
            requesterId === human.id
              ? human
              : record(record(owners[String(member.foreignOwner)]).human);
          requireValue(
            proof.ownerId === identity.externalId &&
              proof.region === room.region,
          );
          integer(proof.generation);
          integer(proof.memberRevision, 1);
          requireValue(
            Number(proof.memberRevision) <= Number(member.accessRevision),
          );
        }
        const rounds = new Map<string, Record<string, unknown>>();
        if (room.kind === "group")
          for (const rawRound of rows(room.rounds)) {
            const round = record(rawRound);
            id(round.id);
            requireValue(
              !rounds.has(String(round.id)) &&
                humanIds.has(messages.get(String(round.sourceId))?.authorId),
            );
            validateRequesterAuthorization(
              messages.get(String(round.sourceId))?.authorId,
              round.requesterAuthorization,
            );
            requireValue(
              rows(round.botIds).every(
                (id) => roomActors.has(id) && !humanIds.has(id),
              ),
            );
            if (round.replyInThread !== undefined) {
              const source = messages.get(String(round.sourceId))!;
              requireValue(round.replyInThread === true && source.origin === "user" &&
                source.threadRootId === null && source.entry_mode !== "topic");
            }
            if (round.deferredAccessRevisions !== undefined) {
              const revisions = record(round.deferredAccessRevisions);
              requireValue(Object.keys(revisions).length === rows(round.botIds).length);
              for (const id of rows(round.botIds)) {
                const revision = revisions[String(id)];
                integer(revision, 1);
                const member = rows(room.members).map(record).find(m => m.actorId === id)!;
                requireValue(revision <= Number(member.accessRevision));
              }
            }
            validateRequesterAuthorization(human.id, round.hostBotOwnerAuthorization);
            if (round.botOwnerAuthorizations !== undefined)
              for (const [id, proof] of Object.entries(
                record(round.botOwnerAuthorizations),
              )) {
                requireValue(
                  rows(round.botIds).includes(id) && botOwners.has(id),
                );
                validateRequesterAuthorization(botOwners.get(id)!.id, proof);
              }
            if (round.stoppedBotIds !== undefined) {
              const stopped = rows(round.stoppedBotIds);
              requireValue(
                new Set(stopped).size === stopped.length &&
                  stopped.every((id) => rows(round.botIds).includes(id)),
              );
            }
            requireValue(
              typeof round.cancelled === "boolean" &&
                typeof round.sequential === "boolean",
            );
            integer(round.cycle, 1);
            integer(round.replies);
            requireValue(
              Number(round.cycle) <= 3 && Number(round.replies) <= 10,
            );
            if (round.deferredUntil !== undefined) integer(round.deferredUntil);
            requireValue(
              round.singleSpeaker === undefined || round.singleSpeaker === true,
            );
            rounds.set(String(round.id), round);
          }
        const plans = new Map<string, Record<string, unknown>>();
        if (room.kind === "group")
          for (const value of rows(room.plans ?? [])) {
            const plan = record(value);
            id(plan.id);
            requireValue(
              !plans.has(plan.id) &&
                messages.get(String(plan.source_message_id))?.authorId ===
                  plan.creator_id &&
                humanIds.has(plan.creator_id),
            );
            validateRequesterAuthorization(
              plan.creator_id,
              plan.requesterAuthorization,
            );
            const source = messages.get(String(plan.source_message_id))!;
            requireValue(
              source.origin === "user" &&
                source.threadRootId === null &&
                !rows(source.content).some(
                  (block) =>
                    record(block).type === "card" &&
                    record(block).namespace !== "cindy.quote",
                ),
            );
            requireValue(
              roomActors.has(plan.organizer_id) &&
                !humanIds.has(plan.organizer_id),
            );
            requireValue(
              ["work", "talk"].includes(String(plan.kind)) &&
                [
                  "proposed",
                  "running",
                  "waiting",
                  "done",
                  "stopped",
                  "dismissed",
                  "superseded",
                ].includes(String(plan.status)),
            );
            integer(plan.revision, 1);
            string(plan.request_text);
            date(plan.created_at);
            date(plan.updated_at);
            const steps = rows(plan.steps).map(record);
            const omitted = rows(plan.omittedTalkTurns ?? []).map(record);
            requireValue(steps.length > 0 && steps.length + omitted.length <= 6);
            let previous = 0;
            for (const turn of omitted) {
              integer(turn.position, 1);
              requireValue(
                plan.kind === "talk" && Number(turn.position) > previous &&
                Number(turn.position) < steps.length + omitted.length &&
                roomActors.has(turn.botId) && !humanIds.has(turn.botId),
              );
              string(turn.botName);
              previous = Number(turn.position);
            }
            for (const [position, step] of steps.entries()) {
              requireValue(step.skipped === undefined || (plan.kind === "talk" &&
                step.skipped === true && step.status === "done"));
              requireValue(
                step.position === position &&
                  roomActors.has(step.botId) &&
                  !humanIds.has(step.botId),
              );
              string(step.botName);
              string(step.task);
              requireValue(
                ["pending", "running", "done", "failed"].includes(
                  String(step.status),
                ),
              );
              const result = messages.get(String(step.resultMessageId));
              requireValue(
                step.resultMessageId === null ||
                  (result && !humanIds.has(result.authorId)),
              );
            }
            for (const step of steps) {
              if (step.authorization === undefined) {
                requireValue(
                  plan.creator_id === human.id && !botOwners.has(step.botId),
                );
                continue;
              }
              const grant = record(step.authorization),
                botOwner = botOwners.get(step.botId) ?? human;
              requireValue(
                plan.creator_id === botOwner.id
                  ? grant.access_mode === "owner"
                  : ["chat", "tools"].includes(String(grant.access_mode)),
              );
              integer(grant.access_revision, 1);
              const member = rows(room.members)
                .map(record)
                .find((m) => m.actorId === step.botId)!;
              requireValue(
                Number(grant.access_revision) <= Number(member.accessRevision),
              );
              requireValue(
                (plan.creator_id === human.id && botOwner.id === human.id) ||
                  grant.botOwnerAuthorization !== undefined,
              );
              validateRequesterAuthorization(
                botOwner.id,
                grant.botOwnerAuthorization,
              );
            }
            validatePlanProgress(plan, steps);
            const notes = rows(plan.note_message_ids);
            requireValue(
              new Set(notes).size === notes.length &&
                notes.every((id) => {
                  const message = messages.get(String(id));
                  return (
                    message !== undefined &&
                    humanIds.has(message.authorId) &&
                    !rows(message.content).some(
                      (block) =>
                        record(block).type === "card" &&
                        record(block).namespace !== "cindy.quote",
                    )
                  );
                }),
            );
            plans.set(plan.id, plan);
          }
        requireValue(
          [...plans.values()].filter((p) =>
            ["proposed", "running", "waiting"].includes(String(p.status)),
          ).length <= 1,
        );
        const planCards = new Set<string>();
        for (const message of messages.values())
          for (const raw of rows(message.content)) {
            const block = record(raw);
            if (block.type === "card" && block.namespace === "cindy.quote") {
              const quote = readBotGroupQuoteCard(block)!;
              const source = messages.get(quote.messageId);
              requireValue(
                source &&
                  BigInt(String(source.seq)) < BigInt(String(message.seq)) &&
                  (source.threadRootId === null ||
                    source.threadRootId === message.threadRootId) &&
                  source.origin !== "system" &&
                  !rows(source.content).some(
                    (b) => record(b).namespace === "cindy.plan",
                  ),
              );
            }
            if (block.type === "card" && block.namespace === "cindy.plan") {
              const planId = String(record(block.data).planId);
              requireValue(
                plans.has(planId) &&
                  !planCards.has(planId) &&
                  message.authorId === plans.get(planId)!.creator_id,
              );
              planCards.add(planId);
            }
          }
        requireValue(planCards.size === plans.size);
        const activePlans = new Set<string>();
        const activeLanes = new Set<string>();
        const executions = new Set<string>();
        for (const rawExecution of rows(room.executions)) {
          const execution = record(rawExecution);
          id(execution.id);
          const source = messages.get(String(execution.source_message_id));
          requireValue(
            !executions.has(execution.id) &&
              execution.conversation_id === room.id &&
              roomActors.has(execution.bot_id) &&
              !humanIds.has(execution.bot_id) &&
              humanIds.has(execution.requester_id) &&
              source !== undefined &&
              source.authorId === execution.requester_id &&
              typeof execution.context_seq === "string" &&
              /^\d{1,16}$/.test(execution.context_seq) &&
              BigInt(execution.context_seq) >= BigInt(String(source.seq)) &&
              BigInt(execution.context_seq) <= BigInt(Number(owner.seq)),
          );
          validateRequesterAuthorization(
            execution.requester_id,
            execution.requesterAuthorization,
          );
          validateJoinedExecution(
            execution as unknown as Execution,
            source as unknown as Message,
          );
          const botOwner = botOwners.get(execution.bot_id) ?? human;
          if (
            botOwner.id !== human.id ||
            execution.botOwnerAuthorization !== undefined
          )
            validateRequesterAuthorization(
              botOwner.id,
              execution.botOwnerAuthorization,
            );
          else requireValue(execution.botOwnerAuthorization === undefined);
          requireValue(
            execution.requester_id === botOwner.id
              ? execution.access_mode === "owner"
              : room.kind === "group" &&
                  ["chat", "tools"].includes(String(execution.access_mode)),
          );
          if (room.kind === "group" && execution.plan_id !== undefined) {
            const plan = plans.get(String(execution.plan_id));
            requireValue(
              plan &&
                plan.source_message_id === execution.source_message_id &&
                execution.roundId === undefined,
            );
            integer(execution.plan_step);
            requireValue(Number(execution.plan_step) < rows(plan.steps).length);
            if (["queued", "running"].includes(String(execution.status))) {
              const step = record(
                rows(plan.steps)[Number(execution.plan_step)],
              );
              requireValue(
                plan.status === "running" &&
                  plan.current_step === execution.plan_step &&
                  step.botId === execution.bot_id &&
                  !activePlans.has(String(plan.id)),
              );
              activePlans.add(String(plan.id));
            }
          } else if (room.kind === "group") {
            const round = rounds.get(String(execution.roundId));
            requireValue(
              round && round.sourceId === execution.source_message_id,
            );
            requireValue(
              canonical(round.requesterAuthorization) ===
                canonical(execution.requesterAuthorization),
            );
            integer(execution.cycle, 1);
            integer(execution.position);
            requireValue(
              Number(execution.cycle) <= Number(round.cycle) &&
                rows(round.botIds).includes(execution.bot_id),
            );
            for (const key of ["continueDiscussion", "delivered"])
              requireValue(
                execution[key] === undefined ||
                  typeof execution[key] === "boolean",
              );
          } else requireValue(source?.seq === execution.context_seq);
          const expectedTarget = resolveBotGroupEffectiveThreadRootId({
            targetThreadRootId: rounds.get(String(execution.roundId))?.replyInThread ? String(source.id) : undefined,
            chatMode: source.entry_mode as BotGroupChatMode | undefined, sourceMessageId: String(source.id),
            sourceThreadRootId: source.threadRootId as string | null,
          });
          // 旧执行没有目标字段；新话题的首帖必须显式锁定目标，防止恢复后漂回主群。
          requireValue(execution.target_thread_root_id === undefined
            ? expectedTarget === source.threadRootId : execution.target_thread_root_id === expectedTarget);
          if (execution.status === "running") {
            const lane = `${execution.bot_id}:${execution.plan_id ? `plan:${execution.plan_id}` : `thread:${expectedTarget ?? "main"}`}`;
            requireValue(!activeLanes.has(lane));
            activeLanes.add(lane);
          }
          executions.add(execution.id);
          integer(execution.epoch);
          integer(execution.leaseUntil);
          integer(execution.access_revision, 1);
          if (execution.attachment_after_seq !== undefined)
            requireValue(
              room.kind === "group" &&
                execution.status !== "queued" &&
                Number(execution.epoch) > 0 &&
                typeof execution.attachment_after_seq === "string" &&
                /^\d{1,16}$/.test(execution.attachment_after_seq) &&
                BigInt(execution.attachment_after_seq) <=
                  BigInt(String(execution.context_seq)),
            );
          requireValue(
            ["queued", "running", "completed", "failed", "cancelled"].includes(
              String(execution.status),
            ),
          );
          date(execution.created_at);
          date(execution.updated_at);
          requireValue(
            execution.stopRequested === undefined ||
              (execution.stopRequested === true &&
                execution.status === "running" &&
                execution.plan_id === undefined),
          );
          if (
            execution.output_message_id !== undefined &&
            execution.output_message_id !== null
          ) {
            const output = messages.get(String(execution.output_message_id));
            requireValue(
              execution.status === "completed" &&
                output?.authorId === execution.bot_id &&
                output?.threadRootId === expectedTarget,
            );
          }
          if (execution.status === "running")
            for (const key of ["executorId", "deviceId", "sessionId"])
              string(execution[key]);
        }
        if (room.kind === "group") {
          if (room.dissolved_at !== null) {
            date(room.dissolved_at);
            requireValue(
              room.archived &&
                rows(room.members)
                  .map(record)
                  .some(
                    (member) =>
                      member.actorId === room.dissolved_by &&
                      member.role === "owner" &&
                      member.state === "joined",
                  ) &&
                rows(room.rounds)
                  .map(record)
                  .every(
                    (round) =>
                      round.cancelled === true &&
                      round.deferredUntil === undefined,
                  ) &&
                rows(room.executions)
                  .map(record)
                  .every(
                    (execution) =>
                      !["queued", "running"].includes(String(execution.status)),
                  ) &&
                [...plans.values()].every(
                  (plan) =>
                    !["proposed", "running", "waiting"].includes(
                      String(plan.status),
                    ),
                ) &&
                rows(room.invitations ?? [])
                  .map(record)
                  .every((invite) => invite.revokedAt !== null),
            );
          } else
            requireValue(
              room.dissolved_by === undefined || room.dissolved_by === null,
            );
        }
        requireValue(
          [...plans.values()].every(
            (plan) =>
              plan.status !== "running" || activePlans.has(String(plan.id)),
          ),
        );
      }
      const receipts = Object.entries(record(owner.receipts));
      requireValue(receipts.length <= 20000);
      for (const [key, value] of receipts) {
        const receipt = record(value);
        requireValue(
          /^[a-f\d]{64}$/.test(key) &&
            typeof receipt.digest === "string" &&
            /^[a-f\d]{64}$/.test(receipt.digest) &&
            Object.hasOwn(receipt, "result"),
        );
      }
      let previousSeq = 0;
      const changes = rows(owner.changes);
      requireValue(changes.length <= 2000);
      for (const rawChange of changes) {
        const change = record(rawChange);
        string(change.seq);
        string(change.scope);
        string(change.type);
        string(change.entityId);
        const seq = Number(change.seq);
        integer(seq, 1);
        requireValue(
          seq > previousSeq &&
            seq <= owner.seq &&
            (change.scope === `actor:${human.id}` ||
              [...roomIds].some((id) => change.scope === `conversation:${id}`)),
        );
        previousSeq = seq;
        record(change.data);
      }
    }
    // 房间与跨账号成员全部通过校验后，再核对个人投影的历史成员资格。
    for (const [ownerKey, rawOwner] of Object.entries(owners)) {
      const owner = record(rawOwner);
      if (owner.conversationList === undefined) continue;
      for (const [roomId, rawRow] of Object.entries(
        record(owner.conversationList),
      )) {
        id(roomId);
        const row = record(rawRow);
        requireValue(
          row.conversationId === roomId &&
            typeof row.hidden === "boolean" &&
            hasListMembership(value as State, ownerKey, roomId),
        );
        integer(row.revision, 1);
      }
    }
  } catch {
    throw new CloudError(500, "INVALID_STORE");
  }
}
