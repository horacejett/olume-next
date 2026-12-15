import { randomUUID } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, vi } from "vitest";
import WebSocket from "ws";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { claim } from "./externalCompanionTestHarness.ts";
import { guestClaim, guestFinish, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import * as plans from "./sharedPlanTestHarness.ts";
import type { Execution } from "./state.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";
import { connect, observe } from "./workNotificationTestHarness.ts";

const options = { workNotifications: true };

// 测试价值（integration，真实 /v1/ws 与 HTTP，耗时见专项报告）
// 0.1.51 只在增量里提示。已有补扫测试不能发现本人订阅在最后一次写入后静默的问题。
// 最小输入为一条延期消息或一次失联租约，推进业务时钟和原有会话检查，观察提示、确认和领取。
function useSessionClock() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  cleanups.push(async () => {
    vi.useRealTimers();
  });
  return (ticks = 1) => vi.advanceTimersByTimeAsync(ticks * 1000);
}

test("延期期间没有其他写入，到点只发同游标提示，ACK、历史和下一条增量不受影响", async () => {
  const tick = useSessionClock();
  const bridge = mockAccountBridge();
  const { h, room, external, guest } = await plans.sharedFixture({ ...bridge.options, ...options });
  const ws = await connect(h.url, guest, "two:a");
  const before = ws.cursor();
  const source = await guestPost(h, room, external, "one:a", { deferExecution: true });
  expect(source.status).toBe(200);
  await observe(ws.cursor).not.toBe(before);
  const cursor = ws.cursor();
  const history = () =>
    h.call(`/changes?scope=${ws.scope}&after=${cursor}`, "GET", undefined, undefined, "two:a");
  const original = await history();
  expect(original.status).toBe(200);
  const calls = bridge.calls.length;
  const frames = ws.frames.length;
  h.advance(119_999);
  await tick(5);
  expect(bridge.calls).toHaveLength(calls);
  expect(ws.frames).toHaveLength(frames);
  h.advance(1);
  await tick();
  await observe(ws.hints).toEqual([{ botId: external, conversationId: room }]);
  expect(ws.frames.at(-1)).toEqual({
    type: "changes",
    scope: ws.scope,
    cursor,
    changes: [{ type: "work.available", entityId: guest, data: { work: ws.hints() } }],
  });
  for (const ack of [cursor, before, cursor]) ws.send({ type: "ack", scope: ws.scope, cursor: ack });
  await tick(5);
  expect(bridge.calls.slice(calls)).toEqual([[key("one"), key("two")].sort()]);
  expect(ws.frames).toHaveLength(frames + 1);
  expect(await history()).toEqual(original);
  expect((await plans.claim(h, external)).data.execution).toMatchObject({
    source_message_id: source.data.id,
    status: "running",
  });
  await observe(ws.cursor).not.toBe(cursor);
  expect(ws.hints()).toHaveLength(1);
});

test("SQLite 冷恢复后从最新游标订阅，续租推迟接棒，失联到期才唤醒另一位主人", async () => {
  const tick = useSessionClock();
  const { h, room, bot, external, guest } = await plans.sharedFixture({ groupSingleSpeaker: false });
  expect((await guestPost(h, room, bot, "one:a", { mentions: [bot, external] })).status).toBe(200);
  const first = (await guestClaim(h, bot)).data.execution as Execution;
  expect(first).toMatchObject({ bot_id: bot, status: "running" });
  const reader = await connect(h.url, guest, "two:a");
  const cursor = reader.cursor();
  await h.close();
  const root = await realpath(h.root);
  migrateBotStorage("import", root);
  const bridge = mockAccountBridge();
  const restored = await harness(root, {
    ...options,
    ...bridge.options,
    openStorage: openSqliteModelStorage,
  });
  const next = await connect(restored.url, guest, "two:a", cursor);
  restored.advance(30_000);
  expect((await guestFinish(restored, first, "heartbeat")).status).toBe(200);
  const calls = bridge.calls.length;
  restored.advance(31_000);
  await tick();
  expect(bridge.calls).toHaveLength(calls);
  expect(next.hints()).toEqual([]);
  restored.advance(29_000);
  await tick();
  await observe(next.hints).toEqual([{ botId: external, conversationId: room }]);
  expect(next.cursor()).toBe(cursor);
  expect((await claim(restored, external)).data.execution).toMatchObject({
    status: "running",
    bot_id: external,
  });
  expect((await guestFinish(restored, first, "heartbeat")).status).toBe(409);
});

test.each(["等待授权时停止", "停止后还有排队任务"])(
  "租约到期，%s，不能误报已停止的执行或漏报下一条",
  async (mode) => {
    const tick = useSessionClock();
    const bridge = mockAccountBridge();
    const h = await harness(undefined, { ...options, ...bridge.options });
    const { human, bot } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "停止",
        participants: [bot],
      })
    ).data.id;
    expect((await guestPost(h, room, bot, "one:a")).status).toBe(200);
    const run = (await guestClaim(h, bot)).data.execution;
    const stop = async () => {
      const result = await h.call(`/conversations/${room}/executions/${run.id}/control`, "POST", {
        operationId: randomUUID(),
        action: "stop",
      });
      expect(result.data).toMatchObject({ status: "stopping" });
    };
    if (mode === "停止后还有排队任务") {
      await stop();
      const queued = await guestPost(h, room, bot, "one:a");
      const ws = await connect(h.url, human);
      const count = ws.hints().length;
      h.advance(60_000);
      await tick();
      await observe(ws.hints).toHaveLength(count + 1);
      expect((await guestClaim(h, bot)).data.execution).toMatchObject({ source_message_id: queued.data.id });
    } else {
      const ws = await connect(h.url, human);
      const cursor = ws.cursor();
      const count = ws.hints().length;
      bridge.beforeNextReply(stop);
      h.advance(60_000);
      await tick();
      await observe(ws.cursor).not.toBe(cursor);
      expect(ws.hints()).toHaveLength(count);
      expect((await guestClaim(h, bot)).data.execution).toBeNull();
    }
  },
);

test("重连恢复到期时间时，前 128 个没有工作的房间不挤掉后面的延期任务", async () => {
  const tick = useSessionClock();
  const init = await harness();
  const { human, bot } = await setup(init);
  const room = (
    await init.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "排在后面",
      participants: [bot],
    })
  ).data.id;
  const before = await connect(init.url, human);
  const previous = before.cursor();
  expect((await guestPost(init, room, bot, "one:a", { deferExecution: true })).status).toBe(200);
  await observe(before.cursor).not.toBe(previous);
  const after = before.cursor();
  await init.close();
  const state = await plans.stored(init);
  const owner = state.owners[key("one")]!;
  const group = plans.group(state, room);
  const empty = Array.from({ length: 128 }, () => ({
    ...group,
    id: randomUUID(),
    messages: [],
    rounds: [],
    executions: [],
  }));
  owner.rooms.unshift(...empty);
  await writeFile(path.join(init.root, "state.json"), JSON.stringify(state));
  const h = await harness(init.root, options);
  const ws = await connect(h.url, human, "one:a", after);
  h.advance(121_000);
  await tick(2);
  await observe(ws.hints).toEqual([{ botId: bot, conversationId: room }]);
  expect(ws.cursor()).toBe(after);
});

test("到期提示遇到发送缓冲已满时不挤掉订阅，不写入去重，下一次工作变化仍能唤醒", async () => {
  const tick = useSessionClock();
  const bridge = mockAccountBridge();
  const { h, room, external, guest } = await plans.sharedFixture({ ...options, ...bridge.options });
  const sent = await guestPost(h, room, external, "one:a", { deferExecution: true });
  expect(sent.status).toBe(200);
  const ws = await connect(h.url, guest, "two:a");
  const cursor = ws.cursor();
  const calls = bridge.calls.length;
  const buffered = vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockReturnValue(1024 * 1024);
  try {
    h.advance(120_000);
    await tick(3);
    expect(bridge.calls.length - calls).toBe(1);
    expect(ws.hints()).toEqual([]);
  } finally {
    buffered.mockRestore();
  }
  expect((await guestPost(h, room, external, "one:a", { deferExecution: true })).status).toBe(200);
  await observe(ws.cursor).not.toBe(cursor);
  expect(ws.hints()).toEqual([{ botId: external, conversationId: room }]);
  expect((await plans.claim(h, external)).data.execution).toMatchObject({ source_message_id: sent.data.id });
});
