import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import type { Message } from "./state.ts";
import type { BotGroupQuoteView } from "./upstream/botGroupQuote.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface SendInput {
  clientId: string;
  text: string;
  mentions: { all: boolean; botIds: string[] };
  quote?: { messageId: string };
  conversationKind?: "direct";
}
interface Consumers {
  desktop(
    api: Request,
    selfId: string,
  ): {
    quote(
      room: string,
      id: string,
      direct?: boolean,
    ): Promise<BotGroupQuoteView & { recipientActorId?: string }>;
  };
  ChatResponseError: new (code: string, status: number) => Error;
  createChatServerClient(api: Request): {
    send(
      room: string,
      input: SendInput,
      durable?: { body?: unknown; save(body: unknown): Promise<void> },
    ): Promise<Message>;
  };
  quoteContext(
    message: Message,
    history: Message[],
  ): {
    quote?: {
      messageId: string;
      from: string;
      text: string;
      deleted?: boolean;
    };
  };
  buildBotGroupQuoteCard(quote: BotGroupQuoteView): unknown;
}

test.skipIf(!source)(
  "Given 原完整手机消费者与桌面引用读取 When 丢响应/成员变化/服务重启 Then 实际HTTP冻结快照与回执一致",
  async () => {
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "services/companion-cloud/verify-upstream-quotes.ts",
      ],
      { cwd: process.cwd(), env: process.env, stdio: "pipe" },
    );
    const upstream = (await import(
      path.join(process.cwd(), ".codex-audit/quote-consumer.mjs")
    )) as Consumers;
    const options = {
      objects: {
        publicBaseUrl: "https://quote-objects.test",
        ownerBytes: 10000,
        totalBytes: 20000,
        uploadLifetimeMs: 60000,
        orphanLifetimeMs: 120000,
      },
    };
    let h = await harness(undefined, options);
    const { human, bot, room: direct } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "原引用消费者",
        participants: [bot],
      })
    ).data.id;
    const media = (
      await h.call(`/conversations/${room}/media`, "POST", {
        operationId: randomUUID(),
        name: "证据.txt",
        type: "text/plain",
        size: 5,
      })
    ).data as unknown as { id: string; uploadUrl: string };
    const upload = new URL(media.uploadUrl);
    expect(
      (
        await fetch(h.url + upload.pathname + upload.search, {
          method: "PUT",
          headers: { "Content-Type": "text/plain" },
          body: "hello",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call(
          `/conversations/${room}/media/${media.id}/complete`,
          "POST",
          { operationId: randomUUID() },
        )
      ).status,
    ).toBe(200);
    const original = (
      await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: randomUUID(),
        content: [{ type: "text", text: "合成原请求" }],
        mentions: [bot],
      })
    ).data.id;
    const run = (
      await h.call(
        "/executions/claim",
        "POST",
        {
          operationId: randomUUID(),
          executorId: "quote-worker",
          accessPolicyVersion: 1,
          planVersion: 1,
        },
        bot,
      )
    ).data.execution;
    expect(run).not.toBeNull();
    const completed = await h.call(
      `/conversations/${room}/executions/${run.id}`,
      "POST",
      {
        operationId: randomUUID(),
        executorId: "quote-worker",
        epoch: run.epoch,
        action: "complete",
        content: [
          { type: "text", text: "  原始\n\n答复  " },
          { type: "media", mediaId: media.id, caption: "证据.txt" },
        ],
      },
      bot,
    );
    expect(completed.status).toBe(200);
    const snap = (await h.call(`/conversations/${room}/snapshot`))
      .data as unknown as { messages: Message[] };
    const answer = snap.messages.find((m) => m.authorId === bot)!;
    const sentBodies: unknown[] = [];
    let loseResponse = true;
    const operationId = randomUUID();
    const api: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ) => {
      const response = await h.call(route, method, body, actor);
      if (response.status >= 400)
        throw new upstream.ChatResponseError(
          response.data.error.code,
          response.status,
        );
      if (
        method === "POST" &&
        route.endsWith("/messages") &&
        (body as { operationId?: string })?.operationId === operationId
      ) {
        sentBodies.push(structuredClone(body));
        if (loseResponse) {
          loseResponse = false;
          throw Error("NETWORK_ERROR");
        }
      }
      return response.data as T;
    };
    const desktop = upstream.desktop(api, human);
    const quote = await desktop.quote(room, answer.id);
    expect(quote).toMatchObject({
      messageId: answer.id,
      excerpt: "原始 答复",
      recipientActorId: bot,
      attachmentCount: 1,
      attachmentName: "证据.txt",
    });
    await expect(desktop.quote(direct, answer.id, true)).rejects.toThrow(
      "QUOTE_UNAVAILABLE",
    );
    const input: SendInput = {
      clientId: operationId,
      text: "引用后继续",
      mentions: { all: false, botIds: [] },
      quote: { messageId: answer.id },
    };
    let savedBody: unknown;
    await expect(
      upstream.createChatServerClient(api).send(room, input, {
        save: async (body) => {
          savedBody = structuredClone(body);
        },
      }),
    ).rejects.toThrow("NETWORK_ERROR");
    expect(sentBodies[0]).toMatchObject({
      mentions: [bot],
      content: [
        expect.objectContaining({ namespace: "cindy.quote" }),
        { type: "text", text: "引用后继续" },
      ],
    });
    await h.call(`/actors/${bot}`, "PATCH", { name: "更名后的伙伴" });
    await h.call(`/conversations/${room}/members`, "POST", {
      operationId: randomUUID(),
      actorId: bot,
      action: "remove",
    });
    const dir = h.root;
    await h.close();
    h = await harness(dir, options);
    const repeated = await upstream
      .createChatServerClient(api)
      .send(room, input, {
        body: savedBody,
        save: async () => {
          throw Error("不应重新准备");
        },
      });
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[1]).toEqual(sentBodies[0]);
    const current = (await h.call(`/conversations/${room}/snapshot`))
      .data as unknown as { messages: Message[] };
    expect(current.messages.filter((m) => m.id === repeated.id)).toHaveLength(
      1,
    );
    const persisted = current.messages.find((m) => m.id === repeated.id)!;
    expect(upstream.quoteContext(persisted, current.messages)).toEqual({
      quote: {
        messageId: answer.id,
        from: answer.author.name,
        text: "原始 答复",
        attachments: 1,
        attachmentName: "证据.txt",
      },
    });
    const deleted = { ...answer, deleted: true, content: [] };
    expect(upstream.quoteContext(persisted, [deleted])).toEqual({
      quote: { messageId: answer.id, deleted: true },
    });
    expect(
      (await desktop.quote(room, original)).recipientActorId,
    ).toBeUndefined();
    const nested = await desktop.quote(room, repeated.id);
    expect(nested.excerpt).toBe("引用后继续");

    const dmSource = (
      await h.call(`/conversations/${direct}/messages`, "POST", {
        operationId: randomUUID(),
        content: [{ type: "text", text: "私聊原文" }],
        mentions: [],
      })
    ).data.id;
    const dmQuote = await desktop.quote(direct, dmSource, true);
    expect(dmQuote.authorKind).toBe("user");
    const dm = await upstream
      .createChatServerClient(api)
      .send(direct, {
        clientId: randomUUID(),
        text: "私聊引用",
        mentions: { all: false, botIds: [] },
        conversationKind: "direct",
        quote: { messageId: dmSource },
      });
    expect(dm.threadRootId).toBeNull();
    expect(dm.content[0]?.namespace).toBe("cindy.quote");
  },
);
