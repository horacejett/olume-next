import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { harness, setup } from "./testHarness.ts";
import type { Execution, GroupPlan } from "./state.ts";

type Harness = Awaited<ReturnType<typeof harness>>;
async function group(h: Harness, count: number) {
  const { bot, human } = await setup(h);
  const bots = [bot];
  for (let i = 1; i < count; i++) {
    const actor = (
      await h.call("/actors", "POST", {
        operationId: `bot:${i}`,
        kind: "bot",
        externalId: `bot:${i}`,
        name: `伙伴 ${i}`,
      })
    ).data.id;
    await h.call(`/actors/${actor}`, "PATCH", {
      homeDeviceId: "a",
      expectedHomeDeviceId: null,
    });
    bots.push(actor);
  }
  const room = (
    await h.call("/conversations", "POST", {
      operationId: "group",
      kind: "group",
      name: "单发言验收",
      participants: bots,
    })
  ).data.id;
  return { room, bots, human };
}
async function send(
  h: Harness,
  room: string,
  mentions: string[] = [],
  extra: Record<string, unknown> = {},
) {
  const result = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "讨论问题" }],
    mentions,
    ...extra,
  });
  expect(result.status).toBe(200);
  return result.data.id;
}
async function read(h: Harness, room: string) {
  const result = await h.call(`/conversations/${room}/plans`);
  expect(result.status).toBe(200);
  return result.data as unknown as GroupPlan[];
}
async function claim(h: Harness, bot: string, planVersion = 1) {
  const result = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      executorId: "queue-worker",
      accessPolicyVersion: 1,
      planVersion,
    },
    bot,
  );
  expect(result.status).toBe(200);
  return result.data.execution as unknown as Execution | null;
}
async function finish(
  h: Harness,
  room: string,
  run: Execution,
  noReply = false,
) {
  return h.call(
    `/conversations/${room}/executions/${run.id}`,
    "POST",
    {
      operationId: `finish:${run.id}`,
      executorId: "queue-worker",
      epoch: run.epoch,
      action: "complete",
      continueDiscussion: true,
      ...(!noReply ? { content: [{ type: "text", text: "看法" }] } : {}),
    },
    run.bot_id,
  );
}

test("Given 六位伙伴与单发言能力 When 顺序回答含 NO_REPLY Then 前五位自动、第六位人工继续且重启不续圈", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  expect((await h.call("/me")).data).toMatchObject({
    capabilities: { groupSingleSpeaker: 1, groupCancelPlanning: 1 },
  });
  expect((await h.call("/me")).data).not.toHaveProperty(
    "capabilities.groupDiscussionParity",
  );
  const { room, bots, human } = await group(h, 6);
  const source = await send(h, room);
  const plan = (await read(h, room))[0]!;
  expect(plan).toMatchObject({
    kind: "talk",
    status: "running",
    current_step: 0,
    source_message_id: source,
    creator_id: human,
  });
  expect(plan.steps.map((step) => step.botId)).toEqual(bots);
  expect(await claim(h, bots[0]!, 0)).toBeNull();
  for (let i = 0; i < 5; i++) {
    expect(await claim(h, bots[i + 1]!)).toBeNull();
    const run = (await claim(h, bots[i]!))!;
    expect(run).toMatchObject({ plan_id: plan.id, plan_step: i });
    expect((await finish(h, room, run, i === 1)).status).toBe(200);
  }
  const waiting = (await read(h, room))[0]!;
  expect(waiting).toMatchObject({ status: "waiting", current_step: 4 });
  expect(waiting.steps[1]).toMatchObject({
    status: "done",
    resultMessageId: null,
  });
  expect(await claim(h, bots[5]!)).toBeNull();
  await h.close();
  const restored = await harness(h.root, { groupSingleSpeaker: true });
  expect(await claim(restored, bots[5]!)).toBeNull();
  expect(
    (
      await restored.call(`/conversations/${room}/plans/${plan.id}`, "POST", {
        operationId: "continue",
        expectedRevision: waiting.revision,
        action: "continue",
      })
    ).status,
  ).toBe(200);
  const last = (await claim(restored, bots[5]!))!;
  expect((await finish(restored, room, last)).status).toBe(200);
  expect((await read(restored, room))[0]).toMatchObject({
    status: "done",
    current_step: 5,
  });
  for (const bot of bots) expect(await claim(restored, bot)).toBeNull();
});

test("Given 点名顺序及运行中补充 When 发送普通消息或点名 Then 补充续当前步、显式点名走独立普通执行", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  const { room, bots } = await group(h, 3);
  await send(h, room, [bots[2]!, bots[0]!]);
  const plan = (await read(h, room))[0]!;
  expect(plan.steps.map((step) => step.botId)).toEqual([bots[2], bots[0]]);
  const first = (await claim(h, bots[2]!))!;
  const note = await send(h, room);
  expect((await read(h, room))[0]!.note_message_ids).toEqual([note]);
  await send(h, room, [bots[2]!]);
  const targeted = (await claim(h, bots[2]!))!;
  expect(targeted).toBeTruthy();
  expect(targeted.plan_id).toBeUndefined();
  expect((await finish(h, room, targeted)).status).toBe(200);
  expect((await finish(h, room, first)).status).toBe(200);
  const additional = (await claim(h, bots[2]!))!;
  expect(additional).toMatchObject({ plan_id: plan.id, plan_step: 0 });
  expect(BigInt(additional.context_seq)).toBeGreaterThan(
    BigInt(first.context_seq),
  );
  expect((await finish(h, room, additional)).status).toBe(200);
  const next = (await claim(h, bots[0]!))!;
  expect(next.plan_step).toBe(1);
  expect((await finish(h, room, next)).status).toBe(200);
  expect(await read(h, room)).toHaveLength(1);
  expect((await read(h, room))[0]!.status).toBe("done");
});

test("Given 等待的讨论队列 When 新问题符合回复条件 Then 停旧卡并新建队列、静默消息不替换", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  const { room, bots, human } = await group(h, 6);
  await send(h, room);
  for (const bot of bots.slice(0, 5))
    await finish(h, room, (await claim(h, bot))!, true);
  const old = (await read(h, room))[0]!;
  await send(h, room, [human]);
  expect((await read(h, room))[0]!.status).toBe("waiting");
  expect(
    (
      await h.call(`/conversations/${room}`, "PATCH", {
        operationId: "quiet",
        expectedRevision: 1,
        responseMode: "mentioned",
      })
    ).status,
  ).toBe(200);
  await send(h, room);
  expect((await read(h, room))[0]!.status).toBe("waiting");
  await send(h, room, [bots[5]!, bots[0]!]);
  const plans = await read(h, room);
  expect(plans[0]).toMatchObject({ id: old.id, status: "stopped" });
  expect(plans[1]).toMatchObject({ kind: "talk", status: "running" });
  expect(plans[1]!.steps.map((step) => step.botId)).toEqual([bots[5], bots[0]]);
  expect((await claim(h, bots[5]!))?.plan_id).toBe(plans[1]!.id);
});

test("Given 延迟安排的原入口 When 超时释放或仅一位伙伴 Then 创建一次队列或普通执行", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  const { room, bots } = await group(h, 2);
  await send(h, room, [], { deferExecution: true });
  expect(await claim(h, bots[0]!)).toBeNull();
  expect(await read(h, room)).toEqual([]);
  h.advance(120001);
  expect((await claim(h, bots[0]!))?.plan_step).toBe(0);
  expect(await claim(h, bots[1]!)).toBeNull();
  expect(await read(h, room)).toHaveLength(1);
  const solo = await harness(undefined, { groupSingleSpeaker: true });
  const single = await group(solo, 1);
  await send(solo, single.room);
  const run = (await claim(solo, single.bots[0]!))!;
  expect(run.plan_id).toBeUndefined();
  expect((await finish(solo, single.room, run)).status).toBe(200);
  expect(await claim(solo, single.bots[0]!)).toBeNull();
  expect(await read(solo, single.room)).toEqual([]);
});

test("独立回复逐个领取，不生成讨论卡，不把未点名的新消息并入既有讨论", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true, independentReplies: true });
  expect((await h.call("/me")).data).toHaveProperty("capabilities.independentReplies", 1);
  const { room, bots } = await group(h, 2);
  const extra = { independentReplies: true, deferExecution: false, operationId: randomUUID() };
  const independent = await send(h, room, [], extra);
  expect(await send(h, room, [], extra)).toBe(independent);
  expect(await read(h, room)).toEqual([]);
  // 单独领取，后加入的 BOT 无需等待第一位完成。旧工作进程仍可消费同样的轮次。
  await h.close();
  const old = await harness(h.root, { groupSingleSpeaker: true });
  expect((await old.call("/me")).data).not.toHaveProperty("capabilities.independentReplies");
  const second = (await claim(old, bots[1]!))!;
  const first = (await claim(old, bots[0]!))!;
  for (const run of [first, second]) {
    expect(run.source_message_id).toBe(independent);
    expect(run.plan_id).toBeUndefined();
    expect((await finish(old, room, run)).status).toBe(200);
  }
  for (const bot of bots) expect(await claim(old, bot)).toBeNull();
  await old.close();
  const next = await harness(h.root, { groupSingleSpeaker: true, independentReplies: true });
  await send(next, room);
  const running = await read(next, room);
  expect(running[0]).toMatchObject({ kind: "talk", status: "running" });
  const fresh = await send(next, room, [], { independentReplies: true });
  expect(await read(next, room)).toEqual(running);
  expect((await claim(next, bots[1]!))?.source_message_id).toBe(fresh);
  const note = await send(next, room);
  expect((await read(next, room))[0]?.note_message_ids).toEqual([note]);
});

test("独立发送不结束等待的讨论，显式点名只交给被点名的 BOT", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true, independentReplies: true });
  const { room, bots } = await group(h, 6);
  await send(h, room);
  for (const bot of bots.slice(0, 5)) {
    const run = (await claim(h, bot))!;
    expect((await finish(h, room, run)).status).toBe(200);
  }
  const waiting = await read(h, room);
  expect(waiting[0]?.status).toBe("waiting");
  const id = await send(h, room, [bots[1]!], { independentReplies: true });
  expect(await read(h, room)).toEqual(waiting);
  expect(await claim(h, bots[0]!)).toBeNull();
  expect((await claim(h, bots[1]!))?.source_message_id).toBe(id);
  expect(await claim(h, bots[5]!)).toBeNull();
});

test("能力关闭、无效参数和矛盾的延期编排均不能意外生成执行", async () => {
  for (const enabled of [false, true]) {
    const h = await harness(undefined, { groupSingleSpeaker: true, independentReplies: enabled });
    const { room, bots } = await group(h, 2);
    const post = (value: unknown, deferExecution: boolean) =>
      h.call(`/conversations/${room}/messages`, "POST", {
        operationId: randomUUID(), independentReplies: value, deferExecution,
        content: [{ type: "text", text: "不要入队" }],
      });
    expect((await post(true, true)).status).toBe(enabled ? 400 : 501);
    expect((await post("true", false)).status).toBe(enabled ? 400 : 501);
    if (!enabled) expect((await post(true, false)).status).toBe(501);
    expect(await read(h, room)).toEqual([]);
    for (const bot of bots) expect(await claim(h, bot)).toBeNull();
    await h.close();
  }
});
