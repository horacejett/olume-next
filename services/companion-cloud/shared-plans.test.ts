import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { guestPost, grant } from "./guestTestHarness.ts";
import { change } from "./externalCompanionTestHarness.ts";
import { harness } from "./testHarness.ts";
import { validateState, type GroupPlan, type Execution } from "./state.ts";
import {
  sharedFixture,
  written,
  readPlan,
  act,
  claim,
  finish,
  stored,
  group,
} from "./sharedPlanTestHarness.ts";

test("Given 外部成员分工 When 创建开始交付继续 Then owner/chat按每步归属且卡片和证明正确", async () => {
  const f = await sharedFixture(),
    { h, room, guest, bot, external } = f;
  let plan = await written(f);
  expect(plan.creator_id).toBe(guest);
  expect(plan).not.toHaveProperty("requesterAuthorization");
  expect(plan.steps[0]).not.toHaveProperty("authorization");
  expect((await act(h, room, plan, "start")).status).toBe(200);
  const first = (await claim(h, external)).data.execution as Execution;
  expect(first).toMatchObject({
    plan_id: plan.id,
    access_mode: "owner",
    requester_id: guest,
  });
  expect((await finish(h, first)).status).toBe(200);
  plan = await readPlan(h, room, plan.id);
  expect(plan.status).toBe("waiting");
  expect((await act(h, room, plan, "continue")).status).toBe(200);
  const second = (await claim(h, bot, "one:a")).data.execution as Execution;
  expect(second.access_mode).toBe("chat");
  expect((await finish(h, second, "one:a")).status).toBe(200);
  expect((await readPlan(h, room, plan.id)).status).toBe("done");
  const state = await stored(h),
    saved = group(state, room).plans![0]!;
  expect(saved.requesterAuthorization?.ownerId).toBe("two");
  expect(saved.steps[1]?.authorization?.botOwnerAuthorization?.ownerId).toBe(
    "one",
  );
  expect(() => validateState(state)).not.toThrow();
});

test.each(["one:a", "two:a"])(
  "Given 混合伙伴讨论 When %s发起 Then 自动交接权限分离、NO_REPLY完成一步并保留真人署名",
  async (token) => {
    const f = await sharedFixture(),
      { h, room, bot, external } = f;
    const source = await guestPost(h, room, external, token, {
      mentions: [external, bot],
    });
    expect(source.status).toBe(200);
    const plans = (await h.call(`/conversations/${room}/plans`))
      .data as unknown as GroupPlan[];
    expect(plans).toHaveLength(1);
    const plan = plans[0]!;
    expect(plan.kind).toBe("talk");
    expect(plan.creator_id).toBe(token === "one:a" ? f.human : f.guest);
    const first = (await claim(h, external)).data.execution as Execution;
    expect(first.access_mode).toBe(token === "one:a" ? "chat" : "owner");
    expect(
      (await finish(h, first, "two:a", "complete", { content: undefined }))
        .status,
    ).toBe(200);
    const second = (await claim(h, bot, "one:a")).data.execution as Execution;
    expect(second.access_mode).toBe(token === "one:a" ? "owner" : "chat");
    await finish(h, second, "one:a");
    expect((await readPlan(h, room, plan.id)).status).toBe("done");
    expect(
      group(await stored(h), room).messages.find((m) =>
        m.content.some((b) => b.namespace === "cindy.plan"),
      )?.authorId,
    ).toBe(plan.creator_id);
  },
);

test("Given 运行中外部分工 When 补充晚于领取并在等待时返工 Then 同步重做当前步且不丢补充", async () => {
  const f = await sharedFixture(),
    { h, room, external } = f;
  let plan = await written(f);
  await act(h, room, plan, "start");
  const first = (await claim(h, external)).data.execution as Execution;
  const note = await h.call(
    `/conversations/${room}/plans/${plan.id}/messages`,
    "POST",
    {
      operationId: randomUUID(),
      content: [{ type: "text", text: "补充要求" }],
    },
    undefined,
    "two:a",
  );
  expect(note.status).toBe(200);
  expect((await finish(h, first)).status).toBe(200);
  const second = (await claim(h, external)).data.execution as Execution;
  expect(second).toMatchObject({ plan_id: plan.id, plan_step: 0 });
  expect(second.id).not.toBe(first.id);
  expect((await finish(h, second)).status).toBe(200);
  plan = await readPlan(h, room, plan.id);
  expect(plan.status).toBe("waiting");
  expect(
    (
      await guestPost(h, room, external, "two:a", {
        mentions: [],
        content: [{ type: "text", text: "再修改一次" }],
      })
    ).status,
  ).toBe(200);
  expect((await claim(h, external)).data.execution as Execution).toMatchObject({
    plan_step: 0,
    access_mode: "owner",
  });
});

test("Given 外部失败步骤 When 保留补充换到其他主人伙伴再重试 Then 授权改为chat而非沿用owner", async () => {
  const f = await sharedFixture(),
    { h, room, external, bot } = f;
  let plan = await written(f);
  await act(h, room, plan, "start");
  const e = (await claim(h, external)).data.execution as Execution;
  await finish(h, e, "two:a", "fail", { detail: "RUNTIME_ERROR" });
  plan = await readPlan(h, room, plan.id);
  expect(
    (await act(h, room, plan, "reassign", "two:a", { position: 0, botId: bot }))
      .status,
  ).toBe(200);
  plan = await readPlan(h, room, plan.id);
  expect((await act(h, room, plan, "retry")).status).toBe(200);
  expect(
    (await claim(h, bot, "one:a")).data.execution as Execution,
  ).toMatchObject({ plan_step: 0, access_mode: "chat" });
});

test.each(["remove", "stop", "dismiss"])(
  "Given 外部proposed计划 When %s Then 原CAS状态机保持且无越权执行",
  async (action) => {
    const f = await sharedFixture(),
      plan = await written(f),
      { h, room } = f;
    expect(
      (
        await act(
          h,
          room,
          plan,
          action,
          "two:a",
          action === "remove" ? { position: 0 } : {},
        )
      ).status,
    ).toBe(200);
    const after = await readPlan(h, room, plan.id);
    expect(after.status).toBe(
      action === "remove"
        ? "proposed"
        : action === "stop"
          ? "stopped"
          : "dismissed",
    );
    if (action === "remove") expect(after.steps).toHaveLength(1);
    expect((await act(h, room, plan, "start")).data.error.code).toBe(
      "REVISION_CONFLICT",
    );
  },
);

test("Given 外部计划授权撤回 When 已领取交付和下一步自动交接 Then 旧结果拒绝且不刷新授权，可明确换人重试", async () => {
  const f = await sharedFixture(),
    { h, room, bot, external } = f;
  let plan = await written(f, "two:a", [bot, external]);
  await act(h, room, plan, "start");
  const e = (await claim(h, bot, "one:a")).data.execution as Execution;
  expect((await grant(h, room, bot, "none", e.access_revision)).status).toBe(
    200,
  );
  expect((await finish(h, e, "one:a")).status).toBe(409);
  plan = await readPlan(h, room, plan.id);
  expect(plan.status).toBe("waiting");
  expect(
    (
      await act(h, room, plan, "reassign", "two:a", {
        position: 0,
        botId: external,
      })
    ).status,
  ).toBe(200);
  plan = await readPlan(h, room, plan.id);
  await act(h, room, plan, "retry");
  expect((await claim(h, external)).data.execution as Execution).toMatchObject({
    access_mode: "owner",
  });
});

test("Given 未来步骤的tools授权 When 执行第一步期间降为chat Then 自动下一步不续签旧tools，明确换人刷新才可继续", async () => {
  const f = await sharedFixture(),
    { h, room, bot, external } = f;
  await grant(h, room, bot, "tools", 1);
  await guestPost(h, room, external, "two:a", { mentions: [external, bot] });
  const plan = (
      (await h.call(`/conversations/${room}/plans`))
        .data as unknown as GroupPlan[]
    )[0]!,
    e = (await claim(h, external)).data.execution as Execution;
  await grant(h, room, bot, "chat", 2);
  expect((await finish(h, e)).status).toBe(200);
  expect((await claim(h, bot, "one:a")).data.execution).toBeNull();
  const after = await readPlan(h, room, plan.id);
  expect(after).toMatchObject({ status: "waiting", current_step: 1 });
  expect(after.steps[1]?.status).toBe("failed");
});

test.each(["creator", "bot-owner"])(
  "Given 计划的%s正本 When 授权代次变化 Then 不跨重启恢复旧执行",
  async (which) => {
    let generation = 1;
    const affected = which === "creator" ? "two" : "one";
    const options = {
      readAccountAuthorization: (ref: { ownerId: string }) => ({
        active: true,
        generation: ref.ownerId === affected ? generation : 1,
      }),
    };
    const f = await sharedFixture(options),
      { h, room, bot } = f,
      plan = await written(f, "two:a", [bot]);
    await act(h, room, plan, "start");
    const e = (await claim(h, bot, "one:a")).data.execution as Execution;
    generation++;
    expect((await finish(h, e, "one:a")).status).toBe(409);
    await h.close();
    const again = await harness(h.root, options);
    expect((await claim(again, bot, "one:a")).data.execution).toBeNull();
    expect((await finish(again, e, "one:a")).status).toBe(409);
  },
);

test("Given 外部计划 When 账号正本短暂故障 Then 心跳503不写失败，恢复后可按原租约完成", async () => {
  let down = false;
  const f = await sharedFixture({
      readAccountAuthorization: () => {
        if (down) throw Error("故障");
        return { active: true, generation: 1 };
      },
    }),
    { h, room, external } = f,
    plan = await written(f);
  await act(h, room, plan, "start");
  const e = (await claim(h, external)).data.execution as Execution;
  down = true;
  expect((await finish(h, e, "two:a", "heartbeat")).status).toBe(503);
  expect((await readPlan(h, room, plan.id)).status).toBe("running");
  down = false;
  expect((await finish(h, e)).status).toBe(200);
});

test("Given 外部主人离群 When 有proposed共享计划 Then 撤销整个计划并保留历史卡", async () => {
  const f = await sharedFixture(),
    plan = await written(f);
  await change(f.h, f.room, f.guest, "leave");
  expect((await readPlan(f.h, f.room, plan.id, "one:a")).status).toBe(
    "stopped",
  );
  await f.h.close();
  const again = await harness(f.h.root);
  expect((await readPlan(again, f.room, plan.id, "one:a")).status).toBe(
    "stopped",
  );
});

test("Given 别人分工中自己的伙伴 When 只停止该伙伴 Then 等待cancel确认后步骤失败但保留计划供发起人换人", async () => {
  const f = await sharedFixture(),
    { h, room, bot, guest, external } = f;
  await h.call(`/conversations/${room}/transfer`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
  });
  let plan = await written(f, "two:a", [bot, external]);
  await act(h, room, plan, "start");
  const e = (await claim(h, bot, "one:a")).data.execution as Execution;
  const stopped = await h.call(
    `/conversations/${room}/executions/${e.id}/control`,
    "POST",
    { operationId: randomUUID(), action: "stop" },
    bot,
  );
  expect(stopped.data).toMatchObject({ status: "stopping" });
  expect((await finish(h, e, "one:a")).data.error.code).toBe("STOP_REQUESTED");
  expect((await finish(h, e, "one:a", "cancel")).status).toBe(200);
  plan = await readPlan(h, room, plan.id);
  expect(plan.status).toBe("waiting");
  expect(plan.steps[0]?.status).toBe("failed");
  expect(
    (
      await act(h, room, plan, "reassign", "two:a", {
        position: 0,
        botId: external,
      })
    ).status,
  ).toBe(200);
});

test("Given 计划保存在JSON When 冷恢复和损坏授权映射 Then 正常执行可继续而伪造owner权限/卡片作者拒绝", async () => {
  const f = await sharedFixture(),
    { h, room, bot } = f,
    plan = await written(f, "two:a", [bot]);
  await act(h, room, plan, "start");
  const e = (await claim(h, bot, "one:a")).data.execution as Execution;
  const state = await stored(h),
    saved = group(state, room).plans![0]!;
  saved.steps[0]!.authorization!.access_mode = "owner";
  expect(() => validateState(state)).toThrow();
  const second = await stored(h),
    r = group(second, room);
  r.messages.find((m) =>
    m.content.some((b) => b.namespace === "cindy.plan"),
  )!.authorId = f.human;
  expect(() => validateState(second)).toThrow();
  await h.close();
  const again = await harness(h.root);
  expect((await finish(again, e, "one:a")).status).toBe(200);
  expect((await readPlan(again, room, plan.id)).status).toBe("done");
});

test("Given 跨主人延期消息 When 等待期间主人代次变化 Then 到期不刷新证明派发旧请求", async () => {
  let generation = 1;
  const f = await sharedFixture({
      readAccountAuthorization: (ref) => ({
        active: true,
        generation: ref.ownerId === "two" ? generation : 1,
      }),
    }),
    { h, room, external } = f;
  const source = await guestPost(h, room, external, "one:a", {
    deferExecution: true,
  });
  expect(source.status).toBe(200);
  generation++;
  h.advance(120001);
  expect((await claim(h, external)).data.execution).toBeNull();
  expect(
    group(await stored(h), room).executions.some(
      (e) => e.source_message_id === source.data.id,
    ),
  ).toBe(false);
});

test("Given 外部creator计划 When 群管理员控制他人计划 Then 使用原始意图，不能写入自报执行授权", async () => {
  const f = await sharedFixture(),
    { h, room, external } = f,
    plan = await written(f, "two:a", [external]);
  expect((await act(h, room, plan, "start", "one:a")).status).toBe(200);
  const e = (await claim(h, external)).data.execution as Execution;
  expect(e).toMatchObject({ access_mode: "owner", requester_id: f.guest });
  expect(
    (
      await h.call(`/conversations/${room}/plans/${plan.id}`, "POST", {
        operationId: randomUUID(),
        expectedRevision: 2,
        action: "retry",
        access_mode: "owner",
      })
    ).status,
  ).toBe(400);
});

test("Given 非发起人已不是管理员 When 给共享计划补充 Then 拒绝计划上下文写入，普通无点名消息不改计划笔记", async () => {
  const f = await sharedFixture(),
    { h, room, guest, external } = f;
  await h.call(`/conversations/${room}/transfer`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
  });
  const plan = await written(f);
  await act(h, room, plan, "start");
  expect(
    (
      await h.call(`/conversations/${room}/plans/${plan.id}/messages`, "POST", {
        operationId: randomUUID(),
        content: [{ type: "text", text: "不应成为补充" }],
      })
    ).status,
  ).toBe(403);
  expect(
    (await guestPost(h, room, external, "one:a", { mentions: [] })).status,
  ).toBe(200);
  expect((await readPlan(h, room, plan.id)).note_message_ids).toEqual([]);
});

test("Given 外部伙伴作负责人 When 当前群主管理设置 Then 可选真实群内伙伴但不扩大其授权", async () => {
  const f = await sharedFixture(),
    r = group(await stored(f.h), f.room);
  expect(
    (
      await f.h.call(`/conversations/${f.room}`, "PATCH", {
        operationId: randomUUID(),
        expectedRevision: r.revision,
        organizerId: f.external,
      })
    ).status,
  ).toBe(200);
  expect(group(await stored(f.h), f.room).organizer_id).toBe(f.external);
  expect(
    group(await stored(f.h), f.room).members.find(
      (m) => m.actorId === f.external,
    )?.guestAccess,
  ).toBe("chat");
});

test("Given 旧无授权证明同宿主计划 When 外部管理员启动与创建者重新确认 Then 不代签旧意图，创建者可升级后继续", async () => {
  const f = await sharedFixture(),
    { h, room, guest, bot } = f;
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "role",
    role: "admin",
  });
  const plan = await written(f, "one:a", [bot]),
    state = await stored(h),
    saved = group(state, room).plans![0]!;
  delete saved.requesterAuthorization;
  for (const step of saved.steps) delete step.authorization;
  expect(() => validateState(state)).not.toThrow();
  await h.close();
  await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
  const again = await harness(h.root);
  expect((await act(again, room, plan, "start", "two:a")).data.error.code).toBe(
    "PLAN_AUTHORIZATION_REQUIRED",
  );
  expect((await act(again, room, plan, "start", "one:a")).status).toBe(200);
  expect(
    group(await stored(again), room).plans![0]?.requesterAuthorization?.ownerId,
  ).toBe("one");
  expect(
    (await claim(again, bot, "one:a")).data.execution as Execution,
  ).toMatchObject({ access_mode: "owner" });
});

test.each(["one:a", "two:a"])("群主和发起人按代次停止本人 BOT 时只停当前步骤，保留其他成员的分工 %s", async (token) => {
  const f = await sharedFixture();
  const { h, room, bot, external } = f;
  const target = token === "one:a" ? bot : external;
  const other = token === "one:a" ? external : bot;
  const plan = await written(f, "two:a", [target, other]);
  expect((await act(h, room, plan, "start")).status).toBe(200);
  const run = (await claim(h, target, token)).data.execution as Execution;
  const stop = (caller: string) => h.call(
    `/conversations/${room}/executions/${run.id}/control?runEpoch=${run.epoch}`,
    "POST", { operationId: randomUUID(), action: "stop" }, undefined, caller,
  );
  expect((await stop(token === "one:a" ? "two:a" : "one:a")).status).toBe(403);
  expect((await stop(token)).data).toMatchObject({ status: "stopping" });
  expect((await finish(h, run, token, "cancel")).status).toBe(200);
  expect(await readPlan(h, room, plan.id)).toMatchObject({
    status: "waiting", steps: [{ status: "failed" }, { status: "pending", botId: other }],
  });
});

test("本人按代次停止群轮次不取消其他成员的 BOT", async () => {
  const { h, room, bot, external } = await sharedFixture({ groupSingleSpeaker: false });
  expect((await guestPost(h, room, bot, "one:a", { mentions: [bot, external] })).status).toBe(200);
  const mine = (await claim(h, bot, "one:a")).data.execution as Execution;
  expect((await claim(h, external)).data.execution).toBeNull();
  const result = await h.call(`/conversations/${room}/executions/${mine.id}/control?runEpoch=${mine.epoch}`,
    "POST", { operationId: randomUUID(), action: "stop" });
  expect(result.data).toMatchObject({ status: "stopping" });
  expect((await finish(h, mine, "one:a", "cancel")).status).toBe(200);
  const peer = (await claim(h, external)).data.execution as Execution;
  expect(peer?.bot_id).toBe(external);
  expect((await finish(h, peer)).status).toBe(200);
});
