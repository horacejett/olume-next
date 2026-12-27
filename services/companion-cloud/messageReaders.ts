import type { CloudPrincipal } from "../cloud-contract.ts";
import type { ModelStorage } from "./modelStorage.ts";
import type { Actor, GroupRoom, Message } from "./state.ts";
import { groupMember } from "./groups.ts";
import { ownerKey } from "./sharedGroups.ts";
import { requireValue } from "./store.ts";
import { threadReadStates } from "./threads.ts";
import { isReadByOthers, othersReadMap, readReceiptKey } from "./upstream/chatReadReceipts.ts";

function eligibleMessage(message: Message) {
  return !message.deleted && message.origin === "user" && message.author.kind === "human";
}

/** 只投影本人已发消息中被他人读到的位置，不返回其他成员的偏好、关注话题或个人水位。 */
export function otherReads(room: GroupRoom, authorId: string) {
  const positions = othersReadMap(room.members.flatMap(({ actorId }) =>
    actorId === authorId ? [] : threadReadStates(room, actorId)))!;
  for (const [key, seq] of positions) if (seq === 0n) positions.delete(key);
  const result: Array<{ thread_key: string; read_seq: string }> = [];
  for (let i = room.messages.length - 1; i >= 0 && positions.size; i--) {
    const message = room.messages[i]!;
    if (message.authorId !== authorId || !eligibleMessage(message)) continue;
    const key = readReceiptKey(message.threadRootId);
    if (!isReadByOthers(message.seq, message.threadRootId, positions)) continue;
    result.push({ thread_key: key, read_seq: message.seq });
    positions.delete(key);
  }
  return result;
}

export function messageReaders(room: GroupRoom, author: Actor, messageId: string) {
  const message = room.messages.find(m => m.id === messageId);
  requireValue(message && eligibleMessage(message), 404, "MESSAGE_NOT_FOUND");
  requireValue(author.kind === "human" && message.authorId === author.id, 403, "PERMISSION_DENIED");
  const readers = [];
  let eligibleCount = 0;
  for (const member of room.members) {
    const id = member.actorId;
    if (id === author.id) continue;
    const position = message.threadRootId ? room.threadReads?.[id]?.[message.threadRootId]?.readSeq : room.reads[id];
    const read = position !== undefined && BigInt(position) >= BigInt(message.seq);
    // 前成员仅保留实际已读证据。没有逐条时间，不能拿最近活动或任务领取冒充。
    if (read || member.state === "joined") eligibleCount++;
    if (read) readers.push({ actorId: id, readAt: null });
  }
  return { messageId, eligibleCount, readCount: readers.length, listed: true, readers };
}

export interface ReadReceipt {
  host: string;
  author: string;
  authorRevision: number;
  actorId: string;
  readerRevision: number;
  conversationId: string;
  threadRootId: string | null;
  readSeq: string;
}

/** 一次已读推进仅通知本次实际跨过的消息作者。同一作者只需收到最后一条。 */
export function receiptAdvances(
  host: string, room: GroupRoom, actorId: string, threadRootId: string | null, before: string, after: string,
) {
  const receipts = new Map<string, ReadReceipt>();
  const start = BigInt(before);
  const end = BigInt(after);
  if (start >= end || room.dissolved_at) return receipts;
  const readerRevision = groupMember(room, actorId).accessRevision;
  for (let i = room.messages.length - 1; i >= 0; i--) {
    const message = room.messages[i]!;
    const seq = BigInt(message.seq);
    if (seq <= start) break;
    if (seq > end || message.threadRootId !== threadRootId || !eligibleMessage(message)) continue;
    const author = message.authorId;
    if (author === actorId || receipts.has(author)) continue;
    const member = groupMember(room, author);
    if (member.state === "joined") receipts.set(author, {
      host, author, authorRevision: member.accessRevision, actorId, readerRevision,
      conversationId: room.id, threadRootId, readSeq: message.seq,
    });
  }
  return receipts;
}

/** WS 等待认证后只重新读取本群成员行。退群再加入也不投递旧代次的回执。 */
export function receiptFrame(store: ModelStorage, principal: CloudPrincipal, receipt: ReadReceipt) {
  const { host, author, authorRevision, actorId, readerRevision, conversationId, threadRootId, readSeq } = receipt;
  if (store.ownerKeyForHuman(author) !== ownerKey(principal)) return;
  const group = store.authorizationGroup(host, conversationId);
  if (!group || (group.region && group.region !== principal.region)) return;
  const joined = (id: string, revision: number) => group.members.some(member =>
    member.actorId === id && member.state === "joined" && member.accessRevision === revision);
  if (!joined(author, authorRevision) || !joined(actorId, readerRevision)) return;
  return {
    type: "ephemeral", kind: "receipt", scope: "actor:" + author, actorId,
    data: JSON.stringify({ conversationId, threadRootId, readSeq }),
  };
}
