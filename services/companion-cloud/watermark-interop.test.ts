import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import type { Block, Execution, GroupPlan, Message } from "./state.ts";

const source = process.env.OLUME_CLIENT_SOURCE;
interface ConsumerMessage extends Omit<Message, "threadRootId"> {
  threadRootId: string | null;
}
interface Attachment {
  id: string;
  name: string;
}
interface Consumers {
  collect(input: {
    roomId: string;
    execution: Pick<
      Execution,
      "context_seq" | "attachment_after_seq" | "plan_step"
    >;
    api<T>(route: string): Promise<T>;
    media: { download(room: string, id: string): Promise<Attachment> };
    history: ConsumerMessage[];
    source?: ConsumerMessage;
    thread?: { root?: ConsumerMessage; replies: ConsumerMessage[] };
    plan?: GroupPlan;
  }): Promise<{
    history: ConsumerMessage[];
    attachments: Attachment[];
    missingAttachments: string[];
    mediaDelivery: Map<string, "included" | "not-included">;
  }>;
}
let upstream: Consumers;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-watermarks.ts",
    ],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: "pipe",
    },
  );
  upstream = (await import(
    path.join(process.cwd(), ".codex-audit/watermark-consumer.mjs")
  )) as Consumers;
});

test.skipIf(!source)(
  "Given 原附件消费者和超过100条历史 When 失败重试/成功重启 Then HTTP跨页、实际字节与水位共同生效",
  async () => {
    const options = {
      objects: { publicBaseUrl: "https://watermark-objects.test" },
    };
    let h = await harness(undefined, options);
    const { bot } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "附件原消费者",
        participants: [bot],
      })
    ).data.id;
    expect(
      (
        await h.call(`/conversations/${room}`, "PATCH", {
          operationId: randomUUID(),
          responseMode: "mentioned",
          expectedRevision: 1,
        })
      ).status,
    ).toBe(200);
    const transfer = (url: string, init?: RequestInit) => {
      const target = new URL(url);
      return fetch(h.url + target.pathname + target.search, init);
    };
    const fileBytes = new Map<string, string>();
    async function upload(name: string) {
      const body = `synthetic ${name}`;
      const prepared = await h.call(`/conversations/${room}/media`, "POST", {
        operationId: randomUUID(),
        name,
        type: "text/plain",
        size: Buffer.byteLength(body),
      });
      expect(prepared.status).toBe(200);
      const file = prepared.data as unknown as {
        id: string;
        uploadUrl: string;
      };
      expect(
        (
          await transfer(file.uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": "text/plain" },
            body,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await h.call(
            `/conversations/${room}/media/${file.id}/complete`,
            "POST",
            { operationId: randomUUID() },
          )
        ).status,
      ).toBe(200);
      fileBytes.set(file.id, body);
      return { type: "media", mediaId: file.id, caption: name } satisfies Block;
    }
    async function post(content: Block[], trigger = false) {
      const reply = await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: randomUUID(),
        content,
        mentions: trigger ? [bot] : [],
      });
      expect(reply.status).toBe(200);
      return reply.data as unknown as Message;
    }
    async function claim() {
      const reply = await h.call(
        "/executions/claim",
        "POST",
        {
          operationId: randomUUID(),
          executorId: "original-watermark",
          accessPolicyVersion: 1,
        },
        bot,
      );
      expect(reply.status).toBe(200);
      return reply.data.execution as unknown as Execution;
    }
    const finish = (run: Execution, action: string) =>
      h.call(
        `/conversations/${room}/executions/${run.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "original-watermark",
          epoch: run.epoch,
          action,
        },
        bot,
      );
    const older = await upload("older.txt"),
      unavailable = await upload("retry.txt");
    await post([older, unavailable]);
    for (let i = 0; i < 105; i++)
      await post([{ type: "text", text: `合成历史 ${i}` }]);
    const focused = await upload("request.txt");
    let current = await post([focused], true);
    let failDownload = true;
    const queries: string[] = [];
    const downloaded: string[] = [];
    const api = async <T>(route: string): Promise<T> => {
      queries.push(route);
      const reply = await h.call(route, "GET", undefined, bot);
      expect(reply.status).toBe(200);
      return reply.data as unknown as T;
    };
    const media = {
      download: async (_room: string, id: string) => {
        if (failDownload && id === unavailable.mediaId)
          throw Error("合成暂时下载失败");
        const metadata = await api<{ url: string; name: string }>(
          `/conversations/${room}/media/${id}`,
        );
        const response = await transfer(metadata.url);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe(fileBytes.get(id));
        downloaded.push(id);
        return { id, name: metadata.name };
      },
    };
    async function collect(run: Execution) {
      queries.length = 0;
      downloaded.length = 0;
      const history = await api<Message[]>(
        `/conversations/${room}/messages?all=true&limit=100&before=${BigInt(run.context_seq) + 1n}`,
      );
      return upstream.collect({
        roomId: room,
        execution: run,
        api,
        media,
        history,
        source: current,
      });
    }
    const first = await claim();
    expect(first.attachment_after_seq).toBe("0");
    const firstFiles = await collect(first);
    expect(firstFiles.history).toHaveLength(100);
    expect(
      queries.filter((route) => route.includes("/messages?")),
    ).toHaveLength(2);
    expect(firstFiles.attachments.map((file) => file.id)).toEqual([
      focused.mediaId,
      older.mediaId,
    ]);
    expect(firstFiles.missingAttachments).toEqual(["retry.txt"]);
    expect(firstFiles.mediaDelivery.get(unavailable.mediaId)).toBe(
      "not-included",
    );
    expect((await finish(first, "fail")).status).toBe(200);
    current = await post([{ type: "text", text: "重试文件" }], true);
    const retry = await claim();
    expect(retry.attachment_after_seq).toBe("0");
    failDownload = false;
    expect((await collect(retry)).attachments).toHaveLength(3);
    expect((await finish(retry, "complete")).status).toBe(200);
    const dir = h.root;
    await h.close();
    h = await harness(dir, options);
    const fresh = await upload("fresh.txt");
    current = await post([fresh], true);
    const next = await claim();
    expect(next.attachment_after_seq).toBe(retry.context_seq);
    expect((await collect(next)).attachments.map((file) => file.id)).toEqual([
      fresh.mediaId,
    ]);
    expect(downloaded).toEqual([fresh.mediaId]);
    h.revoked.add("one:a");
    expect(
      (
        await h.call(
          `/conversations/${room}/media/${older.mediaId}`,
          "GET",
          undefined,
          bot,
        )
      ).status,
    ).toBe(401);
  },
);

function message(seq: number): ConsumerMessage {
  return {
    id: randomUUID(),
    seq: String(seq),
    authorId: randomUUID(),
    author: { kind: "human", name: "合成用户" },
    content: [{ type: "media", mediaId: randomUUID(), caption: `file-${seq}` }],
    createdAt: new Date().toISOString(),
    deleted: false,
    threadRootId: null,
    origin: "user",
  };
}
const noPage = async <T>(): Promise<T> => {
  throw Error("不应额外读页");
};

test.skipIf(!source)(
  "Given 原附件收集算法 When 下载失败与40文件上限 Then 优先当前请求、并发至多4且保留缺失文件名",
  async () => {
    const history = Array.from({ length: 45 }, (_, i) => message(i + 1));
    const focus = history[0]!;
    const failedId = history[44]!.content[0]!.mediaId!;
    const foreign = { ...message(46), threadRootId: randomUUID() };
    const deleted = { ...message(47), deleted: true };
    let active = 0,
      peak = 0;
    const result = await upstream.collect({
      roomId: randomUUID(),
      execution: { context_seq: "47", attachment_after_seq: "0" },
      api: noPage,
      media: {
        download: async (_room, id) => {
          active++;
          peak = Math.max(active, peak);
          try {
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (id === failedId) throw Error("合成失败");
            return { id, name: id };
          } finally {
            active--;
          }
        },
      },
      history: [...history, foreign, deleted],
      source: focus,
    });
    expect(peak).toBe(4);
    expect(result.attachments).toHaveLength(40);
    expect(result.attachments[0]!.id).toBe(focus.content[0]!.mediaId);
    expect(result.missingAttachments).toEqual([
      "file-45",
      "file-5",
      "file-4",
      "file-3",
      "file-2",
    ]);
    expect(result.mediaDelivery.has(foreign.content[0]!.mediaId!)).toBe(false);
    expect(result.mediaDelivery.has(deleted.content[0]!.mediaId!)).toBe(false);
  },
);

test.skipIf(!source)(
  "Given 原Thread附件算法合成输入 When 文件在水位之前 Then 仍重送当前Thread文件且不包含其他Thread",
  async () => {
    const root = message(1),
      reply = { ...message(2), threadRootId: root.id },
      other = { ...message(3), threadRootId: randomUUID() };
    const result = await upstream.collect({
      roomId: randomUUID(),
      execution: { context_seq: "4", attachment_after_seq: "4" },
      api: noPage,
      media: { download: async (_room, id) => ({ id, name: id }) },
      history: [other],
      source: reply,
      thread: { root, replies: [reply] },
    });
    expect(result.attachments.map((file) => file.id)).toEqual([
      reply.content[0]!.mediaId,
      root.content[0]!.mediaId,
    ]);
    expect(result.missingAttachments).toEqual([]);
  },
);
