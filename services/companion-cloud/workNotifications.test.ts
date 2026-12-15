import { randomUUID } from "node:crypto";
import path from "node:path";
import { realpath, writeFile } from "node:fs/promises";
import { expect, test } from "vitest";
import WebSocket from "ws";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { createWorkReadBudget } from "./workNotifications.ts";
import { CloudError } from "./store.ts";
import * as plans from "./sharedPlanTestHarness.ts";
import { change, externalBot, claim } from "./externalCompanionTestHarness.ts";
import { guestClaim, guestFinish, guestFixture, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import type { Execution } from "./state.ts";
import { harness, setup } from "./testHarness.ts";
import { connect, observe } from "./workNotificationTestHarness.ts";

// integration，真实 WS 认证、增量、重放与并发领取。0.1.51 的最小复现和实测耗时见专项报告。
const options = { workNotifications: true };
const text = (text: string) => [{ type: "text", text }];
const post = (h: Awaited<ReturnType<typeof harness>>, room: string, operationId = randomUUID()) =>
  h.call(`/conversations/${room}/messages`, "POST", { operationId, content: text("合成消息") });

test.each(["JSON", "SQLite"])(
  "%s 主力未订阅房间也可获提示，重复请求、过期 ACK 和两执行端争领不会重复派发",
  async (mode) => {
    const initial = await harness(undefined, options);
    const { bot, room, human } = await setup(initial);
    const { capabilities } = (await initial.call("/me")).data as unknown as { capabilities: object };
    expect(capabilities).toMatchObject({ workAvailabilityVersion: 1 });
    expect(capabilities).not.toHaveProperty("workNotificationsVersion");
    const primary = await connect(initial.url, human);
    const other = await connect(initial.url, human, "one:b");
    const previous = primary.cursor();
    const id = randomUUID();
    expect((await post(initial, room, id)).status).toBe(200);
    await observe(primary.hints).toEqual([{ botId: bot, conversationId: room }]);
    expect(primary.prompts()[0]).toEqual({
      type: "work.available",
      entityId: human,
      data: { work: primary.hints() },
    });
    const cursor = primary.cursor();
    expect(BigInt(cursor)).toBeGreaterThan(BigInt(previous));
    await observe(other.cursor).toBe(cursor);
    expect(other.hints()).toEqual([]);
    for (const ack of [cursor, previous, cursor])
      primary.send({ type: "ack", scope: primary.scope, cursor: ack });
    expect((await post(initial, room, id)).status).toBe(200);
    primary.subscribe("0");
    await observe(() => primary.frames.length).toBeGreaterThan(3);
    expect(primary.hints()).toHaveLength(1);
    expect(primary.frames.at(-1)?.changes?.some((c) => c.type === "execution.changed")).toBe(true);
    const persisted = await initial.call(`/changes?scope=actor:${human}&after=${previous}`);
    expect(JSON.stringify(persisted.data)).not.toContain("work.available");
    await initial.close();
    const root = await realpath(initial.root);
    if (mode === "SQLite") migrateBotStorage("import", root);
    const h = await harness(root, {
      ...options,
      openStorage: mode === "SQLite" ? openSqliteModelStorage : undefined,
    });
    const resumed = await connect(h.url, human, "one:a", previous);
    expect(resumed.hints()).toEqual([{ botId: bot, conversationId: room }]);
    const current = await connect(h.url, human, "one:a", cursor);
    expect(current.hints()).toEqual([]);
    expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
      items: [{ pending: true }],
    });
    const claims = await Promise.all(
      ["first", "second"].map((executorId) =>
        h.call(
          "/executions/claim",
          "POST",
          { operationId: randomUUID(), executorId, directRoomVersion: 1 },
          bot,
        ),
      ),
    );
    expect(claims.map((c) => c.data.execution).filter(Boolean)).toHaveLength(1);
    expect((await connect(h.url, human)).hints()).toEqual([]);
    expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
      items: [{ pending: false }],
    });
  },
);

test("主力换机后只提示新设备，旧主力重放旧游标不能领取", async () => {
  const h = await harness(undefined, options);
  const { human, bot, room } = await setup(h);
  const target = await connect(h.url, human, "one:b");
  const original = await connect(h.url, human);
  await post(h, room);
  await observe(original.hints).toHaveLength(1);
  await h.call(
    "/preferences",
    "POST",
    {
      operationId: "profile",
      key: "companion.profile.v1",
      expectedRevision: 0,
      value: { name: "bot", description: "", soul: "", user: "", systemPrompt: "" },
    },
    bot,
  );
  expect(
    (
      await h.call(
        "/actors/" + bot,
        "PATCH",
        { homeDeviceId: "b", expectedHomeDeviceId: "a" },
        undefined,
        "one:b",
      )
    ).status,
  ).toBe(200);
  await observe(target.hints).toEqual([{ botId: bot, conversationId: room }]);
  expect((await connect(h.url, human)).hints()).toEqual([]);
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        { operationId: randomUUID(), executorId: "old", directRoomVersion: 1 },
        bot,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call("/actors/" + bot, "PATCH", {
        homeDeviceId: "a",
        expectedHomeDeviceId: "b",
      })
    ).status,
  ).toBe(200);
  await observe(original.hints).toHaveLength(2);
  expect(target.hints()).toHaveLength(1);
});

test("外部伙伴只通知实际主人，移除后断线补读不再提示", async () => {
  const { h, room, guest, human } = await guestFixture(options);
  const bot = await externalBot(h);
  expect((await change(h, room, bot)).status).toBe(200);
  const recipient = await connect(h.url, guest, "two:a");
  const host = await connect(h.url, human);
  expect((await guestPost(h, room, bot, "one:a")).status).toBe(200);
  await observe(recipient.hints).toEqual([{ botId: bot, conversationId: room }]);
  expect(host.hints().some((item) => item.botId === bot)).toBe(false);
  expect((await change(h, room, bot, "remove", "one:a")).status).toBe(200);
  expect((await connect(h.url, guest, "two:a")).hints()).toEqual([]);
});

test("编辑群消息后旧游标不再提示已取消的任务，显式继续才通知", async () => {
  const h = await harness(undefined, options);
  const { human, bot } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "编辑",
      participants: [bot],
    })
  ).data.id;
  const source = await guestPost(h, room, bot, "one:a");
  const route = `/conversations/${room}/messages/${source.data.id}`;
  expect(
    (await h.call(route, "PATCH", { operationId: randomUUID(), expectedRevision: 1, content: text("修订") }))
      .status,
  ).toBe(200);
  const ws = await connect(h.url, human);
  expect(ws.hints()).toEqual([]);
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
  const request = { operationId: randomUUID() };
  for (let i = 0; i < 2; i++) expect((await h.call(route + "/continue", "POST", request)).status).toBe(200);
  await observe(ws.hints).toEqual([{ botId: bot, conversationId: room }]);
  const run = (await guestClaim(h, bot)).data.execution as Execution;
  expect(
    (
      await h.call(route, "PATCH", {
        operationId: randomUUID(),
        expectedRevision: 2,
        content: text("再编辑"),
      })
    ).status,
  ).toBe(200);
  expect((await guestFinish(h, run, "cancel")).status).toBe(200);
  expect((await connect(h.url, human)).hints()).toEqual([]);
});

test("缺省模式没有提示，原房间事件、只读探测和单伙伴领取仍可用", async () => {
  const h = await harness();
  const { human, bot, room } = await setup(h);
  const ws = await connect(h.url, human);
  const scope = "conversation:" + room;
  ws.send({ type: "subscribe", scope, after: "0" });
  await post(h, room);
  await observe(() =>
    ws.frames.some((f) => f.scope === scope && f.changes?.some((c) => c.type === "execution.changed")),
  ).toBe(true);
  expect(ws.hints()).toEqual([]);
  expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
    items: [{ pending: true }],
  });
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        { operationId: randomUUID(), executorId: "legacy", directRoomVersion: 1 },
        bot,
      )
    ).data.execution.status,
  ).toBe("running");
});

test.each(["撤权", "代次变化", "延期期间撤权"])(
  "宿主请求外部伙伴后%s，通知、补扫、领取共同拒绝旧请求",
  async (mode) => {
    const bridge = mockAccountBridge();
    const { h, room, guest, external } = await plans.sharedFixture({ ...bridge.options, ...options });
    const old = await guestPost(h, room, external, "one:a", { deferExecution: mode === "延期期间撤权" });
    expect(old.status).toBe(200);
    if (mode === "代次变化") bridge.generations.set(key("one"), 2);
    else bridge.disabled.add(key("one"));
    if (mode === "延期期间撤权") h.advance(121_000);
    const ws = await connect(h.url, guest, "two:a");
    expect.soft(ws.hints()).toEqual([]);
    const probe = await h.call(
      "/executions/availability",
      "POST",
      { botIds: [external] },
      undefined,
      "two:a",
    );
    expect.soft(probe.data).toMatchObject({ items: [{ enabled: true, pending: false }] });
    expect((await claim(h, external)).data.execution).toBeNull();
    bridge.disabled.clear();
    bridge.generations.set(key("one"), 3);
    expect((await claim(h, external)).data.execution).toBeNull();
    expect((await guestPost(h, room, external, "one:a")).status).toBe(200);
    expect((await claim(h, external)).data.execution).toMatchObject({ status: "running" });
  },
);

test("外部伙伴顺序接棒时，只有本步主人的订阅收到通知", async () => {
  const { h, room, bot, human, guest, external } = await plans.sharedFixture(options);
  const first = await connect(h.url, guest, "two:a");
  const next = await connect(h.url, human);
  const initial = next.hints().length;
  expect((await guestPost(h, room, external, "two:a", { mentions: [external, bot] })).status).toBe(200);
  await observe(first.hints).toEqual([{ botId: external, conversationId: room }]);
  const execution = (await plans.claim(h, external)).data.execution as Execution;
  expect(execution.plan_id).toBeTruthy();
  expect(next.hints()).toHaveLength(initial);
  expect((await plans.finish(h, execution)).status).toBe(200);
  await observe(() => next.hints().length).toBe(initial + 1);
  expect(next.hints().at(-1)).toEqual({ botId: bot, conversationId: room });
  expect((await plans.claim(h, bot, "one:a")).data.execution).toMatchObject({ plan_id: execution.plan_id });
});

test("授权桥等待时换主力，不能向旧设备投递。迟到订阅不能退回之前的游标", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, { ...bridge.options, ...options });
  const { human, bot, room } = await setup(h);
  await h.call(
    "/preferences",
    "POST",
    {
      operationId: "profile",
      key: "companion.profile.v1",
      expectedRevision: 0,
      value: { name: "bot", description: "", soul: "", user: "", systemPrompt: "" },
    },
    bot,
  );
  await post(h, room);
  bridge.beforeNextReply(async () => {
    expect(
      (
        await h.call(
          "/actors/" + bot,
          "PATCH",
          { expectedHomeDeviceId: "a", homeDeviceId: "b" },
          undefined,
          "one:b",
        )
      ).status,
    ).toBe(200);
  });
  const old = await connect(h.url, human);
  old.subscribe("0");
  await observe(() =>
    old.frames.some((f) =>
      f.changes?.some(
        (c) => c.type === "actor.changed" && "homeDeviceId" in c.data && c.data.homeDeviceId === "b",
      ),
    ),
  ).toBe(true);
  expect(old.hints()).toEqual([]);
  const cursors = old.frames.filter((f) => f.type === "changes").map((f) => Number(f.cursor));
  expect(cursors).toEqual([...cursors].sort((a, b) => a - b));
  expect((await connect(h.url, human, "one:b")).hints()).toEqual([{ botId: bot, conversationId: room }]);
});

test("授权桥不可用时不推断可领，不修改游标和任务，补扫恢复", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, { ...bridge.options, ...options });
  const { human, bot, room } = await setup(h);
  await post(h, room);
  const before = bridge.calls.length;
  bridge.beforeNextReply(async () => {
    throw new CloudError(503, "ACCOUNT_AUTHORIZATION_UNAVAILABLE");
  });
  const ws = await connect(h.url, human);
  expect(ws.frames.at(-1)?.type).toBe("changes");
  expect(ws.hints()).toEqual([]);
  ws.subscribe("0");
  await observe(() => ws.frames.length).toBeGreaterThan(2);
  expect(bridge.calls.slice(before)).toEqual([[key("one")]]);
  expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
    items: [{ pending: true }],
  });
});

test("授权桥明确停用当前账户时不发送旧提示", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, { ...bridge.options, ...options });
  const { human, room } = await setup(h);
  await post(h, room);
  bridge.disabled.add(key("one"));
  const ws = await connect(h.url, human);
  await observe(() => ws.ws.readyState).toBe(WebSocket.CLOSED);
  expect(ws.frames.some((f) => f.type === "changes")).toBe(false);
  expect(ws.hints()).toEqual([]);
});

test("群表情反复变化只同步原事件，未领取的任务不会重复唤醒或额外读授权", async () => {
  const bridge = mockAccountBridge();
  const { h, room, external, guest } = await plans.sharedFixture({ ...bridge.options, ...options });
  const source = await guestPost(h, room, external, "one:a");
  const ws = await connect(h.url, guest, "two:a");
  expect(ws.hints()).toEqual([{ botId: external, conversationId: room }]);
  const before = bridge.calls.length;
  for (const present of [true, false, true, false, true, false]) {
    const cursor = ws.cursor();
    const response = await h.call(`/conversations/${room}/messages/${source.data.id}/reactions`, "POST", {
      operationId: randomUUID(),
      emoji: "👍",
      present,
    });
    expect(response.status).toBe(200);
    await observe(ws.cursor).not.toBe(cursor);
  }
  expect(bridge.calls.length - before).toBe(6);
  expect(ws.hints()).toHaveLength(1);
});

test("缺少宿主证明的旧跨账户轮次在冷恢复后不能补签", async () => {
  const { h, room, external, guest } = await plans.sharedFixture(options);
  expect((await guestPost(h, room, external, "one:a")).status).toBe(200);
  await h.close();
  const state = await plans.stored(h);
  const group = plans.group(state, room);
  const task = group.executions.find((e) => e.bot_id === external)!;
  delete task.requesterAuthorization;
  delete group.rounds.find((r) => r.id === task.roundId)!.requesterAuthorization;
  await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
  const reopened = await harness(h.root, options);
  expect((await connect(reopened.url, guest, "two:a")).hints()).toEqual([]);
  expect(
    (await reopened.call("/executions/availability", "POST", { botIds: [external] }, undefined, "two:a"))
      .data,
  ).toMatchObject({ items: [{ pending: false }] });
  expect((await claim(reopened, external)).data.execution).toBeNull();
});

test("隔离模式本人游标超前时允许按 v180 协议重置，再从零订阅", async () => {
  const h = await harness(undefined, options);
  const { human, bot, room } = await setup(h);
  await post(h, room);
  const ws = await connect(h.url, human, "one:a", "9999999999");
  expect(ws.frames.at(-1)).toMatchObject({ type: "scope_error", error: { code: "CURSOR_AHEAD" } });
  ws.subscribe("0");
  await observe(ws.hints).toEqual([{ botId: bot, conversationId: room }]);
});

test("同一账户并发重连受授权读取预算限制，省略提示的连接仍可读补扫", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, { ...bridge.options, ...options });
  const { human, bot, room } = await setup(h);
  await post(h, room);
  const before = bridge.calls.length;
  const readers = await Promise.all(Array.from({ length: 6 }, () => connect(h.url, human)));
  expect(readers.every((ws) => ws.frames.at(-1)?.type === "changes")).toBe(true);
  expect(bridge.calls.length - before).toBe(4);
  expect(readers.flatMap((ws) => ws.hints())).toHaveLength(4);
  expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
    items: [{ pending: true }],
  });
});

test("通知授权超时不能阻塞原订阅，迟到的授权也不能再次发送", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, {
    ...bridge.options,
    ...options,
    realtimeLimits: { authTimeoutMs: 160 },
  });
  const { human, room, bot } = await setup(h);
  await post(h, room);
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => {
    release = resolve;
  });
  bridge.beforeNextReply(() => stalled);
  try {
    const ws = await connect(h.url, human);
    expect(ws.frames.at(-1)?.type).toBe("changes");
    expect(ws.hints()).toEqual([]);
    release();
    ws.subscribe(ws.cursor());
    await observe(() => ws.frames.length).toBeGreaterThan(2);
    expect(ws.hints()).toEqual([]);
    expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
      items: [{ pending: true }],
    });
  } finally {
    release();
  }
});

test("授权在途的两次群编辑与继续，只有新一轮所在的批次能给出提示", async () => {
  const bridge = mockAccountBridge();
  const { h, room, bot, external, guest } = await plans.sharedFixture({ ...bridge.options, ...options });
  const welcome = (
    await h.call(
      "/executions/claim",
      "POST",
      {
        operationId: randomUUID(),
        executorId: "guest-worker",
        memberJoinedVersion: 1,
        accessPolicyVersion: 1,
      },
      bot,
    )
  ).data.execution as Execution;
  expect(welcome.trigger_type).toBe("member.joined");
  expect((await guestFinish(h, welcome)).status).toBe(200);
  const source = await guestPost(h, room, external, "one:a");
  const route = `/conversations/${room}/messages/${source.data.id}`;
  const replies: unknown[] = [];
  bridge.beforeNextReply(async () => {
    for (const revision of [1, 2]) {
      const edited = await h.call(route, "PATCH", {
        operationId: randomUUID(),
        expectedRevision: revision,
        content: text("编辑" + revision),
      });
      const continued = await h.call(route + "/continue", "POST", { operationId: randomUUID() });
      for (const reply of [edited, continued]) replies.push(reply.data.error ?? reply.status);
    }
  });
  const ws = await connect(h.url, guest, "two:a");
  expect(replies).toEqual([200, 200, 200, 200]);
  expect(ws.frames[1]!.changes?.some((c) => c.type === "work.available")).toBe(false);
  await observe(ws.hints).toEqual([{ botId: external, conversationId: room }]);
  expect((await claim(h, external)).data.execution).toMatchObject({
    status: "running",
    source_message_id: source.data.id,
  });
});

test("独立 Worker 的额外授权查询按在途数、账户和滚动窗口限流", () => {
  let now = 0;
  const acquire = createWorkReadBudget(() => now);
  const other = createWorkReadBudget(() => now);
  const busy = Array.from({ length: 4 }, () => acquire("one")!);
  expect(acquire("two")).toBeUndefined();
  for (const release of busy) release();
  expect(acquire("one")).toBeUndefined();
  for (let n = 0; n < 4; n++) acquire("two")!();
  now = 999;
  expect(acquire("three")).toBeUndefined();
  other("one")!();
  now = 1000;
  acquire("one")!();
});

// 0.1.51 仅冻结外部伙伴主人。访客请求宿主的伙伴后，仅变更宿主授权即可复现旧任务复活。
test.each(["即时", "延期", "旧记录缺证明"])(
  "访客请求宿主的伙伴，主人授权代次变化或缺失后，%s任务不能复活",
  async (mode) => {
    const bridge = mockAccountBridge();
    const { h, human, bot, room } = await guestFixture(bridge.options);
    const source = await guestPost(h, room, bot, "two:a", { deferExecution: mode === "延期" });
    expect(source.status).toBe(200);
    await h.close();
    if (mode === "旧记录缺证明") {
      const state = await plans.stored(h);
      const group = plans.group(state, room);
      for (const round of group.rounds) delete round.hostBotOwnerAuthorization;
      for (const task of group.executions) delete task.botOwnerAuthorization;
      await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
    }
    if (mode !== "旧记录缺证明") bridge.generations.set(key("one"), 2);
    const restored = await harness(h.root, { ...options, ...bridge.options });
    restored.advance(121_000);
    const ws = await connect(restored.url, human);
    expect.soft(ws.hints()).toEqual([]);
    expect
      .soft((await restored.call("/executions/availability", "POST", { botIds: [bot] })).data)
      .toMatchObject({ items: [{ pending: false }] });
    expect.soft((await guestClaim(restored, bot)).data.execution).toBeNull();
    const next = await guestPost(restored, room, bot);
    expect(next.status).toBe(200);
    await observe(ws.hints).toEqual([{ botId: bot, conversationId: room }]);
    const run = (await guestClaim(restored, bot)).data.execution as Execution;
    expect(run).toMatchObject({ source_message_id: next.data.id });
    expect(run).not.toHaveProperty("botOwnerAuthorization");
    bridge.generations.set(key("one"), 3);
    expect((await guestFinish(restored, run, "heartbeat")).status).toBe(409);
  },
);
