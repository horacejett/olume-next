import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import type { Execution, Message } from "./state.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface WireMessage extends Message {
  replyCount?: number;
}
interface Snapshot {
  room: { id: string };
  messages: WireMessage[];
  cursor: string;
  reads: Array<{ thread_key: string; read_seq: string; following?: boolean }>;
}
interface Page {
  messages: WireMessage[];
  snapshot: Snapshot;
  threadRootId?: string;
  before: string | null;
}
interface Batch {
  cursor: string;
  changes: unknown[];
}
interface Consumer {
  ChatResponseError: new (code: string, status: number) => Error;
  createChatServerClient(api: Request): {
    send(
      room: string,
      input: {
        clientId: string;
        text: string;
        mentions: { all: boolean; botIds: string[] };
        threadRootId?: string;
        quote?: { messageId: string };
      },
      durable?: { body?: unknown; save(body: unknown): Promise<void> },
    ): Promise<WireMessage>;
    load(room: string, oldest?: string, threadRootId?: string): Promise<Page>;
    markRead(room: string, page: Page, ids: readonly string[]): Promise<void>;
  };
  desktopThreadActions(
    api: Request,
    selfId: string,
  ): {
    shareToMain(input: {
      groupId: string;
      messageId: string;
    }): Promise<{ ok: boolean; messageId: string; alreadyShared: boolean }>;
  };
  createThreadProjection(io: {
    threadPage(
      room: string,
      root: string,
      limit: number,
      before?: string,
    ): Promise<WireMessage[]>;
    message(room: string, id: string): Promise<WireMessage | null>;
    filled(room: string): void;
  }): {
    previews(
      room: string,
      page: WireMessage[],
      snapshot: WireMessage[],
    ): Map<string, { replies: WireMessage[]; responders: WireMessage[] }>;
    shareSources(
      room: string,
      page: WireMessage[],
      known: WireMessage[],
    ): Map<string, WireMessage | null>;
    settled(): Promise<void>;
    dispose(): void;
  };
  createChatHistory(input: {
    api: Request;
    store: {
      read(room: string): Promise<unknown>;
      write(room: string, state: unknown): Promise<void>;
    };
    current(): boolean;
    newGeneration(): string;
  }): {
    snapshot(room: string): Promise<Snapshot>;
    page(room: string, query: URLSearchParams): Promise<WireMessage[]>;
    receive(
      room: string,
      batch: Batch,
      after?: string,
    ): Promise<string | undefined>;
    reconnect(): void;
  };
}
let upstream: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-threads.ts",
    ],
    { cwd: process.cwd(), env: process.env, stdio: "pipe" },
  );
  upstream = (await import(
    path.join(process.cwd(), ".codex-audit/thread-consumer.mjs")
  )) as Consumer;
});

test.skipIf(!source)(
  "Given 原附件算法读取真实Thread When 共享成功水位已越过根文件 Then 每轮重送根文件且交付留在同话题",
  async () => {
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "services/companion-cloud/verify-upstream-watermarks.ts",
        "thread",
      ],
      { cwd: process.cwd(), env: process.env, stdio: "pipe" },
    );
    const collector = (await import(
      path.join(
        process.cwd(),
        ".codex-audit/thread-attachments/watermark-consumer.mjs",
      )
    )) as {
      collect(input: {
        roomId: string;
        execution: Execution;
        api: Request;
        media: { download(room: string, id: string): Promise<{ id: string }> };
        history: Message[];
        source: Message;
        thread: { root: Message; replies: Message[] };
      }): Promise<{ attachments: Array<{ id: string }> }>;
    };
    const h = await harness(undefined, {
      objects: { publicBaseUrl: "https://thread-objects.test" },
    });
    const { bot, human } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "真实Thread附件",
        participants: [bot],
      })
    ).data.id;
    const api: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ): Promise<T> => {
      const reply = await h.call(route, method, body, actor);
      expect(reply.status).toBe(200);
      return reply.data as unknown as T;
    };
    const transfer = (url: string, init?: RequestInit) => {
      const target = new URL(url);
      return fetch(h.url + target.pathname + target.search, init);
    };
    const file = await api<{ id: string; uploadUrl: string }>(
      `/conversations/${room}/media`,
      "POST",
      {
        operationId: randomUUID(),
        name: "thread-root.txt",
        type: "text/plain",
        size: 5,
      },
    );
    expect(
      (
        await transfer(file.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": "text/plain" },
          body: "hello",
        })
      ).status,
    ).toBe(200);
    await api(`/conversations/${room}/media/${file.id}/complete`, "POST", {
      operationId: randomUUID(),
    });
    const root = await api<Message>(`/conversations/${room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [
        { type: "media", mediaId: file.id, caption: "thread-root.txt" },
      ],
      mentions: [human],
    });
    const mobile = upstream.createChatServerClient(api);
    const send = (threadRootId?: string) =>
      mobile.send(room, {
        clientId: randomUUID(),
        text: "请核对",
        mentions: { all: false, botIds: [bot] },
        threadRootId,
      });
    const claim = async () =>
      (
        await api<{ execution: Execution }>(
          "/executions/claim",
          "POST",
          {
            operationId: randomUUID(),
            executorId: "thread-files",
            accessPolicyVersion: 1,
          },
          bot,
        )
      ).execution;
    const finish = (run: Execution) =>
      api(
        `/conversations/${room}/executions/${run.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "thread-files",
          epoch: run.epoch,
          action: "complete",
          content: [{ type: "text", text: "文件答复" }],
        },
        bot,
      );
    await send();
    const main = await claim();
    await finish(main);
    let previous = main;
    for (let round = 0; round < 2; round++) {
      const question = await send(root.id),
        run = await claim();
      expect(run.attachment_after_seq).toBe(previous.context_seq);
      expect(BigInt(root.seq)).toBeLessThan(BigInt(run.attachment_after_seq!));
      const before = BigInt(run.context_seq) + 1n;
      const history = await api<Message[]>(
        `/conversations/${room}/messages?all=true&limit=100&before=${before}`,
      );
      const replies = await api<Message[]>(
        `/conversations/${room}/messages?threadRootId=${root.id}&limit=100&before=${before}`,
      );
      const result = await collector.collect({
        roomId: room,
        execution: run,
        api,
        history,
        source: question,
        thread: { root, replies },
        media: {
          download: async (room, id) => {
            const metadata = await api<{ url: string }>(
              `/conversations/${room}/media/${id}`,
            );
            const bytes = await transfer(metadata.url);
            expect(bytes.status).toBe(200);
            expect(await bytes.text()).toBe("hello");
            return { id };
          },
        },
      });
      expect(result.attachments.map((item) => item.id)).toEqual([file.id]);
      await finish(run);
      previous = run;
    }
    const thread = await mobile.load(room, undefined, root.id);
    expect(
      thread.messages.filter((message) => message.authorId === bot),
    ).toHaveLength(2);
    expect(
      thread.messages
        .filter((message) => message.authorId === bot)
        .every((message) => message.threadRootId === root.id),
    ).toBe(true);
  },
);

test.skipIf(!source)(
  "Given 原手机Thread与桌面贴回/预览 When 丢响应重启、旧话题分页与引用 Then 真实HTTP恢复同一消息且不唤醒伙伴",
  async () => {
    let h = await harness();
    const { human, bot } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "原Thread入口",
        participants: [bot],
      })
    ).data.id;
    await h.call(`/conversations/${room}`, "PATCH", {
      operationId: randomUUID(),
      expectedRevision: 1,
      responseMode: "mentioned",
    });
    let drop = false;
    const routes: string[] = [];
    const api: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ): Promise<T> => {
      routes.push(route);
      const reply = await h.call(route, method, body, actor);
      if (reply.status !== 200)
        throw new upstream.ChatResponseError(
          reply.data.error.code,
          reply.status,
        );
      if (drop && method === "POST" && route.endsWith("/messages")) {
        drop = false;
        throw Error("合成丢失响应");
      }
      return reply.data as unknown as T;
    };
    let mobile = upstream.createChatServerClient(api);
    const send = (text: string, threadRootId?: string) =>
      mobile.send(room, {
        clientId: randomUUID(),
        text,
        mentions: { all: false, botIds: [] },
        threadRootId,
      });
    const root = await send("原手机创建话题源"),
      other = await send("另一个话题源");
    const input = {
      clientId: randomUUID(),
      text: "冻结的Thread回复",
      mentions: { all: false, botIds: [] },
      threadRootId: root.id,
    };
    const durable: { body?: unknown; save(body: unknown): Promise<void> } = {
      async save(body) {
        this.body = structuredClone(body);
      },
    };
    drop = true;
    await expect(mobile.send(room, input, durable)).rejects.toThrow(
      "合成丢失响应",
    );
    const dir = h.root;
    await h.close();
    h = await harness(dir);
    mobile = upstream.createChatServerClient(api);
    const reply = await mobile.send(room, input, durable);
    expect(reply.threadRootId).toBe(root.id);
    expect(
      (await mobile.load(room, undefined, root.id)).messages.map((m) => m.id),
    ).toEqual([reply.id, root.id]);
    await send("另一话题的私有上下文", other.id);
    const quoted = await mobile.send(room, {
      clientId: randomUUID(),
      text: "同话题引用",
      mentions: { all: false, botIds: [] },
      threadRootId: root.id,
      quote: { messageId: reply.id },
    });
    await expect(
      mobile.send(room, {
        clientId: randomUUID(),
        text: "禁止跨话题",
        mentions: { all: false, botIds: [] },
        threadRootId: other.id,
        quote: { messageId: reply.id },
      }),
    ).rejects.toThrow("QUOTE_UNAVAILABLE");
    const mainQuote = await mobile.send(room, {
      clientId: randomUUID(),
      text: "主群源可在话题引用",
      mentions: { all: false, botIds: [] },
      threadRootId: root.id,
      quote: { messageId: root.id },
    });
    const page = await mobile.load(room, undefined, root.id);
    await mobile.markRead(
      room,
      page,
      page.messages.map((m) => m.id),
    );
    expect(
      page.snapshot.reads.find((r) => r.thread_key === root.id)?.read_seq,
    ).toBe(mainQuote.seq);
    expect(
      (await mobile.load(room)).messages.every((m) => m.threadRootId === null),
    ).toBe(true);
    const desktop = upstream.desktopThreadActions(api, human);
    const share = await desktop.shareToMain({
      groupId: room,
      messageId: reply.id,
    });
    expect(share.ok).toBe(true);
    expect(
      (await desktop.shareToMain({ groupId: room, messageId: reply.id }))
        .messageId,
    ).toBe(share.messageId);
    expect(
      (
        await h.call(
          "/executions/claim",
          "POST",
          {
            operationId: randomUUID(),
            executorId: "thread-test",
            accessPolicyVersion: 1,
          },
          bot,
        )
      ).data.execution,
    ).toBeNull();
    for (let i = 0; i < 105; i++) await send(`合成主群历史${i}`);
    const latest = await mobile.load(room);
    const rootNow = await api<WireMessage>(
      `/conversations/${room}/messages/${root.id}`,
    );
    expect(rootNow.replyCount).toBe(3);
    expect(latest.snapshot.messages).toHaveLength(100);
    const projection = upstream.createThreadProjection({
      threadPage: (room, root, limit, before) =>
        api(
          `/conversations/${room}/messages?threadRootId=${root}&limit=${limit}${before ? "&before=" + before : ""}`,
        ),
      message: (room, id) => api(`/conversations/${room}/messages/${id}`),
      filled: () => {},
    });
    try {
      routes.length = 0;
      expect(
        projection
          .previews(room, [rootNow], latest.snapshot.messages)
          .has(root.id),
      ).toBe(false);
      await projection.settled();
      expect(
        projection
          .previews(room, [rootNow], latest.snapshot.messages)
          .get(root.id)
          ?.replies.map((m) => m.id),
      ).toEqual([quoted.id, mainQuote.id]);
      expect(
        routes.some((route) =>
          route.includes(`threadRootId=${root.id}&limit=6`),
        ),
      ).toBe(true);
      const shared = await api<WireMessage>(
        `/conversations/${room}/messages/${share.messageId}`,
      );
      projection.shareSources(room, [shared], latest.snapshot.messages);
      await projection.settled();
      expect(
        projection
          .shareSources(room, [shared], latest.snapshot.messages)
          .get(reply.id)?.authorId,
      ).toBe(human);
    } finally {
      projection.dispose();
    }
    h.revoked.add("one:a");
    await expect(mobile.load(room, undefined, root.id)).rejects.toMatchObject({
      status: 401,
    });
  },
);

test.skipIf(!source)(
  "Given 原完整历史缓存 When 混合快照/分话题覆盖、离线增量与重连 Then 不把其他话题混入缓存页",
  async () => {
    const h = await harness();
    const { human, bot } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "原话题持久投影",
        participants: [bot],
      })
    ).data.id;
    const api: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ): Promise<T> => {
      const reply = await h.call(route, method, body, actor);
      if (reply.status !== 200)
        throw new upstream.ChatResponseError(
          reply.data.error.code,
          reply.status,
        );
      return reply.data as unknown as T;
    };
    const mobile = upstream.createChatServerClient(api);
    const send = (text: string, threadRootId?: string) =>
      mobile.send(room, {
        clientId: randomUUID(),
        text,
        threadRootId,
        mentions: { all: false, botIds: [human] },
      });
    const a = await send("源A"),
      b = await send("源B");
    const first = await send("话题A回复", a.id);
    await send("话题B回复", b.id);
    const store = new Map<string, unknown>();
    const make = () =>
      upstream.createChatHistory({
        api,
        store: {
          read: async (room) => structuredClone(store.get(room)),
          write: async (room, state) => {
            store.set(room, structuredClone(state));
          },
        },
        current: () => true,
        newGeneration: randomUUID,
      });
    let history = make();
    const snapshot = await history.snapshot(room);
    const query = new URLSearchParams({ threadRootId: a.id, limit: "100" });
    expect((await history.page(room, query)).map((m) => m.id)).toEqual([
      first.id,
    ]);
    expect(
      (await history.page(room, new URLSearchParams({ limit: "100" }))).map(
        (m) => m.id,
      ),
    ).toEqual([b.id, a.id]);
    const later = await send("离线A回复", a.id);
    const changes = await api<Batch>(
      `/changes?scope=conversation:${room}&after=${snapshot.cursor}`,
    );
    await history.receive(room, changes, snapshot.cursor);
    expect((await history.page(room, query)).map((m) => m.id)).toEqual([
      later.id,
      first.id,
    ]);
    history = make();
    history.reconnect();
    expect((await history.page(room, query)).map((m) => m.id)).toEqual([
      later.id,
      first.id,
    ]);
    expect(
      (await history.page(room, new URLSearchParams({ limit: "100" }))).every(
        (m) => m.threadRootId === null,
      ),
    ).toBe(true);
  },
);
