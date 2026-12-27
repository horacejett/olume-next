/**
 * 伙伴群聊的纯展示判定，Desktop 与手机共用（docs/product-rules/bot-group-chat.md）：
 * 排序、成员名单、轮次标记与分工（安排、下一步、交接文件）的判定，以及提示 / 报错
 * 该用哪一句文案（各端按自己的 i18n 命名空间拼 key）。只依赖群聊契约，不碰 React 与 IPC。
 */
import { RichAnswerStream, splitRichAnswer, richMarkdown, richString, richLabel, richResolvedValues, richChart, richOptions, richCalculationUnavailable } from './richAnswer.js';
import {
  isBotGroupPlanOpen,
  canMemberUseBotGroupInvitePermission,
  type BotGroupInvitePermission,
  type BotGroupDetail,
  type BotGroupErrorCode,
  type BotGroupExecutionFailureView,
  type BotGroupMemberView,
  type BotGroupMessageView,
  type BotGroupNoticeCode,
  type BotGroupPlanStepView,
  type BotGroupPlanView,
  type BotGroupReplyMode,
  type BotGroupSummary,
} from './botGroupChat.js';

import { filterBotGroupMentionCandidates } from './botGroupMentions.js';

export const BOT_GROUP_ORG_SEPARATOR = ' · ';

export function chatGroupHumanDisplayName(member: {
  name: string;
  actorKind?: string;
  kind?: string;
  nickname?: string | null;
  orgName?: string | null;
  showOrgName?: boolean;
}): string {
  const name = member.name.trim();
  const kind = member.actorKind ?? member.kind;
  if (kind && kind !== 'human') return name;
  if (member.nickname?.trim() || member.showOrgName !== true) return name;
  const org = member.orgName?.trim();
  if (!org) return name;
  const suffix = `${BOT_GROUP_ORG_SEPARATOR}${org}`;
  return name.endsWith(suffix) ? name : `${name}${suffix}`;
}

export function chatGroupOwnedCompanionLabels(
  member: Pick<BotGroupMemberView, 'actorKind' | 'assistant' | 'isOwned' | 'ownerName' | 'name' | 'nickname' | 'displayName'>,
): string[] {
  const owner = member.actorKind === 'bot' && member.assistant !== true ? member.ownerName?.trim() : '';
  if (!owner) return [];
  const name = member.name.trim();
  const raw = member.nickname?.trim() || member.displayName?.trim();
  return raw === name || !name.endsWith(` (${owner})`) ? [chatGroupQualifiedName(name, owner)] : [];
}

export function chatGroupMentionRoster(
  members: readonly BotGroupMemberView[], conversationKind?: 'direct', assistantEnabled = true,
): Array<BotGroupMemberView & { aliases?: string[] }> {
  const roster: Array<BotGroupMemberView & { aliases?: string[] }> = [];
  for (const member of members) {
    if ((conversationKind === 'direct' && member.isSelf) || (!assistantEnabled && member.assistant)) continue;
    const name = chatGroupHumanDisplayName(member);
    const aliases = chatGroupOwnedCompanionLabels(member);
    const displayMember = name === member.name ? member : { ...member, name, displayName: member.name };
    roster.push(aliases.length ? { ...displayMember, aliases } : displayMember);
  }
  return roster;
}

export function canMentionBotGroupMember(
  member: BotGroupMemberView | null | undefined,
  options: { assistantEnabled?: boolean; direct?: boolean; readOnly?: boolean } = {},
): member is BotGroupMemberView {
  if (!member || options.direct || options.readOnly) return false;
  if (member.isSelf === true) return false;
  if (member.assistant === true && !options.assistantEnabled) return false;
  return isActiveBotGroupMember(member) && Boolean(member.botId && member.name.trim());
}

export function botGroupMentionMemberRoleBadge(
  member: Pick<BotGroupMemberView, 'actorKind' | 'assistant' | 'role'>,
): 'owner' | 'admin' | 'buddy' | 'assistant' | null {
  if (member.assistant) return 'assistant';
  if (member.actorKind === 'bot') return 'buddy';
  return member.role === 'owner' || member.role === 'admin' ? member.role : null;
}

export type BotGroupMentionOption = {
  label: string;
  dividerBefore?: boolean;
  recommended?: 'thread' | 'recent';
} & (
  | { kind: 'all' | 'allBots' }
  | {
      kind: 'member';
      member: BotGroupMemberView;
      badge?: ReturnType<typeof botGroupMentionMemberRoleBadge>;
      ownBuddy?: true;
    }
);

export interface BotGroupMentionContextMessage {
  id?: string;
  authorBotId?: string | null;
  authorName?: string;
  authorKind?: string;
  isSelf?: boolean;
  deleted?: boolean;
  kind?: string;
  mentions?: { all: boolean; allBots?: boolean; botIds: string[] };
  title?: string | null;
  content?: string;
  quote?: { messageId?: string; authorName?: string } | null;
  threadPreview?: {
    replies?: ReadonlyArray<{ authorBotId?: string | null }>;
  };
}

export interface BotGroupMentionContextInput {
  mode?: 'group' | 'thread';
  messages?: readonly BotGroupMentionContextMessage[];
  rootMessage?: BotGroupMentionContextMessage | null;
  quoteAuthorBotId?: string | null;
  quoteMessageId?: string | null;
  quoteAuthorName?: string | null;
  activeSpeakerIds?: readonly (string | null | undefined)[];
  topicText?: string | null;
}

const MAX_THREAD_CONTEXT_MENTIONS = 8;
const MAX_GROUP_CONTEXT_MENTIONS = 6;
const MAX_THREAD_CONTEXT_MESSAGES = 50;
const MAX_GROUP_CONTEXT_MESSAGES = 20;
const ASCII_SUBJECT_LABEL_RE = /^[a-z0-9_.\s-]+$/i;
const ASCII_WORD_CHAR_RE = /[a-z0-9_]/i;

function normalizeMentionSubject(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

function memberPlainSubjectNames(member: BotGroupMemberView): string[] {
  const names: string[] = [];
  const raw = member.name.trim();
  const suffix = member.actorKind === 'human' && member.showOrgName && member.orgName
    ? `${BOT_GROUP_ORG_SEPARATOR}${member.orgName.trim()}`
    : member.actorKind === 'bot' && member.ownerName?.trim()
      ? ` (${member.ownerName.trim()})`
      : '';
  const base = suffix && raw.endsWith(suffix) ? raw.slice(0, -suffix.length).trim() : raw;
  for (const candidate of [base, member.nickname?.trim(), member.displayName?.trim()]) {
    if (!candidate) continue;
    const normalized = normalizeMentionSubject(candidate);
    if (Array.from(normalized).length >= 2 && !names.includes(normalized)) {
      names.push(normalized);
    }
  }
  return names;
}

function textMentionsSubjectLabel(text: string, label: string): boolean {
  if (!text || !label) return false;
  if (!ASCII_SUBJECT_LABEL_RE.test(label)) return text.includes(label);
  let start = text.indexOf(label);
  while (start >= 0) {
    const before = start > 0 ? text[start - 1] ?? '' : '';
    const after = text[start + label.length] ?? '';
    if (!ASCII_WORD_CHAR_RE.test(before) && !ASCII_WORD_CHAR_RE.test(after)) return true;
    start = text.indexOf(label, start + 1);
  }
  return false;
}

export function collectBotGroupMentionContextIds(
  members: readonly BotGroupMemberView[],
  context?: BotGroupMentionContextInput | null,
): string[] {
  if (!context || members.length === 0) return [];
  const mode = context.mode === 'thread' ? 'thread' : 'group';
  const limit = mode === 'thread' ? MAX_THREAD_CONTEXT_MENTIONS : MAX_GROUP_CONTEXT_MENTIONS;
  const byId = new Map<string, BotGroupMemberView>();
  const activeMembers: BotGroupMemberView[] = [];
  for (const member of members) {
    if (!isActiveBotGroupMember(member)) continue;
    activeMembers.push(member);
    if (member.isSelf === true) continue;
    byId.set(member.botId, member);
    if (member.actorId && member.actorId !== member.botId) byId.set(member.actorId, member);
  }
  if (byId.size === 0) return [];

  const ordered: string[] = [];
  const seen = new Set<string>();
  const addId = (rawId: string | null | undefined) => {
    if (!rawId || ordered.length >= limit) return;
    const member = byId.get(rawId);
    if (!member || seen.has(member.botId)) return;
    seen.add(member.botId);
    ordered.push(member.botId);
  };

  const rawMessages = context.messages ?? [];
  const root = context.rootMessage && context.rootMessage.deleted !== true ? context.rootMessage : null;
  const messageAuthorById = new Map<string, string>();
  for (const message of rawMessages) {
    if (message.id && message.authorBotId) messageAuthorById.set(message.id, message.authorBotId);
  }
  if (root?.id && root.authorBotId) messageAuthorById.set(root.id, root.authorBotId);

  const uniqueMemberByExactName = new Map<string, string | null>();
  for (const member of activeMembers) {
    for (const raw of [member.name, member.displayName, member.nickname]) {
      if (!raw) continue;
      const key = normalizeMentionSubject(raw);
      if (!key) continue;
      const existing = uniqueMemberByExactName.get(key);
      if (existing === undefined) uniqueMemberByExactName.set(key, member.isSelf === true ? null : member.botId);
      else if (existing !== member.botId) uniqueMemberByExactName.set(key, null);
    }
  }
  const addQuote = (quote?: { messageId?: string | null; authorName?: string | null } | null) => {
    if (!quote) return;
    if (quote.messageId && messageAuthorById.has(quote.messageId)) {
      addId(messageAuthorById.get(quote.messageId));
      return;
    }
    if (quote.authorName) {
      const matched = uniqueMemberByExactName.get(normalizeMentionSubject(quote.authorName));
      if (matched) addId(matched);
    }
  };

  addId(context.quoteAuthorBotId);
  if (context.quoteMessageId || context.quoteAuthorName) {
    addQuote({ messageId: context.quoteMessageId, authorName: context.quoteAuthorName });
  }
  for (const speakerId of context.activeSpeakerIds ?? []) addId(speakerId);

  const scanLimit = mode === 'thread' ? MAX_THREAD_CONTEXT_MESSAGES : MAX_GROUP_CONTEXT_MESSAGES;
  const recentMessages: BotGroupMentionContextMessage[] = [];
  for (let i = rawMessages.length - 1; i >= 0 && recentMessages.length < scanLimit; i -= 1) {
    const message = rawMessages[i]!;
    if (message.deleted === true || message.kind === 'notice') continue;
    recentMessages.push(message);
    addId(message.authorBotId);
    for (const mentionedId of message.mentions?.botIds ?? []) addId(mentionedId);
    addQuote(message.quote);
    if (mode === 'group' && message.threadPreview?.replies?.length) {
      for (let j = message.threadPreview.replies.length - 1; j >= 0; j -= 1) {
        addId(message.threadPreview.replies[j]?.authorBotId);
      }
    }
  }

  if (root) {
    addId(root.authorBotId);
    for (const mentionedId of root.mentions?.botIds ?? []) addId(mentionedId);
  }

  if (ordered.length < limit) {
    const subjectTexts: string[] = [];
    const pushText = (value: string | null | undefined) => {
      if (!value) return;
      const normalized = normalizeMentionSubject(value);
      if (normalized) subjectTexts.push(normalized);
    };
    if (mode === 'thread') {
      pushText(root?.title);
      pushText(root?.content);
      for (const message of recentMessages.slice(0, 3)) {
        pushText(message.title);
        pushText(message.content);
      }
    } else {
      pushText(context.topicText);
      for (const message of recentMessages.slice(0, 5)) {
        pushText(message.title);
        pushText(message.content);
      }
    }

    if (subjectTexts.length > 0) {
      const labelOwners = new Map<string, Set<string>>();
      const memberLabels = new Map<string, string[]>();
      for (const member of activeMembers) {
        if (member.assistant === true) continue;
        const labels = memberPlainSubjectNames(member);
        memberLabels.set(member.botId, labels);
        for (const label of labels) {
          let owners = labelOwners.get(label);
          if (!owners) {
            owners = new Set();
            labelOwners.set(label, owners);
          }
          owners.add(member.botId);
        }
      }

      const uniqueMatchers: Array<{ botId: string; labels: string[] }> = [];
      for (const member of activeMembers) {
        if (member.isSelf === true || member.assistant === true || seen.has(member.botId)) continue;
        const labels = (memberLabels.get(member.botId) ?? []).filter(label => (labelOwners.get(label)?.size ?? 0) === 1);
        if (labels.length > 0) uniqueMatchers.push({ botId: member.botId, labels });
      }

      for (const text of subjectTexts) {
        if (ordered.length >= limit) break;
        for (const matcher of uniqueMatchers) {
          if (ordered.length >= limit) break;
          if (seen.has(matcher.botId)) continue;
          if (matcher.labels.some(label => textMentionsSubjectLabel(text, label))) {
            addId(matcher.botId);
          }
        }
      }
    }
  }

  return ordered;
}

function buildMentionMemberOption(
  member: BotGroupMemberView,
  recommended?: 'thread' | 'recent',
): BotGroupMentionOption {
  const badge = botGroupMentionMemberRoleBadge(member);
  const ownBuddy = badge === 'buddy' && member.isOwned === true ? true : undefined;
  return {
    kind: 'member',
    label: member.name,
    member,
    badge,
    ...(ownBuddy ? { ownBuddy } : {}),
    ...(recommended ? { recommended } : {}),
  };
}

export function botGroupMentionOptions(
  matches: readonly BotGroupMemberView[],
  query: string,
  broadcasts: { all?: string; allBots?: string },
  context?: { mode?: 'group' | 'thread'; contextIds?: readonly string[] },
): BotGroupMentionOption[] {
  const { allBots, all } = broadcasts;
  const trimmed = query.trim();
  const contextIds = context?.contextIds ?? [];
  const contextSet = new Set(contextIds);
  const recKind: 'thread' | 'recent' = context?.mode === 'thread' ? 'thread' : 'recent';

  if (trimmed) {
    const result: BotGroupMentionOption[] = matches.map(member =>
      buildMentionMemberOption(member, contextSet.has(member.botId) ? recKind : undefined),
    );
    const matchedBroadcasts: BotGroupMentionOption[] = [];
    if (allBots && filterBotGroupMentionCandidates(query, [{ name: allBots }]).length) {
      matchedBroadcasts.push({ kind: 'allBots', label: allBots });
    }
    if (all && filterBotGroupMentionCandidates(query, [{ name: all }]).length) {
      matchedBroadcasts.push({ kind: 'all', label: all, ...(matchedBroadcasts.length > 0 ? { dividerBefore: true } : {}) });
    }
    if (matchedBroadcasts.length > 0) {
      if (result.length > 0) matchedBroadcasts[0]!.dividerBefore = true;
      result.push(...matchedBroadcasts);
    }
    return result;
  }

  const recommended: BotGroupMentionOption[] = [];
  if (contextIds.length > 0) {
    const byId = new Map(matches.map(member => [member.botId, member]));
    for (const id of contextIds) {
      const member = byId.get(id);
      if (member) recommended.push(buildMentionMemberOption(member, recKind));
    }
  }
  const recommendedIds = new Set(
    recommended.flatMap(option => (option.kind === 'member' ? [option.member.botId] : [])),
  );

  const priorityBuddies: BotGroupMentionOption[] = [];
  const otherBuddies: BotGroupMentionOption[] = [];
  const others: BotGroupMentionOption[] = [];
  if (all && filterBotGroupMentionCandidates(query, [{ name: all }]).length) {
    others.push({ kind: 'all', label: all });
  }
  for (const member of matches) {
    if (recommendedIds.has(member.botId)) continue;
    const option = buildMentionMemberOption(member);
    if (option.kind !== 'member') continue;
    if (option.badge === 'assistant' || option.ownBuddy) {
      priorityBuddies.push(option);
    } else if (option.badge === 'buddy') {
      otherBuddies.push(option);
    } else {
      others.push(option);
    }
  }
  const buddies: BotGroupMentionOption[] = [...priorityBuddies];
  if (allBots && filterBotGroupMentionCandidates(query, [{ name: allBots }]).length) {
    buddies.push({ kind: 'allBots', label: allBots });
  }
  buddies.push(...otherBuddies);

  const sections = [recommended, buddies, others].filter(section => section.length > 0);
  for (let i = 1; i < sections.length; i += 1) {
    sections[i]![0]!.dividerBefore = true;
  }
  return sections.flat();
}

function botGroupMentionTier(member: BotGroupMemberView): number {
  if (member.assistant) return 0;
  if (member.actorKind === 'bot') return member.isOwned ? 1 : 2;
  if (member.isSelf) return 6;
  if (member.role === 'owner') return 3;
  if (member.role === 'admin') return 4;
  return 5;
}

export function sortBotGroupMentionCandidates(members: readonly BotGroupMemberView[]): BotGroupMemberView[] {
  return [...members].sort((a, b) => botGroupMentionTier(a) - botGroupMentionTier(b));
}

function chatGroupQualifiedName(name: string, owner: string): string {
  return `${name} (${owner})`;
}

export function canMentionAllInBotGroup(
  group: Pick<BotGroupSummary, 'serverBacked' | 'supportsMemberMentionAll' | 'allowMemberMentionAll' | 'members'> & { conversationKind?: 'direct' },
): boolean {
  if (group.conversationKind === 'direct' || group.serverBacked !== true || group.supportsMemberMentionAll !== true) return true;
  if (group.allowMemberMentionAll === true) return true;
  const self = group.members.find(member => member.isSelf === true);
  return self?.role === 'owner' || self?.role === 'admin';
}

/** Only active members can be mentioned, speak, or keep a group sendable. */
export function isActiveBotGroupMember(member: Pick<BotGroupMemberView, 'status'>): boolean {
  return member.status === 'active';
}

/** UI affordances only; the server must authorize every mutation against current membership. */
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

export function chatGroupTransferCandidates(members: readonly BotGroupMemberView[]): BotGroupMemberView[] {
  const admins: BotGroupMemberView[] = [];
  const others: BotGroupMemberView[] = [];
  for (const member of members) {
    if (member.actorKind !== 'human' || member.isSelf || member.role === 'owner' || !member.actorId) continue;
    if (member.role === 'admin') admins.push(member);
    else others.push(member);
  }
  return [...admins, ...others];
}

export function chatGroupMembership(group: Pick<BotGroupSummary, 'serverBacked' | 'members'>) {
  const self = group.members.find(member => member.isSelf === true);
  const owned = (member: BotGroupMemberView) => member.isOwned === true || member.isSelf === true;
  const owner = group.serverBacked === true && group.members.some(member => owned(member) && member.role === 'owner');
  const manager = owner || (group.serverBacked === true && group.members.some(member => owned(member) && member.role === 'admin'));
  const otherOwner = group.members.some(member => member.isOwned === false && !member.isSelf && member.role === 'owner');
  const canLeave = group.serverBacked === true && !!self?.actorId && (!owner || otherOwner);
  const transferCandidates = owner && !otherOwner ? chatGroupTransferCandidates(group.members) : [];
  const mustTransferToLeave = owner && !otherOwner && !!self?.actorId && transferCandidates.length > 0;
  const mustDissolveToLeave = owner && !otherOwner && transferCandidates.length === 0;
  return { self, owner, manager, canLeave, transferCandidates, mustTransferToLeave, mustDissolveToLeave };
}


/** Latest activity first, like every other chat list. */
export function sortBotGroups(groups: readonly BotGroupSummary[]): BotGroupSummary[] {
  const activityAt = (group: BotGroupSummary) =>
    Math.max(group.lastMessage?.createdAt ?? 0, group.updatedAt, group.createdAt);
  return [...groups].sort(
    (left, right) => activityAt(right) - activityAt(left) || left.id.localeCompare(right.id),
  );
}

export function botGroupMemberNames(
  members: readonly Pick<BotGroupMemberView, 'name'>[],
  separator: string,
): string {
  return members
    .map((member) => member.name.trim())
    .filter(Boolean)
    .join(separator);
}

/** Collapse whitespace so a multi-line message fits a one-line preview. */
export function botGroupPreviewLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The only round-end that may offer 「继续讨论」: the newest one, and only while
 * the host says the round can be continued.
 */
export function continuableRoundEndId(
  messages: readonly Pick<BotGroupMessageView, 'id' | 'kind'>[],
  round: { status: 'idle' | 'running'; canContinue: boolean },
): string | null {
  if (round.status !== 'idle' || !round.canContinue) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.kind === 'round-end') return message.id;
  }
  return null;
}

/** Merge real message pages; current execution state never enters the page cache. */
export function mergeBotGroupMessages(
  older: readonly BotGroupMessageView[],
  latest: readonly BotGroupMessageView[],
): BotGroupMessageView[] {
  const bySequence = new Map<number, BotGroupMessageView>();
  for (const message of [...older, ...latest]) bySequence.set(message.sequence, message);
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
}

/** Bound each HTTP reconciliation request to 100 displayed sources, without truncating loaded history. */
export function botGroupExecutionFailureBatches(sourceIds: readonly string[]): string[][] {
  const unique = [...new Set(sourceIds)];
  const batches: string[][] = [];
  for (let offset = 0; offset < unique.length; offset += 100) batches.push(unique.slice(offset, offset + 100));
  return batches;
}

/** Derive notices once, after pagination, from the latest authorized execution snapshot. */
export function projectBotGroupExecutionFailures(
  messages: readonly BotGroupMessageView[],
  failures: readonly BotGroupExecutionFailureView[] = [],
): BotGroupMessageView[] {
  const bySource = new Map<string, BotGroupExecutionFailureView[]>();
  for (const failure of failures) {
    const entries = bySource.get(failure.sourceMessageId) ?? [];
    entries.push(failure);
    bySource.set(failure.sourceMessageId, entries);
  }
  return messages.flatMap(source => [source, ...(source.deleted ? [] : bySource.get(source.id) ?? []).map((failure): BotGroupMessageView => ({
    id: `execution-failure:${failure.executionId}:${failure.epoch}`, sequence: source.sequence,
    kind: 'notice', authorKind: 'system', authorBotId: failure.botId, authorName: failure.botName,
    content: '', noticeCode: failure.code === 'RUNTIME_TIMEOUT' ? 'member-timeout' : 'member-failed',
    runtimeFailureCode: failure.code, mentions: { all: false, botIds: [] }, planId: failure.planId,
    threadRootId: source.threadRootId ?? null, files: [], attachments: [], createdAt: failure.updatedAt ?? source.createdAt,
  }))]);
}

/** Copy variant for a refused group action; null keeps the caller's own fallback. */
export type BotGroupErrorVariant =
  | 'invalidAttachment'
  | 'attachmentUnavailable'
  | 'attachmentTooLarge'
  | 'mediaUploadFailed'
  | 'authRequired'
  | 'chatUnavailable'
  | 'importPending'
  | 'requestTimeout'
  | 'permissionDenied'
  | 'serviceError'
  | 'groupArchived'
  | 'groupDissolved'
  | 'lifecycleUnavailable'
  | 'lastOwner'
  | 'memberLimit'
  | 'memberUnavailable'
  | 'mentionUnavailable'
  | 'notFound'
  | 'hostNotReady'
  | 'planOpen'
  | 'planClosed'
  | 'topicPostForbidden'
  | 'slowmodeLimited'
  | 'topicLocked'
  | 'topicLockForbidden'
  | 'quoteUnavailable';

const ERROR_VARIANTS: ReadonlyMap<string, BotGroupErrorVariant> = new Map<BotGroupErrorCode, BotGroupErrorVariant>([
  ['INVALID_ATTACHMENT', 'invalidAttachment'],
  ['ATTACHMENT_UNAVAILABLE', 'attachmentUnavailable'],
  ['ATTACHMENT_TOO_LARGE', 'attachmentTooLarge'],
  ['MEDIA_UPLOAD_FAILED', 'mediaUploadFailed'],
  ['AUTH_REQUIRED', 'authRequired'],
  ['CHAT_UNAVAILABLE', 'chatUnavailable'],
  ['IMPORT_PENDING', 'importPending'],
  ['REQUEST_TIMEOUT', 'requestTimeout'],
  ['PERMISSION_DENIED', 'permissionDenied'],
  ['SERVICE_ERROR', 'serviceError'],
  ['GROUP_ARCHIVED', 'groupArchived'],
  ['GROUP_DISSOLVED', 'groupDissolved'],
  ['LIFECYCLE_UNAVAILABLE', 'lifecycleUnavailable'],
  ['LAST_OWNER', 'lastOwner'],
  ['MEMBER_LIMIT', 'memberLimit'],
  ['MEMBER_UNAVAILABLE', 'memberUnavailable'],
  ['MENTION_UNAVAILABLE', 'mentionUnavailable'],
  ['NOT_FOUND', 'notFound'],
  ['HOST_NOT_READY', 'hostNotReady'],
  ['PLAN_OPEN', 'planOpen'],
  ['PLAN_CLOSED', 'planClosed'],
  ['TOPIC_POST_FORBIDDEN', 'topicPostForbidden'],
  ['SLOWMODE_LIMITED', 'slowmodeLimited'],
  ['TOPIC_LOCKED', 'topicLocked'],
  ['TOPIC_LOCK_FORBIDDEN', 'topicLockForbidden'],
  ['QUOTE_UNAVAILABLE', 'quoteUnavailable'],
]);

/** Specific error copy when the host names a cause the user can act on. */
export function botGroupErrorVariant(errorCode: BotGroupErrorCode | null | undefined): BotGroupErrorVariant | null {
  return (errorCode && ERROR_VARIANTS.get(errorCode)) || null;
}

// ---- 分工 (docs/product-rules/bot-group-chat.md §7) --------------------------

/** Merge plan snapshots from an older page under the latest read; the latest wins. */
export function mergeBotGroupPlans(
  older: readonly BotGroupPlanView[],
  latest: readonly BotGroupPlanView[],
): BotGroupPlanView[] {
  const byId = new Map<string, BotGroupPlanView>();
  for (const plan of older) byId.set(plan.id, plan);
  for (const plan of latest) byId.set(plan.id, plan);
  return [...byId.values()];
}

/** The group's open plan with its steps, when the host sent it along with the detail. */
export function openBotGroupPlan(
  group: Pick<BotGroupDetail, 'openPlan' | 'plans'>,
): BotGroupPlanView | null {
  const openId = group.openPlan?.id;
  if (!openId) return null;
  const plan = group.plans.find((candidate) => candidate.id === openId);
  return plan && isBotGroupPlanOpen(plan.status) ? plan : null;
}

/** The step the host reports as current (running, being redone, or last finished / failed). */
export function currentBotGroupPlanStep(plan: BotGroupPlanView): BotGroupPlanStepView | null {
  if (plan.currentStep === null) return null;
  return plan.steps.find((step) => step.position === plan.currentStep) ?? null;
}

export function botGroupPlanStepState(plan: BotGroupPlanView, step: BotGroupPlanStepView) {
  if (plan.kind === 'talk' && step.status === 'running' && plan.status === 'stopped') return 'stopped';
  if (plan.kind === 'talk' && step.status === 'running' && step.executionStatus === 'queued') return 'queued';
  if (plan.kind === 'talk' && step.status === 'done' && step.resultMessageId === null) return 'skipped';
  return step.status;
}

export function canSkipBotGroupPlanStep(plan: BotGroupPlanView, step: BotGroupPlanStepView): boolean {
  if (plan.kind !== 'talk' || plan.canManage !== true || step.canStop !== true || plan.currentStep === null) return false;
  if (plan.supportsPendingSkip === true && ['running', 'waiting'].includes(plan.status)
    && step.position > plan.currentStep && step.status === 'pending') return true;
  return plan.status === 'running' && step.position === plan.currentStep
    && step.status === 'running' && step.executionStatus === 'queued' && !!step.executionId;
}

export type BotGroupPlanFollowUp =
  | { kind: 'continue'; next: BotGroupPlanStepView }
  | { kind: 'retry'; failed: BotGroupPlanStepView };

/**
 * What the timeline offers under a plan that stopped after a step: 「下一步 · 继续」
 * when the step finished and another one waits, 「没做完 · 重试」 when it failed.
 */
export function botGroupPlanFollowUp(plan: BotGroupPlanView | null): BotGroupPlanFollowUp | null {
  if (!plan || plan.status !== 'waiting') return null;
  const current = currentBotGroupPlanStep(plan);
  if (!current) return null;
  if (current.status === 'failed') return { kind: 'retry', failed: current };
  if (current.status !== 'done' && !(plan.kind === 'talk' && current.status === 'skipped')) return null;
  const index = plan.steps.indexOf(current);
  const next = plan.steps.slice(index + 1).find((step) => step.status === 'pending');
  return next ? { kind: 'continue', next } : null;
}

/** Composer copy that follows the open plan (placeholder and the 「安排分工」 gate). */
export type BotGroupComposerPlanState =
  | { kind: 'proposed' }
  | { kind: 'running'; botName: string; talk?: boolean }
  | { kind: 'waiting'; botName: string; stepDone: boolean };

export function botGroupComposerPlanState(plan: BotGroupPlanView | null, replyMode: BotGroupReplyMode = 'all'): BotGroupComposerPlanState | null {
  if (!plan) return null;
  if (plan.status === 'proposed') return { kind: 'proposed' };
  const current = currentBotGroupPlanStep(plan);
  const botName = current?.botName.trim() ?? '';
  // 只有未点名消息确实会交给正在回答的伙伴时，才提示可以补充。
  if (plan.status === 'running' && plan.kind === 'talk') return plan.canAdd === false || replyMode === 'mentioned' ? null : { kind: 'running', botName, talk: true };
  if (plan.status === 'running') return { kind: 'running', botName };
  // A queue waiting for 继续 takes a new request, not changes to the last answer (bot-group-chat.md §4.0).
  if (plan.status === 'waiting' && plan.kind === 'talk') return null;
  if (plan.status === 'waiting') return { kind: 'waiting', botName, stepDone: current?.status === 'done' };
  return null;
}

/** A plan that is running or waiting blocks a new 「安排分工」 (the host answers PLAN_OPEN). */
export function isBotGroupDivisionBlocked(state: BotGroupComposerPlanState | null): boolean {
  return state?.kind === 'running' || state?.kind === 'waiting';
}

/** Copy variant for a timeline notice; plan-scoped member notices speak about a step. */
export type BotGroupNoticeVariant =
  | 'memberJoined'
  | 'memberFailed'
  | 'memberTimeout'
  | 'memberUnavailable'
  | 'planFailed'
  | 'planStopped'
  | 'workdirUnavailable'
  | 'stepFailed'
  | 'stepTimeout'
  | 'stepUnavailable';

const NOTICE_VARIANTS: ReadonlyMap<string, BotGroupNoticeVariant> = new Map<BotGroupNoticeCode, BotGroupNoticeVariant>([
  ['member-joined', 'memberJoined'],
  ['member-failed', 'memberFailed'],
  ['member-timeout', 'memberTimeout'],
  ['member-unavailable', 'memberUnavailable'],
  ['plan-failed', 'planFailed'],
  ['plan-stopped', 'planStopped'],
  ['workdir-unavailable', 'workdirUnavailable'],
]);

/** Member notices inside a plan are about a step, not a chat reply. */
const STEP_NOTICE_VARIANTS: ReadonlyMap<string, BotGroupNoticeVariant> = new Map<BotGroupNoticeCode, BotGroupNoticeVariant>([
  ['member-failed', 'stepFailed'],
  ['member-timeout', 'stepTimeout'],
  ['member-unavailable', 'stepUnavailable'],
]);

export function botGroupNoticeVariant(
  code: BotGroupNoticeCode | null,
  planScoped: boolean,
): BotGroupNoticeVariant | null {
  if (!code) return null;
  return (planScoped ? STEP_NOTICE_VARIANTS.get(code) : undefined) ?? NOTICE_VARIANTS.get(code) ?? null;
}

/**
 * Absolute path of a hand-off file, or null when the entry could leave the plan's
 * work directory. The host lists files relative to `workDir` with POSIX separators;
 * the join follows the work directory's own separator so Windows paths stay native.
 */
export function botGroupPlanFilePath(workDir: string | null, file: string): string | null {
  if (!workDir || !file) return null;
  if (file.startsWith('/') || file.includes('\\') || /^[A-Za-z]:/.test(file)) return null;
  const segments = file.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  const windows = /^[A-Za-z]:[\\/]/.test(workDir) || workDir.startsWith('\\\\');
  const separator = windows ? '\\' : '/';
  const base = workDir.replace(/[\\/]+$/, '');
  return `${base}${separator}${segments.join(separator)}`;
}

export type BotGroupSidebarPlanPreview =
  /** Running treatment: the organizer is working out a plan. */
  | { kind: 'planning'; botName: string }
  /** Running treatment: a step is in progress. `step` is 1-based. */
  | { kind: 'running'; botName: string; step: number | null; total: number }
  | { kind: 'proposed'; organizerName: string }
  | { kind: 'step-done'; botName: string }
  | { kind: 'step-failed'; botName: string }
  /** Waiting, but the host did not name the step (older host or a removed step). */
  | { kind: 'waiting' };

/** Running previews take the speaking row's place (orange sparkles). */
export function isRunningBotGroupSidebarPreview(
  preview: BotGroupSidebarPlanPreview | null,
): preview is Extract<BotGroupSidebarPlanPreview, { kind: 'planning' | 'running' }> {
  return preview?.kind === 'planning' || preview?.kind === 'running';
}

/**
 * Sidebar line for the group's plan: the organizer working out a plan, a step in
 * progress, a plan waiting for 开始, or a step waiting for 继续 / 重试. Null falls back
 * to the speaking row or the latest message.
 */
export function botGroupSidebarPlanPreview(group: BotGroupSummary): BotGroupSidebarPlanPreview | null {
  const memberName = (botId: string | null) =>
    group.members.find((member) => member.botId === botId)?.name.trim() ?? '';
  if (group.planningBotId) return { kind: 'planning', botName: memberName(group.planningBotId) };
  const plan = group.openPlan;
  if (!plan) return null;
  const botName = plan.currentBotName?.trim() ?? '';
  if (plan.status === 'running') {
    return {
      kind: 'running',
      botName,
      step: plan.currentStep === null ? null : plan.currentStep + 1,
      total: plan.stepCount,
    };
  }
  if (plan.status === 'proposed') return { kind: 'proposed', organizerName: memberName(group.organizerBotId) };
  if (plan.status === 'waiting') {
    if (botName && plan.currentStepStatus === 'done') return { kind: 'step-done', botName };
    if (botName && plan.currentStepStatus === 'failed') return { kind: 'step-failed', botName };
    return { kind: 'waiting' };
  }
  return null;
}

/** Last path segment for compact labels (project folder, file chips). */
export function botGroupPathBasename(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Display-only body fragments. Literal component text never becomes Markdown syntax. */
export function botGroupBodyParts(content: string, authorKind?: BotGroupMessageView['authorKind']): Array<{ kind: 'text' | 'markdown'; content: string }> {
  if (authorKind !== 'bot') return [{ kind: 'markdown', content }];
  const parts = splitRichAnswer(content);
  return parts.flatMap((part, index) => {
    const source = content.slice(part.key, parts[index + 1]?.key ?? content.length);
    if (part.kind === 'markdown') return [{ kind: 'markdown' as const, content: source }];
    const doc = new RichAnswerStream().update(part.source, true);
    // Preserve malformed or empty answers rather than silently dropping source content.
    if (doc.issues) return [{ kind: 'markdown' as const, content: source }];
    const values = richResolvedValues(doc);
    let unavailableChart = false;
    const result: Array<{ kind: 'text' | 'markdown'; content: string }> = [];
    const add = (text: string, kind: 'text' | 'markdown' = 'text') => {
      if (text.trim()) result.push({ kind, content: text });
    };
    const visit = (id: string) => {
      const node = doc.nodes.get(id);
      if (!node) return;
      const label = richString(node, 'label');
      if (['image', 'video', 'audio', 'svg'].includes(node.kind)) {
        // Group body has no task-local media authority. Keep its description readable.
        add([label, richString(node, 'alt'), richString(node, 'caption'), richString(node, 'src')].filter(Boolean).join('\n'));
      } else {
        const markdown = richMarkdown(node);
        if (markdown !== null) {
          add(markdown, 'markdown');
          add(richString(node, 'caption'));
        }
        else if (['text', 'heading'].includes(node.kind)) add(richLabel(node, values));
        else if (node.kind === 'stat') add([label, richLabel(node, values)].filter(Boolean).join(': '));
        else if (node.kind === 'chart') {
          unavailableChart ||= richCalculationUnavailable(node, values);
          add([label, ...richChart(node, values).map(item => `${item.label}: ${item.value}`)].filter(Boolean).join('\n'));
        }
        else if (node.kind === 'icon') add([label, richString(node, 'text')].filter(Boolean).join('\n'));
        else if (node.kind === 'divider') add('---', 'markdown');
        else {
          // Show authored defaults only; an untouched control is not a user answer.
          const current = node.props.default;
          const selected = node.kind === 'select' ? richOptions(node).find(option => option.value === current)?.label : undefined;
          const display = selected ?? (typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean' ? String(current) : '');
          add([label, display && display + richString(node, 'suffix')].filter(Boolean).join(': '));
        }
      }
      node.children.forEach(visit);
    };
    doc.roots.forEach(visit);
    // Do not present a partial chart as complete data; preserve its source block.
    return result.length && !unavailableChart ? result : [{ kind: 'markdown' as const, content: source }];
  });
}

export function latestBotGroupMainReadMessage(
  messages: readonly BotGroupMessageView[],
  matches?: (message: BotGroupMessageView) => boolean,
): BotGroupMessageView | undefined {
  let latest: BotGroupMessageView | undefined;
  for (const message of messages) {
    if (message.threadRootId || message.runtimeFailureCode || message.id.startsWith('execution-failure:') || (matches && !matches(message))) continue;
    if (!latest || message.sequence >= latest.sequence) latest = message;
  }
  return latest;
}

const QUEUE_VISIBLE_STEPS = 3;

export function botGroupQueueWindow(plan: BotGroupPlanView): { start: number; end: number } {
  const count = plan.steps.length;
  if (count <= QUEUE_VISIBLE_STEPS + 1) return { start: 0, end: count };
  const active = plan.steps.findIndex((step) => step.status !== 'done' && step.status !== 'skipped');
  const start = Math.min(Math.max((active < 0 ? count - 1 : active) - 1, 0), count - QUEUE_VISIBLE_STEPS);
  return { start, end: start + QUEUE_VISIBLE_STEPS };
}
