import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { change, externalBot } from "./externalCompanionTestHarness.ts";
import { guestPost } from "./guestTestHarness.ts";
import { act, claim, finish, group, readPlan, sharedFixture, stored, written } from "./sharedPlanTestHarness.ts";
import { validateState, type Execution, type GroupPlan } from "./state.ts";
import { harness } from "./testHarness.ts";

type TalkPlan = GroupPlan & { activeExecution: { id: string; status: string }; supportsPendingSkip?: boolean };

async function talk() {
  const f = await sharedFixture();
  const { h, room, bot, external } = f;
  const second = await externalBot(h);
  expect((await change(h, room, second)).status).toBe(200);
  const third = await externalBot(h);
  expect((await change(h, room, third)).status).toBe(200);
  const posted = await guestPost(h, room, external, "two:a", { mentions: [external, second, third, bot] });
  expect(posted.status).toBe(200);
  const plan = ((await h.call(`/conversations/${room}/plans`)).data as unknown as TalkPlan[])[0]!;
  expect(plan).toMatchObject({ kind: "talk", supportsPendingSkip: true, activeExecution: { status: "queued" } });
  expect(plan.steps.map(s => s.botId)).toEqual([external, second, third, bot]);
  return { ...f, plan, second, third };
}

test("跳过排队及后续发言，重启后按原始编号交接，旧队列也不会再派给略过的 BOT", async () => {
  const { h, room, plan, external, second, third, bot } = await talk();
  const omit = (position: number, expectedRevision: number) =>
    act(h, room, plan, "skip", "two:a", { position, expectedRevision });
  expect((await omit(2, plan.revision)).status).toBe(200);
  expect((await omit(1, plan.revision + 1)).status).toBe(200);
  const updated = await readPlan(h, room, plan.id) as TalkPlan;
  expect(updated.steps.map((s) => s.status)).toEqual(["running", "skipped", "skipped", "pending"]);
  expect(updated).not.toHaveProperty("omittedTalkTurns");
  expect(updated.activeExecution).toEqual(plan.activeExecution);
  const input = { position: 0, executionId: plan.activeExecution.id, operationId: randomUUID() };
  const skip = () => act(h, room, updated, "skip", "two:a", input);
  const [first, duplicate] = await Promise.all([skip(), skip()]);
  expect(first.status).toBe(200);
  expect(duplicate).toEqual(first);
  expect(first.data).toMatchObject({ current_step: 3, activeExecution: { status: "queued" } });
  const data = await stored(h);
  validateState(data);
  const saved = group(data, room);
  expect(saved.plans![0]!.steps.map((s) => s.botId)).toEqual([external, bot]);
  expect(saved.executions.find(e => e.id === input.executionId)).toMatchObject({ status: "cancelled" });
  expect(saved.executions.some(e => e.plan_id === plan.id && [second, third].includes(e.bot_id))).toBe(false);
  await h.close();
  const restarted = await harness(h.root, { groupSingleSpeaker: true });
  expect(await act(restarted, room, updated, "skip", "two:a", input)).toEqual(first);
  for (const id of [external, second, third])
    expect((await claim(restarted, id)).data.execution).toBeNull();
  const work = (await claim(restarted, bot, "one:a")).data.execution as Execution;
  expect(work).toMatchObject({ plan_step: 3, bot_id: bot, requester_id: plan.creator_id });
  const executions = (await restarted.call(`/conversations/${room}/executions`)).data as unknown as Execution[];
  expect(executions.find(e => e.id === work.id)?.plan_step).toBe(3);
  expect((await finish(restarted, work, "one:a")).status).toBe(200);
  const done = await readPlan(restarted, room, plan.id);
  expect(done.status).toBe("done");
  expect(done.steps.map(s => s.status)).toEqual(["skipped","skipped","skipped","done"]);
  expect(done).not.toHaveProperty("supportsPendingSkip");
  expect(done).not.toHaveProperty("activeExecution");
  validateState(await stored(restarted));
});

test("群管理员和发起人均不能跳过他人的 BOT，已领取、错执行和过期版本拒绝", async () => {
  const { h, room, plan, external } = await talk();
  const input = { position: 0, executionId: plan.activeExecution.id };
  const skip = (extra: Record<string, unknown>, token = "two:a") => act(h, room, plan, "skip", token, extra);
  expect((await skip(input, "one:a")).status).toBe(403);
  expect((await skip({ position: 3 })).status).toBe(403);
  expect((await skip({ position: 0 })).status).toBe(409);
  expect((await skip({ ...input, executionId: randomUUID() })).status).toBe(409);
  expect((await skip({ ...input, position: 1 })).status).toBe(409);
  expect((await skip({ ...input, botId: external })).status).toBe(400);
  expect((await skip({ ...input, expectedRevision: plan.revision + 1 })).data.error.code).toBe("REVISION_CONFLICT");
  const active = (await claim(h, external)).data.execution as Execution;
  expect(active.id).toBe(input.executionId);
  expect((await skip(input)).data.error.code).toBe("TURN_ALREADY_STARTED");
  const future = await skip({ position: 1 });
  expect(future.data).toMatchObject({ activeExecution: { id: active.id, status: "running" } });
  expect((await finish(h, active)).status).toBe(200);
  expect((await readPlan(h, room, plan.id)).current_step).toBe(2);
});

test("分工计划没有讨论跳步能力，普通参与者不能替发起人改队列", async () => {
  const f = await sharedFixture();
  const plan = await written(f);
  expect((await act(f.h, f.room, plan, "skip", "two:a", { position: 1 })).status).toBe(409);
  expect(await readPlan(f.h, f.room, plan.id)).toEqual(plan);
  const { h, room, external, bot } = await sharedFixture();
  await guestPost(h, room, external, "one:a", { mentions: [external, bot] });
  const talk = ((await h.call(`/conversations/${room}/plans`)).data as unknown as TalkPlan[])[0]!;
  expect((await act(h, room, talk, "skip", "two:a", { position: 0, executionId: talk.activeExecution.id })).status).toBe(403);
  expect((await act(h, room, talk, "skip", "one:a", { position: 1 })).status).toBe(200);
  expect((await finish(h, (await claim(h, external)).data.execution as Execution)).status).toBe(200);
  expect((await readPlan(h, room, talk.id)).status).toBe("done");
  expect((await claim(h, bot, "one:a")).data.execution).toBeNull();
});

test("只跳过补充说明触发的再次发言，已交付的原回复仍保留", async () => {
  const { h, room, plan, external } = await talk();
  const work = (await claim(h, external)).data.execution as Execution;
  expect((await h.call(`/conversations/${room}/plans/${plan.id}/messages`, "POST", {
    operationId: randomUUID(), content: [{ type: "text", text: "补充说明" }],
  }, undefined, "two:a")).status).toBe(200);
  expect((await finish(h, work)).status).toBe(200);
  const next = await readPlan(h, room, plan.id) as TalkPlan;
  const original = next.steps[0]!.resultMessageId;
  expect(original).toBeTruthy();
  expect((await act(h, room, next, "skip", "two:a", {
    position: 0, executionId: next.activeExecution.id,
  })).status).toBe(200);
  const result = await readPlan(h, room, plan.id);
  expect(result.steps[0]).toMatchObject({ status: "skipped", resultMessageId: original });
  validateState(await stored(h));
});
