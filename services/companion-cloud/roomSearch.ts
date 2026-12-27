import type { Message } from "./state.ts";
import { requireValue } from "./store.ts";

// Cindy v0.1.192 room.ts 和 chatServerAgentTools.ts 的单房间兼容入口。
// 只接受客户端传出的三个字段。关键词不是正则，也不能让调用方指定另一位成员。
export function roomSearchQuery(query: URLSearchParams) {
  for (const key of query.keys())
    requireValue(["q", "before", "limit"].includes(key) && query.getAll(key).length === 1);
  const raw = query.get("q");
  const count = query.get("limit") ?? "50";
  const cursor = query.get("before");
  requireValue(raw && raw.length <= 200 && raw.trim() && !raw.includes("\0"));
  requireValue(/^[1-9]\d?$/.test(count) && Number(count) <= 50);
  requireValue(cursor === null || /^\d{1,16}$/.test(cursor));
  return {
    needle: raw.trim().toLowerCase(),
    limit: Number(count),
    before: cursor === null ? BigInt(Number.MAX_SAFE_INTEGER) + 1n : BigInt(cursor),
  };
}

// 两种存储均按房间序号逆序迭代。历史回填的创建时间可能早于上一页。
export function* jsonRoomHistory(messages: readonly Message[], before: bigint) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (BigInt(message.seq) < before) yield message;
  }
}

export function roomSearchPage(
  messages: Iterable<Message>,
  { needle, limit }: ReturnType<typeof roomSearchQuery>,
) {
  const matches: Message[] = [];
  for (const message of messages) {
    if (message.deleted || message.origin === "system") continue;
    const hit = message.title?.toLowerCase().includes(needle) || message.content.some((block) => {
      const value =
        block.type === "text" ? block.text : block.type === "media" ? block.caption : block.fallback;
      return value?.toLowerCase().includes(needle);
    });
    if (hit) matches.push(message);
    if (matches.length === limit) break;
  }
  return matches;
}
