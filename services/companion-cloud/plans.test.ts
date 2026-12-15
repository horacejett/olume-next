import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import {
  validateState,
  type Execution,
  type GroupPlan,
  type State,
} from "./state.ts";
type Harness = Awaited<ReturnType<typeof harness>>;
async function arrange(h: Harness) {
  const first = await setup(h);
  const bot = (
    await h.call("/actors", "POST", {
      operationId: "second",
      kind: "bot",
      externalId: "second",
      name: "第二伙伴",
    })
  ).data.id;
  await h.call(`/actors/${bot}`, "PATCH", {
    homeDeviceId: "a",
    expectedHomeDeviceId: null,
  });
  const bots = [first.bot, bot];
  const room = (
    await h.call("/conversations", "POST", {
      operationId: "group",
      kind: "group",
      name: "分工验收",
      participants: bots,
    })
  ).data.id;
  const source = (
    await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: "source",
      content: [{ type: "text", text: "设计并实现" }],
      mentions: [],
      deferExecution: true,
    })
  ).data.id;
  const body = {
    operationId: "plan",
    sourceMessageId: source,
    organizerId: bots[0],
    request: "设计并实现",
    steps: bots.map((botId, index) => ({
      botId,
      task: index ? "实现" : "设计",
    })),
  };
  const result = await h.call(`/conversations/${room}/plans`, "POST", body);
  expect(result.status).toBe(200);
  return {
    room,
    source,
    bots,
    human: first.human,
    body,
    plan: result.data as unknown as GroupPlan,
  };
}
async function read(h: Harness, room: string, id: string) {
  const result = await h.call(`/conversations/${room}/plans?ids=${id}`);
  expect(result.status).toBe(200);
  return (result.data as unknown as GroupPlan[])[0]!;
}
async function act(
  h: Harness,
  room: string,
  plan: GroupPlan,
  action: string,
  extra: Record<string, unknown> = {},
) {
  return h.call(`/conversations/${room}/plans/${plan.id}`, "POST", {
    operationId: randomUUID(),
    expectedRevision: plan.revision,
    action,
    ...extra,
  });
}
async function claim(h: Harness, bot: string) {
  const result = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      executorId: "worker",
      accessPolicyVersion: 1,
      planVersion: 1,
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
  extra: Record<string, unknown> = {},
) {
  return h.call(
    `/conversations/${room}/executions/${run.id}`,
    "POST",
    {
      operationId: `end:${run.id}`,
      executorId: "worker",
      epoch: run.epoch,
      action: "complete",
      content: [{ type: "text", text: "交接成果" }],
      ...extra,
    },
    run.bot_id,
  );
}
async function note(
  h: Harness,
  room: string,
  plan: GroupPlan,
  operationId = randomUUID(),
) {
  return h.call(`/conversations/${room}/plans/${plan.id}/messages`, "POST", {
    operationId,
    content: [{ type: "text", text: "补充要求" }],
    mentions: [],
    deferExecution: false,
  });
}

test("Given 原计划合同 When 创建开始、逐步交付、继续和重启 Then 卡片与结果单独保存且不重复执行", async () => {
  const h = await harness();
  const { room, bots, human, body, plan } = await arrange(h);
  expect(
    (await h.call(`/conversations/${room}/plans`, "POST", body)).data.id,
  ).toBe(plan.id);
  expect(await claim(h, bots[0]!)).toBeNull();
  expect((await h.call(`/conversations/${room}/messages`)).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        authorId: human,
        content: [
          expect.objectContaining({
            type: "card",
            namespace: "cindy.plan",
            data: { planId: plan.id },
          }),
        ],
      }),
    ]),
  );
  expect((await act(h, room, plan, "start")).status).toBe(200);
  expect((await act(h, room, plan, "start")).status).toBe(409);
  const first = (await claim(h, bots[0]!))!;
  expect(first).toMatchObject({ plan_id: plan.id, plan_step: 0 });
  expect(await claim(h, bots[1]!)).toBeNull();
  expect((await finish(h, room, first)).status).toBe(200);
  expect((await finish(h, room, first)).status).toBe(200);
  const waiting = await read(h, room, plan.id);
  expect(waiting).toMatchObject({
    status: "waiting",
    current_step: 0,
    steps: [{ status: "done" }, { status: "pending" }],
  });
  expect(waiting.steps[0]!.resultMessageId).toBeTruthy();
  await h.close();
  const restored = await harness(h.root);
  expect(
    (await act(restored, room, await read(restored, room, plan.id), "continue"))
      .status,
  ).toBe(200);
  const next = (await claim(restored, bots[1]!))!;
  expect((await finish(restored, room, next)).status).toBe(200);
  expect(await read(restored, room, plan.id)).toMatchObject({
    status: "done",
    current_step: 1,
  });
  expect(await claim(restored, bots[0]!)).toBeNull();
});

test("Given 步骤中补充与收尾竞态 When 旧上下文完成 Then 同一步继续消费补充且等待时可返工", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  await act(h, room, plan, "start");
  const first = (await claim(h, bots[0]!))!;
  const added = await note(h, room, plan);
  expect(added.status).toBe(200);
  expect((await finish(h, room, first)).status).toBe(200);
  expect(await read(h, room, plan.id)).toMatchObject({
    status: "running",
    current_step: 0,
    note_message_ids: [added.data.id],
  });
  const more = (await claim(h, bots[0]!))!;
  expect(more.id).not.toBe(first.id);
  expect(BigInt(more.context_seq)).toBeGreaterThan(BigInt(first.context_seq));
  expect((await finish(h, room, more)).status).toBe(200);
  const oldResult = (await read(h, room, plan.id)).steps[0]!.resultMessageId;
  expect((await note(h, room, plan)).status).toBe(200);
  const redo = (await claim(h, bots[0]!))!;
  expect(
    (await finish(h, room, redo, { action: "fail", content: undefined }))
      .status,
  ).toBe(200);
  const failed = await read(h, room, plan.id);
  expect(failed).toMatchObject({
    status: "waiting",
    steps: [
      { status: "failed", resultMessageId: oldResult },
      { status: "pending" },
    ],
  });
  expect((await act(h, room, failed, "retry")).status).toBe(200);
  const retry = (await claim(h, bots[0]!))!;
  expect((await finish(h, room, retry)).status).toBe(200);
  expect((await read(h, room, plan.id)).steps[0]!.resultMessageId).not.toBe(
    oldResult,
  );
});

test("Given 停止或租约超时 When 旧步骤交付、重试 Then 终止结果不能落盘且失败等待人工恢复", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  await act(h, room, plan, "start");
  const first = (await claim(h, bots[0]!))!;
  h.advance(61000);
  expect(await claim(h, bots[1]!)).toBeNull();
  const failed = await read(h, room, plan.id);
  expect(failed).toMatchObject({
    status: "waiting",
    steps: [{ status: "failed" }, { status: "pending" }],
  });
  expect((await finish(h, room, first)).status).toBe(409);
  expect((await act(h, room, failed, "retry")).status).toBe(200);
  const retry = (await claim(h, bots[0]!))!;
  expect(
    (await act(h, room, await read(h, room, plan.id), "stop")).status,
  ).toBe(200);
  expect((await finish(h, room, retry)).status).toBe(409);
  expect(await read(h, room, plan.id)).toMatchObject({ status: "stopped" });
});

test("Given 移除执行成员 When 换人、重试或旧成员交付 Then 当前资格决定新执行且不恢复旧权限", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  await act(h, room, plan, "start");
  const first = (await claim(h, bots[0]!))!;
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: "remove",
    actorId: bots[0],
    action: "remove",
  });
  expect((await finish(h, room, first)).status).toBe(403);
  expect(
    (
      await act(h, room, await read(h, room, plan.id), "reassign", {
        position: 0,
        botId: bots[1],
      })
    ).status,
  ).toBe(200);
  expect(
    (await act(h, room, await read(h, room, plan.id), "retry")).status,
  ).toBe(200);
  expect((await claim(h, bots[1]!))?.plan_step).toBe(0);
});

test("Given 待开始安排 When 修改或重新提议 Then 至少保留一步、旧卡作废且取消判断栅栏迟到建卡", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  expect((await act(h, room, plan, "remove", { position: 0 })).status).toBe(
    200,
  );
  expect(
    (
      await act(h, room, await read(h, room, plan.id), "remove", {
        position: 0,
      })
    ).status,
  ).toBe(409);
  const source = (
    await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: "new-source",
      content: [{ type: "text", text: "修订要求" }],
      deferExecution: true,
    })
  ).data.id;
  const request = {
    operationId: "revised",
    sourceMessageId: source,
    organizerId: bots[0],
    request: "修订要求",
    steps: [{ botId: bots[0], task: "新步骤" }],
  };
  const revised = await h.call(`/conversations/${room}/plans`, "POST", request);
  expect(revised.status).toBe(200);
  expect(await read(h, room, plan.id)).toMatchObject({ status: "superseded" });
  await h.call(
    `/conversations/${room}/messages/${source}/cancel-planning`,
    "POST",
    { operationId: "cancel" },
  );
  expect(await read(h, room, revised.data.id)).toMatchObject({
    status: "dismissed",
  });
  expect(
    (
      await h.call(`/conversations/${room}/plans`, "POST", {
        ...request,
        operationId: "late",
      })
    ).status,
  ).toBe(409);
});

test("Given 其他账户、普通伙伴与归档 When 读取或控制分工 Then 当前授权与归档边界有效", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  expect(
    (
      await h.call(
        `/conversations/${room}/plans`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await h.call(
        `/conversations/${room}/plans/${plan.id}`,
        "POST",
        { operationId: "denied", expectedRevision: 1, action: "start" },
        bots[0],
      )
    ).status,
  ).toBe(403);
  await act(h, room, plan, "start");
  const run = (await claim(h, bots[0]!))!;
  expect(
    (
      await h.call(`/conversations/${room}`, "PATCH", {
        operationId: "archive",
        expectedRevision: 1,
        archived: true,
      })
    ).status,
  ).toBe(200);
  expect((await finish(h, room, run)).status).toBe(409);
  expect(await read(h, room, plan.id)).toMatchObject({ status: "stopped" });
  expect(
    (await act(h, room, await read(h, room, plan.id), "retry")).status,
  ).toBe(409);
});

test.each(["disable", "home"])(
  "Given 计划执行中的伙伴 When 资格变化 %s Then 等待重试并拒绝旧执行交付",
  async (change) => {
    const h = await harness();
    const { room, bots, plan } = await arrange(h);
    await act(h, room, plan, "start");
    const run = (await claim(h, bots[0]!))!;
    if (change === "home") {
      expect(
        (
          await h.call(
            "/preferences",
            "POST",
            {
              operationId: "profile",
              key: "companion.profile.v1",
              expectedRevision: 0,
              value: {
                name: "伙伴",
                description: "",
                soul: "",
                systemPrompt: "",
                user: "",
              },
            },
            bots[0],
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await h.call(
            `/actors/${bots[0]}`,
            "PATCH",
            { homeDeviceId: "b", expectedHomeDeviceId: "a" },
            undefined,
            "one:b",
          )
        ).status,
      ).toBe(200);
    } else
      expect(
        (await h.call(`/actors/${bots[0]}`, "PATCH", { disabled: true }))
          .status,
      ).toBe(200);
    expect((await finish(h, room, run)).status).toBe(403);
    expect(await read(h, room, plan.id)).toMatchObject({
      status: "waiting",
      steps: [{ status: "failed" }, { status: "pending" }],
    });
    expect(
      (
        await act(h, room, await read(h, room, plan.id), "reassign", {
          position: 0,
          botId: bots[1],
        })
      ).status,
    ).toBe(200);
    expect(
      (await act(h, room, await read(h, room, plan.id), "retry")).status,
    ).toBe(200);
    expect((await claim(h, bots[1]!))?.plan_step).toBe(0);
  },
);

test("Given 运行中持久计划 When 重启与检查损坏快照 Then 保留有效租约并拒绝断裂卡片及重复执行", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  await act(h, room, plan, "start");
  const run = (await claim(h, bots[0]!))!;
  expect(
    (
      await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: "forged",
        content: [
          {
            type: "card",
            namespace: "cindy.plan",
            schemaRevision: 1,
            fallback: "伪造",
            data: { planId: plan.id },
          },
        ],
      })
    ).status,
  ).toBe(501);
  const saved = JSON.parse(
    await readFile(path.join(h.root, "state.json"), "utf8"),
  ) as State;
  expect(() => validateState(saved)).not.toThrow();
  const broken = structuredClone(saved);
  const brokenRoom = Object.values(broken.owners)[0]!.rooms.find(
    (value) => value.id === room,
  )!;
  if (brokenRoom.kind !== "group") throw Error("应为群聊");
  brokenRoom.messages = brokenRoom.messages.filter(
    (message) => !message.content.some((block) => block.type === "card"),
  );
  expect(() => validateState(broken)).toThrow();
  const duplicate = structuredClone(saved);
  const duplicatedRoom = Object.values(duplicate.owners)[0]!.rooms.find(
    (value) => value.id === room,
  )!;
  const storedRun = duplicatedRoom.executions.find(
    (value) => value.id === run.id,
  )!;
  duplicatedRoom.executions.push({ ...storedRun, id: randomUUID() });
  expect(() => validateState(duplicate)).toThrow();
  await h.close();
  const restored = await harness(h.root);
  expect(await claim(restored, bots[0]!)).toBeNull();
  expect((await finish(restored, room, run)).status).toBe(200);
  expect(await read(restored, room, plan.id)).toMatchObject({
    status: "waiting",
  });
});

test("编辑正在分工的原请求只停止对应计划，保留原计划内容，旧步骤不能再交付", async () => {
  const h = await harness();
  const { room, source, bots, plan } = await arrange(h);
  expect((await act(h, room, plan, "start")).status).toBe(200);
  const probe = () => h.call("/executions/availability", "POST", { botIds: bots });
  expect((await probe()).data).toMatchObject({ items: [{ pending: true }, { pending: false }] });
  const old = (await claim(h, bots[0]!))!;
  const patch = { operationId: randomUUID(), expectedRevision: 1, content: [{ type: "text", text: "修改要求" }] };
  const route = `/conversations/${room}/messages/${source}`;
  expect((await h.call(route, "PATCH", patch)).status).toBe(200);
  expect(await read(h, room, plan.id)).toMatchObject({ status: "stopped", request_text: plan.request_text });
  expect((await finish(h, room, old)).status).toBe(409);
  expect((await probe()).data).toMatchObject({ items: [{ pending: false }, { pending: false }] });
  await h.close();
  const restored = await harness(h.root);
  expect((await restored.call(route, "PATCH", patch)).data).toEqual({ id: source, revision: 2 });
  expect(await claim(restored, bots[0]!)).toBeNull();
});

test("编辑另一条普通请求不影响既有分工，继续请求明确返回 PLAN_OPEN", async () => {
  const h = await harness();
  const { room, bots, plan } = await arrange(h);
  const sent = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(), content: [{ type: "text", text: "普通请求" }], mentions: [bots[0]],
  });
  expect(sent.status).toBe(200);
  const route = `/conversations/${room}/messages/${sent.data.id}`;
  const patch = { operationId: randomUUID(), expectedRevision: 1, content: [{ type: "text", text: "修改普通请求" }] };
  expect((await h.call(route, "PATCH", patch)).status).toBe(200);
  expect((await h.call(route + "/continue", "POST", { operationId: randomUUID() })).data.error.code).toBe("PLAN_OPEN");
  expect(await read(h, room, plan.id)).toMatchObject({ status: "proposed" });
});
