import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { Actor, GroupRoom, Invitation, Owner, State } from "./state.ts";
import { groupMember } from "./groups.ts";
import {
  canMemberUseBotGroupInvitePermission, chatGroupCanInviteBots,
  resolveBotGroupBotInvitePermission, resolveBotGroupMemberInvitePermission,
} from "./upstream/groupJoin.ts";
import { memberIdentity } from "./sharedGroups.ts";
import type { ModelRoomRef } from "./modelStorage.ts";
import { hash, requireValue, text } from "./store.ts";
import {
  accountGeneration,
  type InvitationAccountProof,
} from "./invitationAccount.ts";

export interface InvitationPolicy {
  /** null 为长期可复用；有限期链接为单次，匹配旧客户端显示合同。 */
  lifetimeMs: number | null;
}
export function invitationToken(s: State, invite: Invitation) {
  requireValue(s.invitationSecret, 500, "INVALID_STORE");
  return createHmac("sha256", Buffer.from(s.invitationSecret, "hex"))
    .update(invite.id)
    .digest("base64url");
}
export function tokenHash(token: unknown) {
  requireValue(typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token));
  return hash(token);
}
/** 只检查申请人名下仍在群内的角色。既有群的策略在回退到兼容版后也必须执行。 */
export function requireBotInvitePermission(room: GroupRoom, account: Owner) {
  const permission = resolveBotGroupBotInvitePermission({ botInvitePermission: room.bot_invite_permission });
  if (permission === "all_members") return;
  const self = account.human.id;
  const roles = room.members.filter(m => m.state === "joined" && (
    m.actorId === self || account.actors.some(bot => bot.id === m.actorId && !bot.disabled)
  )).map(m => ({ id: m.actorId, ownerActorId: self, state: m.state, role: m.role }));
  requireValue(chatGroupCanInviteBots(roles, self, permission), 403, "BOT_INVITE_FORBIDDEN");
}

export function setBotInvitePermission(room: GroupRoom, permission: unknown) {
  if (permission === undefined) return;
  requireValue(permission === "all_members" || permission === "managers_only");
  room.bot_invite_permission = permission;
}

export function setMemberInvitePermission(
  r: GroupRoom, permission: unknown, legacy: unknown, now: number,
) {
  if (permission === undefined && legacy === undefined) return;
  requireValue(permission === undefined || permission === "managers_only" || permission === "all_members" || permission === "org_members");
  requireValue(legacy === undefined || typeof legacy === "boolean");
  requireValue(permission === undefined || legacy === undefined || legacy === (permission === "all_members"));
  const mode = resolveBotGroupMemberInvitePermission({
    memberInvitePermission: permission, allowMemberInvites: legacy,
  });
  requireValue(mode !== "org_members", 501, "UNSUPPORTED_CAPABILITY");
  if (mode === "managers_only" && r.memberInvitePermission === "all_members") {
    // 关闭后重新开启不能复活普通成员的旧链接及待审批申请。
    for (const invite of r.invitations ?? []) {
      if (groupMember(r, invite.inviterId).role !== "member") continue;
      invite.revokedAt ??= new Date(now).toISOString();
      delete invite.pending;
    }
  }
  r.memberInvitePermission = mode;
}

function requireInviteRole(r: GroupRoom, a: Actor, permission: "managers_only" | "all_members") {
  requireValue(
    !a.disabled && !r.archived && !r.dissolved_at,
    409,
    "INVITATION_UNAVAILABLE",
  );
  const member = groupMember(r, a.id);
  requireValue(
    member.state === "joined" && canMemberUseBotGroupInvitePermission(member, permission),
    403,
    "ROLE_REQUIRED",
  );
}
export function inviteManager(r: GroupRoom, a: Actor) {
  requireInviteRole(r, a, "managers_only");
}
/** 只扩大邀请链接的签发权限，不授予审批或管理他人链接的权限。 */
export function inviteIssuer(r: GroupRoom, a: Actor) {
  requireInviteRole(r, a, a.kind === "human" ? r.memberInvitePermission ?? "managers_only" : "managers_only");
}
export function createInvitation(
  s: State,
  r: GroupRoom,
  a: Actor,
  p: CloudPrincipal,
  now: number,
  policy: InvitationPolicy,
  issuerAuthorization: InvitationAccountProof,
): Invitation {
  inviteIssuer(r, a);
  requireValue((r.invitations?.length ?? 0) < 100, 507, "INVITATION_LIMIT");
  s.invitationSecret ??= randomBytes(32).toString("hex");
  r.region ??= p.region;
  const invite: Invitation = {
    issuerAuthorization: { ...issuerAuthorization },
    id: randomUUID(),
    tokenHash: "",
    inviterId: a.id,
    inviterRevision: groupMember(r, a.id).accessRevision,
    expiresAt:
      policy.lifetimeMs === null
        ? null
        : new Date(now + policy.lifetimeMs).toISOString(),
    reusable: policy.lifetimeMs === null,
    revokedAt: null,
    usedBy: null,
  };
  invite.tokenHash = hash(invitationToken(s, invite));
  (r.invitations ??= []).push(invite);
  return invite;
}
/** 发行人来自当前房间的持久成员归属；接受者不能选择待查账户。 */
export function invitationAccount(
  s: State,
  o: Owner,
  r: GroupRoom,
  invite: Invitation,
) {
  return {
    ownerId: memberIdentity(s, o, r, invite.inviterId).owner.human.externalId,
    region: r.region!,
  };
}
export function verifyInvitationAccount(
  s: State,
  o: Owner,
  r: GroupRoom,
  invite: Invitation,
  proof: InvitationAccountProof | undefined,
) {
  const account = invitationAccount(s, o, r, invite);
  accountGeneration(proof, account);
  requireValue(invite.issuerAuthorization, 409, "INVITATION_REISSUE_REQUIRED");
  requireValue(
    invite.issuerAuthorization.ownerId === account.ownerId &&
      invite.issuerAuthorization.region === account.region,
    409,
    "INVITATION_UNAVAILABLE",
  );
  accountGeneration(proof, account, invite.issuerAuthorization.generation);
}
export function findInvitation(
  s: State, p: CloudPrincipal, token: unknown,
  roomRefs?: (digest: string) => readonly ModelRoomRef[],
) {
  const digest = tokenHash(token);
  const candidates = roomRefs ? roomRefs(digest).map(ref => {
    const o = s.owners[ref.ownerKey]!;
    return { o, r: o.rooms.find(room => room.id === ref.roomId)! };
  }) : Object.values(s.owners).flatMap(o => o.rooms.map(r => ({ o, r })));
  for (const { o, r } of candidates) {
      if (r.kind !== "group" || r.region !== p.region) continue;
      const invite = r.invitations?.find((i) => i.tokenHash === digest);
      if (invite) {
        requireValue(
          !memberIdentity(s, o, r, invite.inviterId).actor.disabled,
          409,
          "INVITATION_UNAVAILABLE",
        );
        return { o, r, invite };
      }
  }
  requireValue(false, 404, "INVITATION_NOT_FOUND");
}
export function activeInvitation(r: GroupRoom, invite: Invitation, now: number) {
  return !r.archived && !r.dissolved_at && !invite.revokedAt &&
    (invite.expiresAt === null || Date.parse(invite.expiresAt) > now) &&
    r.members.some(m => m.actorId === invite.inviterId && m.state === "joined" &&
      m.accessRevision === invite.inviterRevision &&
      canMemberUseBotGroupInvitePermission(m, r.memberInvitePermission ?? "managers_only"));
}
export function availableInvitation(
  r: GroupRoom,
  invite: Invitation,
  a: Actor,
  now: number,
) {
  const member = r.members.find((m) => m.actorId === a.id);
  const usable =
    invite.reusable ||
    invite.usedBy === null ||
    (invite.usedBy === a.id && member?.state === "joined");
  requireValue(
    activeInvitation(r, invite, now) && usable && member?.state !== "banned",
    409,
    "INVITATION_UNAVAILABLE",
  );
}
export function previewInvitation(
  s: State,
  o: Owner,
  r: GroupRoom,
  invite: Invitation,
  a: Actor,
) {
  return {
    groupId: r.id,
    name: r.name,
    inviterName: memberIdentity(s, o, r, invite.inviterId).actor.name,
    expiresAt: invite.expiresAt,
    reusable: invite.reusable,
    joined: r.members.some((m) => m.actorId === a.id && m.state === "joined"),
  };
}
export function joinInvitation(
  r: GroupRoom,
  invite: Invitation,
  a: Actor,
  applicantOwner: string,
) {
  requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
  let member = r.members.find((m) => m.actorId === a.id);
  if (member?.state === "joined") return false;
  requireValue(
    r.members.filter((m) => m.state === "joined").length < 7,
    409,
    "MEMBER_LIMIT",
  );
  if (!member) {
    member = {
      actorId: a.id,
      foreignOwner: applicantOwner,
      state: "left",
      role: "member",
      accessRevision: 0,
      nickname: null,
    };
    r.members.push(member);
  }
  member.state = "joined";
  member.role = "member";
  member.accessRevision++;
  invite.usedBy ??= a.id;
  r.revision++;
  return true;
}
export function inviteBody(b: Record<string, unknown>, fields: string[]) {
  requireValue(Object.keys(b).every((key) => fields.includes(key)));
  if (fields.includes("operationId"))
    requireValue(/^[a-zA-Z0-9_.:-]{8,160}$/.test(text(b.operationId, 160)));
}
