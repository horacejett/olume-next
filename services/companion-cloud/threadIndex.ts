import type { Message, ThreadRead } from "./state.ts";
import { requireValue } from "./store.ts";
import { isThreadRoot } from "./threads.ts";
import { extractBotGroupThreadCodeRefs } from "./upstream/threadCodeRefs.ts";

const responseAuthorsLimit = 8;

export interface ThreadHistory {
  messages: Iterable<Message>;
  reads: Record<string, ThreadRead>;
}

interface Thread {
  root: Message;
  latestReply: Message | null;
  lastMention: Message | null;
  replyCount: number;
  following: boolean;
  participated: boolean;
  readSeq: bigint;
  unread: { count: number; mentioned: boolean; latestSeq: string | null };
  recentResponders: Map<string, Message>;
  codeRefUrls: string[];
  matches: boolean;
}

function activity(thread: Thread) {
  return (thread.latestReply ?? thread.root).seq;
}

function sequence(value: string) {
  requireValue(/^\d{1,16}$/.test(value));
  return BigInt(value);
}

function matchesMessage(message: Message, needle: string) {
  return !needle || message.author.name.toLocaleLowerCase().includes(needle) ||
    message.content.some(block =>
      [block.text, block.caption, block.fallback].some(text =>
        text?.toLocaleLowerCase().includes(needle),
      ),
    );
}

function codeRefs(message: Message, older: string[] = []) {
  const texts = message.content.flatMap(block => block.type === "text" && block.text
    ? [block.text]
    : []);
  return texts.some(text => /https?:\/\//i.test(text))
    ? extractBotGroupThreadCodeRefs([...texts, ...older]).map(ref => ref.url)
    : older;
}

/** v0.1.166 桌面和移动消费者均使用相同的房间、筛选、分页和未读字段。 */
export function threadIndexPage<T>(
  history: ThreadHistory,
  actorId: string,
  query: URLSearchParams,
  publicMessage: (message: Message) => T,
) {
  const limit = Number(query.get("limit") ?? 20);
  const scope = query.get("scope") ?? "all";
  const before = query.get("before");
  const cursor = before === null ? null : sequence(before);
  const search = query.get("q") ?? "";
  requireValue(
    Number.isInteger(limit) && limit >= 1 && limit <= 50 &&
      (scope === "mine" || scope === "all") && search.length <= 200,
  );
  const needle = search.trim().toLocaleLowerCase();
  const threads = new Map<string, Thread>();
  for (const message of history.messages) {
    if (isThreadRoot(message)) {
      const read = history.reads[message.id];
      threads.set(message.id, {
        root: message,
        latestReply: null,
        lastMention: null,
        replyCount: 0,
        following: read?.following ?? false,
        participated: message.authorId === actorId,
        readSeq: BigInt(read?.readSeq ?? "0"),
        unread: { count: 0, mentioned: false, latestSeq: null },
        recentResponders: new Map(),
        codeRefUrls: codeRefs(message),
        matches: matchesMessage(message, needle),
      });
      continue;
    }
    if (!message.threadRootId || message.deleted || message.origin === "system") continue;
    const thread = threads.get(message.threadRootId);
    if (!thread) continue;
    const own = message.authorId === actorId;
    const mentioned = !own && message.mentions?.includes(actorId) === true;
    thread.latestReply = message;
    thread.replyCount++;
    thread.participated ||= own;
    thread.matches ||= matchesMessage(message, needle);
    thread.codeRefUrls = codeRefs(message, thread.codeRefUrls);
    if (mentioned) thread.lastMention = message;
    if (!own && BigInt(message.seq) > thread.readSeq) {
      thread.unread.count++;
      thread.unread.mentioned ||= mentioned;
      thread.unread.latestSeq = message.seq;
    }
    thread.recentResponders.delete(message.authorId);
    thread.recentResponders.set(message.authorId, message);
    if (thread.recentResponders.size > responseAuthorsLimit)
      thread.recentResponders.delete(thread.recentResponders.keys().next().value!);
  }

  const candidates = [...threads.values()]
    .filter(thread => {
      const active = thread.replyCount > 0 || thread.following;
      const mine = thread.participated || thread.following || thread.lastMention !== null;
      const inRange = cursor === null || BigInt(activity(thread)) < cursor;
      return active && thread.matches && inRange && (scope === "all" || mine);
    })
    .sort((a, b) => Number(activity(b)) - Number(activity(a)))
    .slice(0, limit + 1);
  const hasMore = candidates.length > limit;
  const page = candidates.slice(0, limit);
  return {
    threads: page.map(thread => ({
      root: publicMessage(thread.root),
      replyCount: thread.replyCount,
      latestReply: thread.latestReply ? publicMessage(thread.latestReply) : null,
      lastReplySeq: activity(thread),
      lastReplyAt: (thread.latestReply ?? thread.root).createdAt,
      following: thread.following,
      participated: thread.participated,
      mentionedMe: thread.lastMention !== null,
      lastMention: thread.lastMention ? publicMessage(thread.lastMention) : null,
      unread: thread.unread,
      recentResponders: [...thread.recentResponders.values()].reverse().map(reply => ({
        id: reply.id, authorId: reply.authorId, authorName: reply.author.name,
      })),
      codeRefUrls: thread.codeRefUrls,
    })),
    hasMore,
    nextBefore: hasMore ? activity(page.at(-1)!) : null,
  };
}
