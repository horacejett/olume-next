// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.206 ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87
// 摘取 packages/maker-shared/src/botGroupChat.ts 的入群规则、类型及备注规范化，保留原实现。
export const BOT_GROUP_JOIN_REQUEST_NOTE_MAX_CHARS = 200;
export const BOT_GROUP_JOIN_REQUEST_REASON_MAX_CHARS = 120;
export type BotGroupJoinVerification = 'open' | 'external_approval' | 'approval_required' | 'closed';
export type BotGroupInvitePermission = 'managers_only' | 'org_members' | 'all_members';
export function resolveBotGroupMemberInvitePermission(input: {
  memberInvitePermission?: BotGroupInvitePermission | null;
  allowMemberInvites?: boolean;
}): BotGroupInvitePermission {
  if (input.memberInvitePermission === 'managers_only' || input.memberInvitePermission === 'org_members' || input.memberInvitePermission === 'all_members') {
    return input.memberInvitePermission;
  }
  return input.allowMemberInvites === true ? 'all_members' : 'managers_only';
}
export function resolveBotGroupBotInvitePermission(input: {
  botInvitePermission?: BotGroupInvitePermission | null;
  isOrgGroup?: boolean;
}): BotGroupInvitePermission {
  if (input.botInvitePermission === 'managers_only' || input.botInvitePermission === 'org_members' || input.botInvitePermission === 'all_members') {
    return input.botInvitePermission;
  }
  return input.isOrgGroup ? 'org_members' : 'all_members';
}
export function canMemberUseBotGroupInvitePermission(
  member: { role?: string; external?: boolean } | undefined,
  permission: BotGroupInvitePermission,
): boolean {
  if (!member) return false;
  if (member.role === 'owner' || member.role === 'admin') return true;
  if (permission === 'all_members') return true;
  if (permission === 'org_members') return member.external !== true;
  return false;
}
export function normalizeBotGroupJoinNote(value: unknown, maxChars = BOT_GROUP_JOIN_REQUEST_NOTE_MAX_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const chars = Array.from(trimmed);
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') : trimmed;
}

// 同版 packages/maker-shared/src/botGroupPresentation.ts，沿用拥有管理员 BOT 时的邀请规则。
export function chatGroupManagementActor<M extends { id: string; ownerActorId: string; state: string; role: string }>(
  members: readonly M[], selfId: string,
): string | undefined {
  const eligible = members.filter(member => member.ownerActorId === selfId && member.state === 'joined'
    && (member.role === 'owner' || member.role === 'admin'));
  return (eligible.find(member => member.role === 'owner')
    ?? eligible.find(member => member.id === selfId) ?? eligible[0])?.id;
}

export function chatGroupInvitationActor<M extends { id: string; ownerActorId: string; state: string; role: string; external?: boolean }>(
  members: readonly M[], selfId: string, allowOrPermission: boolean | BotGroupInvitePermission,
): string | undefined {
  const manager = chatGroupManagementActor(members, selfId);
  if (manager) return manager;
  const permission: BotGroupInvitePermission = typeof allowOrPermission === 'boolean'
    ? (allowOrPermission ? 'all_members' : 'managers_only')
    : allowOrPermission;
  if (permission === 'managers_only') return undefined;
  const eligible = members.filter(member => member.ownerActorId === selfId && member.state === 'joined');
  const selfMember = eligible.find(member => member.id === selfId) ?? eligible[0];
  if (!selfMember || !canMemberUseBotGroupInvitePermission(selfMember, permission)) return undefined;
  return selfMember.id;
}

export function chatGroupCanInviteBots<M extends { id: string; ownerActorId: string; state: string; role: string; external?: boolean }>(
  members: readonly M[], selfId: string, permission: BotGroupInvitePermission,
): boolean {
  if (chatGroupManagementActor(members, selfId)) return true;
  const eligible = members.filter(member => member.ownerActorId === selfId && member.state === 'joined');
  const selfMember = eligible.find(member => member.id === selfId) ?? eligible[0];
  return canMemberUseBotGroupInvitePermission(selfMember, permission);
}
