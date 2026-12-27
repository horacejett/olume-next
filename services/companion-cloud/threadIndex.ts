import type { GroupRoom, Message, ThreadRead } from "./state.ts";
import { CloudError, requireValue } from "./store.ts";
import { isThreadRoot } from "./threads.ts";
import { extractBotGroupThreadCodeRefs } from "./upstream/threadCodeRefs.ts";

const responseAuthorsLimit = 8;
const pageBytesLimit = 2 * 1024 * 1024;
const accountWindowMs = 10_000;

export interface ThreadHistory {
  replies: Iterable<Message>;
  reads: Record<string, ThreadRead>;
  message(id: string): Message | undefined;
  repliesFor(id: string): Iterable<Message>;
}

export function jsonThreadHistory(group: GroupRoom, actorId: string): ThreadHistory {
  const byId = new Map<string, Message>();
  const byRoot = new Map<string, Message[]>();
  for (const message of group.messages) {
    byId.set(message.id, message);
    if (message.threadRootId === null) continue;
    const replies = byRoot.get(message.threadRootId);
    if (replies) replies.push(message);
    else byRoot.set(message.threadRootId, [message]);
  }
  return {
    replies: group.messages,
    reads: group.threadReads?.[actorId] ?? {},
    message: id => byId.get(id),
    *repliesFor(id) {
      const replies = byRoot.get(id) ?? [];
      for (let index = replies.length - 1; index >= 0; index--) yield replies[index]!;
    },
  };
}

type MessageRef = Pick<Message, "id" | "seq" | "createdAt">;
type Responder = { id: string; authorId: string; authorName: string };

interface Thread {
  root: MessageRef;
  latestReply: MessageRef | null;
  lastMention: string | null;
  replyCount: number;
  following: boolean;
  participated: boolean;
  readSeq: bigint;
  unread: { count: number; mentioned: boolean; latestSeq: string | null };
  recentResponders: Map<string, Responder>;
  matches: boolean;
}

function ref({ id, seq, createdAt }: Message): MessageRef {
  return { id, seq, createdAt };
}

function sequence(value: string) {
  requireValue(/^\d{1,16}$/.test(value));
  return BigInt(value);
}

function matchesMessage(message: Message, needle: string) {
  return !needle || message.author.name.toLocaleLowerCase().includes(needle) ||
    message.title?.toLocaleLowerCase().includes(needle) ||
    message.content.some(block =>
      [block.text, block.caption, block.fallback].some(text =>
        text?.toLocaleLowerCase().includes(needle),
      ),
    );
}

function threadCodeRefs(messages: Iterable<Message>, root: Message) {
  let urls: string[] = [];
  function append(message: Message) {
    const texts = message.content.flatMap(block => block.type === "text" && block.text
      ? [block.text]
      : []);
    if (texts.some(text => /https?:\/\//i.test(text)))
      urls = extractBotGroupThreadCodeRefs([...urls, ...texts]).map(ref => ref.url);
  }
  for (const message of messages) {
    if (!message.deleted) append(message);
    if (urls.length >= 8) return urls;
  }
  append(root);
  return urls;
}

export function threadIndexQuery(query: URLSearchParams) {
  const limit = Number(query.get("limit") ?? 20);
  const scope = query.get("scope") ?? "all";
  const before = query.get("before");
  const cursor = before === null ? null : sequence(before);
  const search = query.get("q") ?? "";
  requireValue(
    Number.isInteger(limit) && limit >= 1 && limit <= 50 &&
      (scope === "mine" || scope === "all") && search.length <= 200,
  );
  return { limit, scope, cursor, needle: search.trim().toLocaleLowerCase() };
}

export function roomReadBudget(now: () => number, processReadsPerSecond: number, accountReadsPerWindow: number) {
  let second = -1;
  let readCount = 0;
  let window = -1;
  const accounts = new Map<string, number>();
  return (accountKey: string) => {
    const time = now();
    const currentSecond = Math.floor(time / 1000);
    const currentWindow = Math.floor(time / accountWindowMs);
    if (second !== currentSecond) {
      second = currentSecond;
      readCount = 0;
    }
    if (window !== currentWindow) {
      window = currentWindow;
      accounts.clear();
    }
    const accountCount = accounts.get(accountKey) ?? 0;
    if (accountCount >= accountReadsPerWindow) {
      const wait = (window + 1) * accountWindowMs - time;
      throw new CloudError(429, "RATE_LIMITED", undefined, Math.ceil(wait / 1000));
    }
    if (readCount >= processReadsPerSecond)
      throw new CloudError(429, "RATE_LIMITED", undefined, 1);
    readCount++;
    accounts.set(accountKey, accountCount + 1);
  };
}

// 沿用 makecindy/cindy v0.1.206 Apache-2.0 的 chatServer.ts / chatServerClient.ts
// 话题投影。主帖和回复都参与个人点名判断，只有回复推进话题未读。
function mentionedSelf(message: Message, actorId: string) {
  return message.authorId !== actorId && message.mentions?.includes(actorId) === true &&
    message.mentionAudience !== "humans" && message.mentionAudience !== "everyone";
}

export function threadIndexPage<T>(
  history: ThreadHistory,
  actorId: string,
  { limit, scope, cursor, needle }: ReturnType<typeof threadIndexQuery>,
  publicMessage: (message: Message) => T,
  topicHistory?: Iterable<Message>,
) {
  const threads = new Map<string, Thread>();
  function loadThread(id: string, root = history.message(id)) {
    if (!root || !isThreadRoot(root)) return;
    const read = history.reads[id];
    const thread: Thread = {
      root: ref(root),
      latestReply: null,
      lastMention: mentionedSelf(root, actorId) ? id : null,
      replyCount: 0,
      following: read?.following ?? false,
      participated: root.authorId === actorId,
      readSeq: BigInt(read?.readSeq ?? "0"),
      unread: { count: 0, mentioned: false, latestSeq: null },
      recentResponders: new Map(),
      matches: matchesMessage(root, needle),
    };
    threads.set(id, thread);
    return thread;
  }
  for (const [id, read] of Object.entries(history.reads))
    if (read.following) loadThread(id);
  for (const message of history.replies) {
    if (!message.threadRootId || message.deleted || message.origin === "system") continue;
    const thread = threads.get(message.threadRootId) ?? loadThread(message.threadRootId);
    if (!thread) continue;
    const own = message.authorId === actorId;
    const mentioned = mentionedSelf(message, actorId);
    thread.latestReply = ref(message);
    thread.replyCount++;
    thread.participated ||= own;
    thread.matches ||= matchesMessage(message, needle);
    if (mentioned) thread.lastMention = message.id;
    if (!own && BigInt(message.seq) > thread.readSeq) {
      thread.unread.count++;
      thread.unread.mentioned ||= mentioned;
      thread.unread.latestSeq = message.seq;
    }
    thread.recentResponders.delete(message.authorId);
    thread.recentResponders.set(message.authorId, {
      id: message.id, authorId: message.authorId, authorName: message.author.name,
    });
    if (thread.recentResponders.size > responseAuthorsLimit)
      thread.recentResponders.delete(thread.recentResponders.keys().next().value!);
  }

  // 只在话题模式补充无回复的主帖。游标之前按序号逆序读取，多取一条判断是否还有下一页。
  if (topicHistory) {
    let added = 0;
    for (const root of topicHistory) {
      if (threads.has(root.id) || !isThreadRoot(root)) continue;
      if (scope === "mine" && root.authorId !== actorId && !mentionedSelf(root, actorId)) continue;
      if (!matchesMessage(root, needle)) continue;
      loadThread(root.id, root);
      if (++added > limit) break;
    }
  }
  const candidates = [];
  for (const thread of threads.values()) {
    const mine = thread.participated || thread.following || thread.lastMention !== null;
    if (!thread.matches || (scope === "mine" && !mine)) continue;
    const activity = thread.latestReply ?? thread.root;
    const order = BigInt(activity.seq);
    if (cursor === null || order < cursor) candidates.push({ thread, activity, order });
  }
  candidates.sort((a, b) => a.order < b.order ? 1 : a.order > b.order ? -1 : 0);
  function read(id: string) {
    const value = history.message(id);
    requireValue(value, 500, "INVALID_STORE");
    return value;
  }
  const page = [];
  let responseBytes = 0;
  let cursorForPage: string | null = null;
  for (const { thread, activity } of candidates.slice(0, limit)) {
    const root = read(thread.root.id);
    const row = {
      root: publicMessage(root),
      ...(root.locked ? { locked: true } : {}),
      replyCount: thread.replyCount,
      latestReply: thread.latestReply ? publicMessage(read(thread.latestReply.id)) : null,
      lastReplySeq: activity.seq,
      lastReplyAt: activity.createdAt,
      following: thread.following,
      participated: thread.participated,
      mentionedMe: thread.lastMention !== null,
      lastMention: thread.lastMention ? publicMessage(read(thread.lastMention)) : null,
      unread: thread.unread,
      recentResponders: [...thread.recentResponders.values()].reverse(),
      codeRefUrls: threadCodeRefs(history.repliesFor(root.id), root),
    };
    // 即使合法消息接近 64 KiB，列表也只返回可继续翻页的一小批正文。
    const rowBytes = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (page.length > 0 && responseBytes + rowBytes > pageBytesLimit) break;
    responseBytes += rowBytes;
    cursorForPage = activity.seq;
    page.push(row);
  }
  const hasMore = candidates.length > page.length;
  return {
    threads: page,
    hasMore,
    nextBefore: hasMore ? cursorForPage : null,
  };
}
