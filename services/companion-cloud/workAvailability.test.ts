import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { guestClaim, guestFixture, guestPost } from "./guestTestHarness.ts";
import { harness, setup } from "./testHarness.ts";

const route = "/executions/availability";

test("真人只读补扫按输入顺序返回本机任务，旧领取协议照常工作，过期租约可唤醒下一条", async () => {
  const h = await harness();
  const { bot, room, human } = await setup(h);
  const unknown = randomUUID();
  const unavailable = { botId: unknown, pending: false, enabled: false };
  const probe = (token = "one:a") =>
    h.call(
      route,
      "POST",
      { botIds: [unknown, bot], deviceName: "合成桌面" },
      undefined,
      token,
    );
  const changes = () => h.call(`/changes?scope=actor:${human}`);
  const claim = () =>
    h.call(
      "/executions/claim",
      "POST",
      {
        operationId: randomUUID(),
        executorId: "worker",
        directRoomVersion: 1,
      },
      bot,
    );
  expect((await h.call("/me")).data).toMatchObject({
    capabilities: { workAvailabilityVersion: 1 },
  });
  expect((await probe()).data).toEqual({
    items: [unavailable, { botId: bot, pending: false, enabled: true }],
  });
  for (const text of ["甲", "乙"])
    await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text }],
    });
  const before = await changes();
  for (const token of ["one:b", "two:a"]) {
    expect((await probe(token)).data).toEqual({
      items: [unavailable, { ...unavailable, botId: bot }],
    });
  }
  for (let count = 0; count < 2; count++)
    expect((await probe()).data).toEqual({
      items: [unavailable, { botId: bot, pending: true, enabled: true }],
    });
  expect(await changes()).toEqual(before);
  const first = (await claim()).data.execution;
  expect(first.status).toBe("running");
  expect((await probe()).data).toEqual({
    items: [unavailable, { botId: bot, pending: false, enabled: true }],
  });
  h.advance(61_000);
  expect((await probe()).data).toEqual({
    items: [unavailable, { botId: bot, pending: true, enabled: true }],
  });
  expect((await claim()).data.execution.id).not.toBe(first.id);
  await h.call(`/actors/${bot}`, "PATCH", { disabled: true });
  expect((await probe()).data).toEqual({
    items: [unavailable, { ...unavailable, botId: bot }],
  });
});

test("补扫不允许伙伴代理、重复键、超量、伪造 owner 和无效设备名", async () => {
  const h = await harness();
  const { bot } = await setup(h);
  const ids = Array.from({ length: 128 }, () => randomUUID());
  expect((await h.call(route, "POST", { botIds: ids })).status).toBe(200);
  for (const body of [
    { botIds: [...ids, bot] },
    { botIds: [bot, bot] },
    { botIds: [null] },
    { botIds: ["   "] },
    { botIds: [] },
    { botIds: [bot], deviceName: "x".repeat(161) },
    { botIds: [bot], ownerId: "two" },
  ])
    expect((await h.call(route, "POST", body)).status).toBe(400);
  expect((await h.call(route, "POST", { botIds: [bot] }, bot)).status).toBe(
    403,
  );
});

test("延期消息到时才提示领取，探测不生成轮次，重启后可补扫", async () => {
  const h = await harness();
  const { bot } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "延期",
      participants: [bot],
    })
  ).data.id;
  const post = await guestPost(h, room, bot, "one:a", { deferExecution: true });
  expect(post.status).toBe(200);
  expect((await h.call(route, "POST", { botIds: [bot] })).data).toMatchObject({
    items: [{ pending: false }],
  });
  await h.close();
  const next = await harness(h.root);
  next.advance(121_000);
  expect(
    (await next.call(route, "POST", { botIds: [bot] })).data,
  ).toMatchObject({ items: [{ pending: true }] });
  expect((await next.call(`/conversations/${room}/executions`)).data).toEqual(
    [],
  );
  expect((await guestClaim(next, bot)).data.execution).toMatchObject({
    status: "running",
    source_message_id: post.data.id,
  });
});

test("入群欢迎任务可探测，只有声明兼容的领取端取得任务", async () => {
  const { h, bot } = await guestFixture();
  const probe = () => h.call(route, "POST", { botIds: [bot] });
  expect((await probe()).data).toMatchObject({
    items: [{ enabled: true, pending: true }],
  });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
  const run = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      executorId: "worker",
      accessPolicyVersion: 1,
      memberJoinedVersion: 1,
    },
    bot,
  );
  expect(run.data.execution).toMatchObject({ trigger_type: "member.joined" });
  expect((await probe()).data).toMatchObject({ items: [{ pending: false }] });
});

test("顺序发言的前一台设备失联后，下一台主力能独立发现已可接手的任务", async () => {
  const h = await harness();
  const { bot: first } = await setup(h);
  const second = (
    await h.call("/actors", "POST", {
      operationId: "bot2",
      kind: "bot",
      externalId: "other-bot",
      name: "第二位",
    })
  ).data.id;
  expect(
    (
      await h.call(
        `/actors/${second}`,
        "PATCH",
        {
          expectedHomeDeviceId: null,
          homeDeviceId: "b",
        },
        undefined,
        "one:b",
      )
    ).status,
  ).toBe(200);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "顺序发言",
      participants: [first, second],
    })
  ).data.id;
  expect(
    (await guestPost(h, room, first, "one:a", { mentions: [first, second] }))
      .status,
  ).toBe(200);
  const probe = () =>
    h.call(route, "POST", { botIds: [second] }, undefined, "one:b");
  expect((await guestClaim(h, first)).data.execution).toMatchObject({
    status: "running",
  });
  expect((await probe()).data).toMatchObject({
    items: [{ enabled: true, pending: false }],
  });
  h.advance(61_000);
  expect((await probe()).data).toMatchObject({
    items: [{ enabled: true, pending: true }],
  });
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        {
          operationId: randomUUID(),
          executorId: "worker",
          accessPolicyVersion: 1,
        },
        second,
        "one:b",
      )
    ).data.execution,
  ).toMatchObject({ bot_id: second, status: "running" });
});
