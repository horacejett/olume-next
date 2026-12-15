import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { transform } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import WebSocket from "ws";
import { z } from "zod";
import { cleanups, harness, setup } from "./testHarness.ts";

// integration 测试价值（耗时见专项报告）：0.1.51 的夹具只能载入 v180，无法验证 v184 的入口。
// 真实 /v1/ws 提示遇到滞留的空探测时，原桌面轮询器仍应只通过 HTTP 领取一次。
// 每次只装入一个正式版本，避免将同一轮询器的 18 项原测重复计入套件。
const v184 = Boolean(process.env.OLUME_V184_SOURCE);
const source = process.env.OLUME_V184_SOURCE || process.env.OLUME_V180_SOURCE;
const version = v184 ? "v0.1.184" : "v0.1.180";
const tests = { afterEach, beforeEach, expect, it, vi };
interface Consumer {
  registerTests(api: typeof tests): void;
  create(
    bot: string,
    me: unknown,
    id: z.ZodString,
    ports: {
      probe(ids: string[]): Promise<unknown>;
      claim(id: string): Promise<unknown>;
      accept(result: unknown): void;
      empty(id: string): void;
      failed(error: unknown): void;
    },
  ): { tick(): void; receive(event: unknown): void; dispose(): void };
}

// makecindy/cindy v0.1.180 @ 21acff9a35e687a93d02b7a228807e8199fbf7a2，Apache-2.0。
// v0.1.184 @ 5703027da876b87484cb7f8fc37086b9fae8e332，执行相同，服务入口行号移动。
// 保留轮询、传输恢复和原测试正文，在同一模块中注入 Vitest 并解析原相对依赖。
async function load(root: string): Promise<Consumer> {
  if (!path.isAbsolute(root)) throw Error(`${version} 源码根必须是绝对路径`);
  async function lines(file: string, blob: string) {
    const raw = await readFile(path.join(root, "apps/desktop/src/main/maker-ipc", file));
    const hash = createHash("sha1").update(`blob ${raw.length}\0`).update(raw).digest("hex");
    if (hash !== blob) throw Error(`上游文件不匹配：${file}`);
    const rows = raw.toString().split("\n");
    return (first: number, last?: number) => rows.slice(first - 1, last).join("\n");
  }
  const [recovery, polling, cases, server] = await Promise.all([
    lines("chatTransportRecovery.ts", "bb94c670e7fa674c58a4c289268c66e21c34c815"),
    lines("chatWorkPolling.ts", "d3bd67cd576209ab2d9afe6cd4ac113ca0609a45"),
    lines("__tests__/chatWorkPolling.test.ts", "6f760be5437f326d19042f390ff756a0058d71b6"),
    lines(
      "chatServer.ts",
      v184 ? "8c7470d28ff29fcbaa53c9be013363bdc3df5175" : "957449b2c0014bc3a495ba389720280b6484d731",
    ),
  ]);
  // 只注册一个本机空闲伙伴，保留原能力协商、通知筛选和唤醒逻辑。
  const original = `
    ${recovery(1)}
    ${polling(2)}
    export function registerTests({afterEach,beforeEach,expect,it,vi}) {
      ${cases(3)}
    }
    export function create(botId,me,id,ports) {
      const actors = [{ id: botId }], claimable = actor => actor.id === botId;
      const assistantActorId = null, boundAssistantDevice = false, selfId = me.actor.id;
      const noop = () => {}, noteUnresolvedWork = noop, executionCore = { noteRoomWork: noop };
      const personalMask = false, connected = true, errorInfo = () => ({});
      ${v184 ? server(552, 553) : server(548, 549)}
      let busy = false;
      const workPolling = createChatWorkPolling({
        ...ports, current: () => true, gate: createWorkRequestGate(errorInfo), errorInfo,
        actors: () => [{ id: botId, ready: true, busy }], scan: async () => {}, disabled: noop,
        accept(run) { busy = true; ports.accept(run); },
        ${v184 ? server(3084, 3085) : server(3017, 3018)}
      });
      ${v184 ? server(1348, 1351) : server(1335, 1338)}
      ${v184 ? server(3119, 3122) : server(3052, 3055)}
      function receive(event) {
        for (const change of event.changes) {
          ${v184 ? server(1712, 1727) : server(1698, 1713)}
        }
      }
      return { ...workPolling, receive };
    }
  `;
  const { code } = await transform(original, { loader: "ts", format: "esm", target: "node22" });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

const original = source ? await load(source) : undefined;
if (original) describe(`Cindy ${version} 原轮询测试`, () => original.registerTests(tests));

test.skipIf(!original)("原桌面消费者收到账号通知后越过滞留的空探测，只领取一次", async () => {
  const h = await harness(undefined, { workNotifications: true });
  const { bot, room, human } = await setup(h);
  const me = (await h.call("/me")).data;
  expect(me).toMatchObject({ capabilities: { workAvailabilityVersion: 1 } });
  expect(me).not.toHaveProperty("capabilities.workNotificationsVersion");
  const ws = new WebSocket(h.url.replace("http:", "ws:") + "/v1/ws");
  cleanups.push(async () => ws.terminate());
  const scope = "actor:" + human;
  const send = (value: object) => ws.send(JSON.stringify(value));
  await once(ws, "open");
  send({ type: "auth", token: "one:a" });
  const [ready] = await once(ws, "message");
  expect(JSON.parse(String(ready))).toMatchObject({ type: "ready", actorId: human });
  const accept = vi.fn(),
    empty = vi.fn(),
    failed = vi.fn();
  const claim = vi.fn(async (actor: string) => {
    const { status, data } = await h.call(
      "/executions/claim",
      "POST",
      { operationId: randomUUID(), executorId: version, directRoomVersion: 1 },
      actor,
    );
    if (status !== 200) throw Error(data.error.code);
    return data.execution;
  });
  // 让 HTTP 空探测先返回，等 WS 提示触发领取后才把旧结果交给原轮询器。
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let snapshot: unknown;
  const probe = async (botIds: string[]) => {
    const { data } = await h.call("/executions/availability", "POST", { botIds });
    const result = z.object({ items: z.array(z.unknown()) }).parse(data);
    snapshot = result;
    await held;
    return result.items;
  };
  const client = original!.create(bot, me, z.string().uuid(), { probe, claim, accept, empty, failed });
  cleanups.push(async () => {
    client.dispose();
    release();
  });
  const hints: unknown[] = [];
  let subscribed = false;
  ws.on("message", (raw) => {
    const frame = JSON.parse(raw.toString()) as {
      type: string;
      scope: string;
      cursor: string;
      changes: { type: string }[];
    };
    if (frame.type !== "changes" || frame.scope !== scope) return;
    subscribed = true;
    hints.push(...frame.changes.filter((change) => change.type === "work.available"));
    client.receive(frame);
    send({ type: "ack", scope, cursor: frame.cursor });
  });
  send({ type: "subscribe", scope, after: "0" });
  client.tick();
  await expect.poll(() => subscribed).toBe(true);
  await expect.poll(() => snapshot).toEqual({ items: [{ botId: bot, pending: false, enabled: true }] });
  const sent = await h.call(
    `/conversations/${room}/messages`,
    "POST",
    { operationId: randomUUID(), content: [{ type: "text", text: "合成消息" }] },
    undefined,
    "one:b",
  );
  expect(sent.status).toBe(200);
  await expect.poll(() => accept.mock.calls.length, { timeout: 2000 }).toBe(1);
  expect(accept).toHaveBeenCalledWith(
    expect.objectContaining({
      source_message_id: sent.data.id,
      bot_id: bot,
      conversation_id: room,
      status: "running",
    }),
  );
  release();
  // real-wait: 原消费者和回环连接共用真实计时，跨过 wake() 的 250ms 合并窗口确认没有重复领取。
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(hints).toEqual([
    {
      type: "work.available",
      entityId: human,
      data: { work: [{ botId: bot, conversationId: room }] },
    },
  ]);
  expect(claim).toHaveBeenCalledExactlyOnceWith(bot);
  expect(accept).toHaveBeenCalledOnce();
  expect(empty).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
});
