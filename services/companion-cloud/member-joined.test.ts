import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  guestFixture,
  guestPost,
  guestClaim,
  guestFinish,
  grant,
} from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import {
  validateState,
  type Execution,
  type Message,
  type State,
} from "./state.ts";
type H = Awaited<ReturnType<typeof harness>>;
const history = async (h: H, room: string) =>
  (await h.call(`/conversations/${room}/messages?all=true`))
    .data as unknown as Message[];
const eventClaim = (h: H, bot: string, operationId = randomUUID()) =>
  h.call(
    "/executions/claim",
    "POST",
    {
      operationId,
      executorId: "guest-worker",
      accessPolicyVersion: 1,
      memberJoinedVersion: 1,
    },
    bot,
  );
const leave = (f: Awaited<ReturnType<typeof guestFixture>>) =>
  f.h.call(
    `/conversations/${f.room}/members`,
    "POST",
    { operationId: randomUUID(), actorId: f.guest, action: "leave" },
    undefined,
    "two:a",
  );
const accept = (h: H, token: string, operationId = randomUUID()) =>
  h.call(
    "/invite-links/accept",
    "POST",
    { token, operationId },
    undefined,
    "two:a",
  );

test("Given 真实入群 When 重放接受/换operationId/重启 Then 一次加入只有一条持久system记录和一组欢迎执行", async () => {
  const f = await guestFixture();
  const events = (await history(f.h, f.room)).filter(
    (m) => m.origin === "system",
  );
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    authorId: f.guest,
    author: { kind: "human" },
    threadRootId: null,
    content: [
      {
        type: "card",
        namespace: "cindy.membership",
        schemaRevision: 1,
        data: { type: "member.joined", actorId: f.guest, displayName: "OLUME" },
      },
    ],
  });
  const operation = randomUUID();
  expect((await accept(f.h, f.token, operation)).status).toBe(200);
  expect((await accept(f.h, f.token, operation)).status).toBe(200);
  expect((await accept(f.h, f.token)).status).toBe(200);
  await f.h.close();
  const h = await harness(f.h.root);
  expect(
    (await history(h, f.room)).filter((m) => m.origin === "system"),
  ).toHaveLength(1);
  expect(
    (await h.call(`/conversations/${f.room}/executions`)).data,
  ).toHaveLength(1);
  const e = (await eventClaim(h, f.bot)).data.execution;
  expect(e).toMatchObject({
    requester_id: f.guest,
    access_mode: "chat",
    context_seq: events[0]!.seq,
    trigger_type: "member.joined",
    trigger: {
      type: "member.joined",
      actorId: f.guest,
      messageId: events[0]!.id,
      displayName: "OLUME",
    },
  });
});

test("Given 访客尚未读取群资料 When 首次确认入群 Then 欢迎记录使用可信账户姓名", async () => {
  const f = await guestFixture({
    readAccountProfile: async (principal) => ({
      ownerId: principal.ownerId,
      region: principal.region,
      displayName: principal.ownerId === "two" ? "合成访客" : "合成群主",
      avatarUrl: null,
    }),
  });
  const joined = (await history(f.h, f.room)).find((m) => m.origin === "system");
  expect(joined).toMatchObject({
    author: { kind: "human", name: "合成访客" },
    content: [
      {
        fallback: "合成访客 加入了群聊",
        data: { actorId: f.guest, displayName: "合成访客" },
      },
    ],
  });
  const execution = (await eventClaim(f.h, f.bot)).data.execution;
  expect(execution).toMatchObject({
    trigger: { type: "member.joined", displayName: "合成访客" },
  });
});

test("Given 入群资料身份不匹配 When 重加入 Then 不提交成员、历史或操作回执", async () => {
  let wrongOwner = false;
  const f = await guestFixture({
    readAccountProfile: async (principal) => ({
      ownerId: wrongOwner ? "不属于该账号" : principal.ownerId,
      region: principal.region,
      displayName: "合成资料",
      avatarUrl: null,
    }),
  });
  expect((await leave(f)).status).toBe(200);
  const operation = randomUUID();
  wrongOwner = true;
  expect(await accept(f.h, f.token, operation)).toMatchObject({
    status: 403,
    data: { error: { code: "PROFILE_OWNER_MISMATCH" } },
  });
  expect((await history(f.h, f.room)).filter((m) => m.origin === "system"))
    .toHaveLength(1);
  wrongOwner = false;
  expect((await accept(f.h, f.token, operation)).status).toBe(200);
  expect((await history(f.h, f.room)).filter((m) => m.origin === "system"))
    .toHaveLength(2);
});

test("Given 欢迎排队在普通消息前 When 旧端领取后新端协商 Then 旧端正常聊天且新端事件仍保持原始源序号", async () => {
  const f = await guestFixture();
  const source = (await guestPost(f.h, f.room, f.bot)).data.id;
  const normal = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  expect(normal.source_message_id).toBe(source);
  expect(normal).not.toHaveProperty("trigger");
  expect((await guestFinish(f.h, normal)).status).toBe(200);
  const joined = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  expect(joined).toHaveProperty("trigger_type", "member.joined");
  expect(joined.context_seq).toBe(
    (await history(f.h, f.room)).find((m) => m.origin === "system")!.seq,
  );
  expect(
    (
      await f.h.call(
        "/executions/claim",
        "POST",
        {
          operationId: randomUUID(),
          executorId: "guest-worker",
          accessPolicyVersion: 1,
          memberJoinedVersion: 2,
        },
        f.bot,
      )
    ).status,
  ).toBe(400);
});

test("Given 新端已领取欢迎 When 旧端领取同伙伴普通请求 Then 仍受同lane运行互斥约束", async () => {
  const f = await guestFixture();
  const welcome = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  const posted = await guestPost(f.h, f.room, f.bot);
  expect((await guestClaim(f.h, f.bot)).data.execution).toBeNull();
  expect((await guestFinish(f.h, welcome)).status).toBe(200);
  expect((await guestClaim(f.h, f.bot)).data.execution).toMatchObject({
    source_message_id: posted.data.id,
  });
});

test("Given 欢迎执行 When 静默完成且回执丢失重试 Then 无消息、无续轮、同一回执只完成一次", async () => {
  const f = await guestFixture();
  const e = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  const operationId = randomUUID();
  const first = await guestFinish(f.h, e, "complete", {
    operationId,
    continueDiscussion: true,
  });
  expect(first.status).toBe(200);
  expect(
    await guestFinish(f.h, e, "complete", {
      operationId,
      continueDiscussion: true,
    }),
  ).toEqual(first);
  expect(await history(f.h, f.room)).toHaveLength(1);
  expect((await eventClaim(f.h, f.bot)).data.execution).toBeNull();
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages/${e.source_message_id}/continue`,
        "POST",
        { operationId: randomUUID() },
        undefined,
        "two:a",
      )
    ).status,
  ).toBeGreaterThanOrEqual(400);
});

test("Given 离群重入和授权变化 When 欢迎未领取 Then 新加入有独立源且旧事件无法恢复或借新grant升级", async () => {
  const f = await guestFixture();
  const old = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  expect((await leave(f)).status).toBe(200);
  await grant(f.h, f.room, f.bot, "tools", 1);
  expect((await accept(f.h, f.token)).status).toBe(200);
  const next = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  expect(next).toMatchObject({ access_mode: "tools", access_revision: 2 });
  expect(next.source_message_id).not.toBe(old.source_message_id);
  expect(
    (await history(f.h, f.room)).filter((m) => m.origin === "system"),
  ).toHaveLength(2);
  expect((await guestFinish(f.h, old)).status).toBe(409);
  expect((await guestFinish(f.h, next)).status).toBe(200);
});

test("Given 服务拥有的入群记录 When 复制卡片或用于普通请求入口 Then 不允许伪造触发/Thread根/反应/分工", async () => {
  const f = await guestFixture();
  const event = (await history(f.h, f.room))[0]!;
  for (const extra of [
    { content: event.content },
    { origin: "system" },
    { trigger: { type: "member.joined" } },
    { threadRootId: event.id },
  ])
    expect(
      (await guestPost(f.h, f.room, f.bot, "two:a", extra)).status,
    ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages/${event.id}/reactions`,
        "POST",
        { operationId: randomUUID(), emoji: "👍", present: true },
      )
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await f.h.call(`/conversations/${f.room}/plans`, "POST", {
        operationId: randomUUID(),
        sourceMessageId: event.id,
        request: "伪造请求",
        organizerId: f.bot,
        steps: [{ botId: f.bot, task: "禁止" }],
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (await history(f.h, f.room)).filter((m) => m.origin === "system"),
  ).toHaveLength(1);
});

test("Given 持久欢迎执行 When 账户停用恢复期间无访问 Then 旧执行失败关闭，新加入才重新授权", async () => {
  let generation = 1;
  const options = {
    readAccountAuthorization: () => ({ active: true, generation }),
  };
  const f = await guestFixture(options);
  const e = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  generation = 2;
  await f.h.close();
  const h = await harness(f.h.root, options);
  expect((await guestFinish(h, e, "heartbeat")).status).toBe(409);
  expect((await eventClaim(h, f.bot)).data.execution).toBeNull();
});

test("Given 欢迎持久记录 When trigger或源序号/作者/模式损坏 Then 校验拒绝整份快照", async () => {
  const f = await guestFixture();
  const saved = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  expect(() => validateState(saved)).not.toThrow();
  for (const mutate of [
    (e: Record<string, unknown>) => {
      e.trigger = {
        type: "member.joined",
        messageId: randomUUID(),
        actorId: f.guest,
        displayName: "OLUME",
      };
    },
    (e: Record<string, unknown>) => {
      delete e.trigger;
    },
    (e: Record<string, unknown>) => {
      e.context_seq = "999";
    },
    (e: Record<string, unknown>) => {
      e.requester_id = f.human;
    },
  ]) {
    const copy = structuredClone(saved),
      room = Object.values(copy.owners)
        .flatMap((o) => o.rooms)
        .find((r) => r.id === f.room)!;
    mutate(room.executions[0] as unknown as Record<string, unknown>);
    expect(() => validateState(copy)).toThrow("INVALID_STORE");
  }
  const copy = structuredClone(saved),
    room = Object.values(copy.owners)
      .flatMap((o) => o.rooms)
      .find((r) => r.id === f.room)!;
  if (room.kind !== "group") throw Error("需要合成群");
  const event = room.messages.find((m) => m.origin === "system")!;
  room.threadReads = {
    [f.guest]: { [event.id]: { readSeq: event.seq, following: true } },
  };
  expect(() => validateState(copy)).toThrow("INVALID_STORE");
});

test("Given 两伙伴欢迎轮次 When 两者都要求继续 Then 即使不是singleSpeaker也不产生第二圈", async () => {
  const f = await guestFixture();
  await leave(f);
  const second = (
    await f.h.call("/actors", "POST", {
      operationId: randomUUID(),
      kind: "bot",
      externalId: "welcome-second",
      name: "第二欢迎伙伴",
    })
  ).data.id;
  await f.h.call(`/actors/${second}`, "PATCH", {
    homeDeviceId: "a",
    expectedHomeDeviceId: null,
  });
  await f.h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: second,
    action: "invite",
  });
  await accept(f.h, f.token);
  for (const bot of [f.bot, second]) {
    const e = (await eventClaim(f.h, bot)).data
      .execution as unknown as Execution;
    expect(e).toHaveProperty("trigger_type", "member.joined");
    expect(
      (
        await guestFinish(f.h, e, "complete", {
          content: [{ type: "text", text: "合成欢迎" }],
          continueDiscussion: true,
        })
      ).status,
    ).toBe(200);
  }
  expect((await eventClaim(f.h, f.bot)).data.execution).toBeNull();
  expect((await eventClaim(f.h, second)).data.execution).toBeNull();
  expect(await history(f.h, f.room)).toHaveLength(4);
});

test("Given 已领取欢迎 When 主人停止或租约过期 Then 拒绝晚到完成且取消回执可幂等确认", async () => {
  const f = await guestFixture();
  const e = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/executions/${e.id}/control`,
        "POST",
        { operationId: randomUUID(), action: "stop" },
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await guestFinish(f.h, e, "complete", {
        content: [{ type: "text", text: "晚到欢迎" }],
      })
    ).data.error.code,
  ).toBe("STOP_REQUESTED");
  const operationId = randomUUID();
  const cancelled = await guestFinish(f.h, e, "cancel", { operationId });
  expect(cancelled.status).toBe(200);
  expect(await guestFinish(f.h, e, "cancel", { operationId })).toEqual(
    cancelled,
  );
  await leave(f);
  await accept(f.h, f.token);
  const expired = (await eventClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  f.h.advance(60001);
  expect((await guestFinish(f.h, expired)).data.error.code).toBe(
    "STALE_EXECUTOR",
  );
  expect((await eventClaim(f.h, f.bot)).data.execution).toBeNull();
  expect((await history(f.h, f.room)).every((m) => m.origin === "system")).toBe(
    true,
  );
});
