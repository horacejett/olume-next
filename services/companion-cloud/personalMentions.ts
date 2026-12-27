import type { GroupMember, GroupRoom, Message } from "./state.ts";
import { groupHistoryPageBytes } from "./groups.ts";
import { requireValue } from "./store.ts";
import { isUnreadGroupMentionForSelf } from "./upstream/personalMention.ts";

// v206 chatGroupSend.namedBroadcastMentions 与手机 send 在广播同时点人时，另传显式名单。
// 不能从桌面预展开的 mentions 猜出谁被直接点名，也不能用补充名单新增收件人。
export function namedBroadcastRecipients(
  room: GroupRoom, audience: Message["mentionAudience"], recipients: unknown, names: unknown,
) {
  if (names === undefined) return;
  requireValue((audience === "humans" || audience === "everyone") && Array.isArray(recipients) && Array.isArray(names));
  const selected = new Set(recipients);
  const joined = new Set(room.members.filter(m => m.state === "joined").map(m => m.actorId));
  requireValue(names.every(id => typeof id === "string" && selected.has(id) && joined.has(id)));
  return [...new Set<string>(names)];
}

export function personalMention(message: Message, actorId: string) {
  if (message.authorId === actorId || message.origin === "system" || message.deleted) return false;
  const mentions = message.mentionAudience === "humans" || message.mentionAudience === "everyone"
    ? message.namedMentions : message.mentions;
  return isUnreadGroupMentionForSelf({ id: message.id, mentions }, actorId);
}

export function mentionQuery(query: URLSearchParams) {
  for (const key of query.keys())
    requireValue(["scope", "before", "limit"].includes(key) && query.getAll(key).length === 1);
  const scope = query.get("scope") ?? "personal-unread";
  const rawLimit = query.get("limit") ?? "100";
  const before = query.get("before");
  requireValue(scope === "personal-unread" || scope === "personal-history");
  requireValue(/^[1-9]\d{0,2}$/.test(rawLimit) && Number(rawLimit) <= 100);
  requireValue(before === null || /^\d{1,19}$/.test(before));
  // 上游接受 19 位游标，本地序号为安全整数，超出上界等价于从最新一条开始。
  const end = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
  const cursor = before === null ? end : BigInt(before);
  return {
    unread: scope === "personal-unread",
    limit: Number(rawLimit),
    before: cursor < end ? cursor : end,
  };
}

export function mentionPage<T>(
  history: Iterable<Message>, member: GroupMember, query: ReturnType<typeof mentionQuery>,
  project: (message: Message) => T,
) {
  const read = query.unread ? new Set(member.readMentionSeqs) : undefined;
  const messages: T[] = [];
  let responseBytes = 0;
  for (const message of history) {
    if (read?.has(Number(message.seq)) || !personalMention(message, member.actorId)) continue;
    if (messages.length === query.limit) return { messages, hasMore: true };
    const row = project(message);
    responseBytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (messages.length && responseBytes > groupHistoryPageBytes) return { messages, hasMore: true };
    messages.push(row);
  }
  return { messages, hasMore: false };
}

// 已读确认按消息逐条提交，独立于主线和话题的阅读进度。成员行只保存房间序号，
// 客户端快照才还原 ID；不把私人已读名单写进所有人可见的消息。
export function markPersonalMentions(room: GroupRoom, member: GroupMember, body: Record<string, unknown>) {
  requireValue(Object.keys(body).every(key => key === "operationId" || key === "messageIds"));
  const ids = body.messageIds;
  requireValue(Array.isArray(ids) && ids.length >= 1 && ids.length <= 100 && ids.every(id => typeof id === "string"));
  const pending = new Set(ids);
  const read = new Set(member.readMentionSeqs);
  for (let i = room.messages.length - 1; i >= 0; i--) {
    const message = room.messages[i]!;
    if (!pending.has(message.id) || !personalMention(message, member.actorId)) continue;
    read.add(Number(message.seq));
    pending.delete(message.id);
    if (!pending.size) break;
  }
  requireValue(!pending.size, 404, "MESSAGE_NOT_FOUND");
  if (read.size === (member.readMentionSeqs?.length ?? 0)) return false;
  member.readMentionSeqs = [...read];
  return true;
}

export function mentionSnapshot(room: GroupRoom, member: GroupMember) {
  if (!member.readMentionSeqs?.length) return {};
  const read = new Set(member.readMentionSeqs);
  return { mentionReadIds: room.messages.filter(m => read.has(Number(m.seq))).map(m => m.id) };
}
