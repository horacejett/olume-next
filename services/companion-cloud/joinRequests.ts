// 依据 v0.1.206 chatServerGroupCore、chatServerInvitations.test 和移动 chatServerClient 的公开合同适配。
import { randomUUID } from "node:crypto";
import { changeGroupMember } from "./groups.ts";
import { accountGeneration, readInvitationAccountProof, type ReadAccountAuthorization } from "./invitationAccount.ts";
import { memberIdentity } from "./sharedGroups.ts";
import { activeInvitation, availableInvitation, invitationAccount, inviteBody, verifyInvitationAccount } from "./invitations.ts";
import type { Actor, GroupRoom, Invitation, Owner, PendingJoin, State } from "./state.ts";
import { requireValue } from "./store.ts";
import { BOT_GROUP_JOIN_REQUEST_REASON_MAX_CHARS, normalizeBotGroupJoinNote } from "./upstream/groupJoin.ts";

// 上游联验样例为七天。短期链接先过期时申请随之失效，不能延长授权。
const lifetime = 7 * 86400_000;

export function needsApproval(room: GroupRoom) {
  return room.join_verification === "approval_required" || room.join_verification === "external_approval";
}

export function setVerification(room: GroupRoom, mode: unknown) {
  requireValue(mode === "open" || mode === "approval_required" || mode === "external_approval" || mode === "closed");
  if (room.join_verification === mode) return;
  // 规则变更不自动批准旧申请，重新打开也不复活。
  for (const invite of room.invitations ?? []) delete invite.pending;
  room.join_verification = mode;
}

function active(room: GroupRoom, link: Invitation, now: number) {
  return needsApproval(room) && (link.reusable || link.usedBy === null) && activeInvitation(room, link, now);
}

export function* pendingJoins(room: GroupRoom, now: number) {
  for (const link of room.invitations ?? []) {
    if (!link.pending || !active(room, link, now)) continue;
    for (const item of link.pending) {
      if (Date.parse(item.expiresAt) > now) yield { link, item };
    }
  }
}

export function pendingById(room: GroupRoom, id: string, now: number) {
  for (const entry of pendingJoins(room, now)) if (entry.item.id === id) return entry;
}

export function removePending(room: GroupRoom, actorId: string, now: number) {
  for (const link of room.invitations ?? []) {
    if (!link.pending) continue;
    const keep = active(room, link, now)
      ? link.pending.filter(i => i.actorId !== actorId && Date.parse(i.expiresAt) > now)
      : [];
    if (keep.length) link.pending = keep;
    else delete link.pending;
  }
}

export function ownPending(room: GroupRoom, actor: Actor, generation: number, now: number) {
  for (const { item } of pendingJoins(room, now))
    if (item.actorId === actor.id && item.generation === generation) return item;
}

export function submitJoin(room: GroupRoom, link: Invitation, actor: Actor, ownerKey: string,
  generation: number, note: unknown, now: number) {
  requireValue(needsApproval(room), 409, "JOIN_DISABLED");
  requireValue(note === undefined || typeof note === "string");
  const previous = ownPending(room, actor, generation, now);
  if (previous) return { item: previous, created: false };
  removePending(room, actor.id, now);
  const normalized = normalizeBotGroupJoinNote(note);
  const item: PendingJoin = {
    id: randomUUID(), actorId: actor.id, ownerKey, generation, displayName: actor.name,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.min(now + lifetime, link.expiresAt ? Date.parse(link.expiresAt) : Infinity)).toISOString(),
    ...(normalized ? { note: normalized } : {}),
  };
  (link.pending ??= []).push(item);
  return { item, created: true };
}

function cursor(item: PendingJoin) {
  return item.createdAt + ":" + item.id;
}
export function joinPage(room: GroupRoom, query: URLSearchParams, now: number) {
  const limit = Number(query.get("limit") ?? 20);
  const before = query.get("before");
  requireValue([...query.keys()].every(key => ["before", "status", "limit"].includes(key)) &&
    (query.get("status") ?? "pending") === "pending" && Number.isInteger(limit) && limit > 0 && limit <= 100 &&
    (before === null || /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z:[a-f0-9-]{36}$/.test(before)));
  const page = [...pendingJoins(room, now)].map(({ item }) => item)
    .filter(item => !before || cursor(item) < before)
    .sort((a, b) => cursor(a) < cursor(b) ? 1 : -1);
  const hasMore = page.length > limit;
  const requests = page.slice(0, limit).map(({ id, actorId, displayName, note, createdAt, expiresAt }) => ({
    id, groupId: room.id, status: "pending", actorId, displayName, sourceKind: "invite_link",
    ...(note ? { note } : {}), createdAt, expiresAt,
  }));
  return { requests, hasMore, nextBefore: hasMore ? cursor(page[limit - 1]!) : null };
}

export function decideJoin(state: State, host: Owner, room: GroupRoom, manager: Actor, requestId: string,
  body: Record<string, unknown>, read: ReadAccountAuthorization | undefined, now: number) {
  inviteBody(body, ["operationId", "decision", "reason"]);
  const { decision, reason } = body;
  requireValue(decision === "approve" || decision === "reject" || decision === "reject_and_ban");
  requireValue(reason === undefined || (typeof reason === "string" && Array.from(reason).length <= BOT_GROUP_JOIN_REQUEST_REASON_MAX_CHARS));
  const found = pendingById(room, requestId, now);
  requireValue(found, 409, "JOIN_REQUEST_ALREADY_DECIDED");
  const { link, item } = found;
  const applicant = state.owners[item.ownerKey];
  requireValue(room.region && applicant && !applicant.human.disabled && applicant.human.id === item.actorId,
    409, "INVITATION_UNAVAILABLE");
  const target = applicant.human;
  const member = room.members.find(m => m.actorId === target.id);
  requireValue(member?.state !== "joined", 409, "JOIN_REQUEST_ALREADY_DECIDED");
  // 同步事务内重验两方，审批人不能用自己的授权代次代替申请人或邀请人的代次。
  const account = { ownerId: target.externalId, region: room.region };
  accountGeneration(readInvitationAccountProof(read, account), account, item.generation);
  requireValue(!memberIdentity(state, host, room, link.inviterId).actor.disabled, 409, "INVITATION_UNAVAILABLE");
  const issuer = invitationAccount(state, host, room, link);
  verifyInvitationAccount(state, host, room, link, readInvitationAccountProof(read, issuer));
  availableInvitation(room, link, target, now);
  removePending(room, target.id, now);
  if (decision === "reject_and_ban") {
    if (!member) room.members.push({
      actorId: target.id, state: "left", role: "member", accessRevision: 0, nickname: null,
      ...(host !== applicant ? { foreignOwner: item.ownerKey } : {}),
    });
    changeGroupMember(host, room, manager, { actorId: target.id, action: "ban" }, target, applicant);
  }
  return { link, item, target, approve: decision === "approve" };
}
