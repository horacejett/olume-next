import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import type { Execution, State, GroupPlan } from "./state.ts";
import { validateState } from "./state.ts";
type H = Awaited<ReturnType<typeof harness>>;
interface Run extends Execution {
  attachment_after_seq?: string;
}
async function fixture() {
  const h = await harness(undefined, { canUseHomeDevice: async () => true });
  const { human, bot } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "附件水位合成群",
      participants: [bot],
    })
  ).data.id;
  return { h, human, bot, room };
}
async function post(h: H, room: string, bot: string) {
  const result = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "合成请求" }],
    mentions: [bot],
  });
  expect(result.status).toBe(200);
  return result.data.id;
}
async function claim(
  h: H,
  bot: string,
  token = "one:a",
  operationId = randomUUID(),
) {
  const reply = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId,
      executorId: "watermark-worker",
      accessPolicyVersion: 1,
      planVersion: 1,
      directRoomVersion: 1,
    },
    bot,
    token,
  );
  expect(reply.status).toBe(200);
  return reply.data.execution as Run | null;
}
const finish = (
  h: H,
  run: Run,
  action = "complete",
  token = "one:a",
  extra: Record<string, unknown> = {},
) =>
  h.call(
    `/conversations/${run.conversation_id}/executions/${run.id}`,
    "POST",
    {
      operationId: randomUUID(),
      executorId: "watermark-worker",
      epoch: run.epoch,
      action,
      ...extra,
    },
    run.bot_id,
    token,
  );

test("Given 首次/失败/取消/成功执行 When 后续领取 Then 仅成功推进且claim快照固定", async () => {
  const f = await fixture();
  await post(f.h, f.room, f.bot);
  const op = randomUUID();
  const first = (await claim(f.h, f.bot, "one:a", op))!;
  expect(first.attachment_after_seq).toBe("0");
  expect((await finish(f.h, first, "heartbeat")).status).toBe(200);
  expect((await claim(f.h, f.bot, "one:a", op))!.attachment_after_seq).toBe(
    "0",
  );
  expect((await finish(f.h, first, "fail")).status).toBe(200);
  await post(f.h, f.room, f.bot);
  const failed = (await claim(f.h, f.bot))!;
  expect(failed.attachment_after_seq).toBe("0");
  expect((await finish(f.h, failed, "cancel")).status).toBe(200);
  await post(f.h, f.room, f.bot);
  const cancelled = (await claim(f.h, f.bot))!;
  expect(cancelled.attachment_after_seq).toBe("0");
  expect(
    (
      await finish(f.h, cancelled, "complete", "one:a", {
        attachment_after_seq: "999999",
      })
    ).status,
  ).toBe(200);
  await post(f.h, f.room, f.bot);
  const next = (await claim(f.h, f.bot))!;
  expect(next.attachment_after_seq).toBe(cancelled.context_seq);
});

test("Given 伙伴/群/授权代次变化 When 重新领取 Then 水位只在原scope内复用", async () => {
  const f = await fixture();
  await post(f.h, f.room, f.bot);
  const done = (await claim(f.h, f.bot))!;
  await finish(f.h, done);
  await f.h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: f.bot,
    action: "remove",
  });
  await f.h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: f.bot,
    action: "invite",
  });
  await post(f.h, f.room, f.bot);
  const renewed = (await claim(f.h, f.bot))!;
  expect(renewed.access_revision).toBeGreaterThan(done.access_revision);
  expect(renewed.attachment_after_seq).toBe("0");
  await finish(f.h, renewed);
  const other = (
    await f.h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "另一个群",
      participants: [f.bot],
    })
  ).data.id;
  await post(f.h, other, f.bot);
  const separate = (await claim(f.h, f.bot))!;
  expect(separate.attachment_after_seq).toBe("0");
  await finish(f.h, separate);
  const second = (
    await f.h.call("/actors", "POST", {
      operationId: randomUUID(),
      kind: "bot",
      externalId: "second-watermark",
      name: "第二位",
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
  await post(f.h, f.room, second);
  expect((await claim(f.h, second))!.attachment_after_seq).toBe("0");
});

test("Given 已领取但完成失败或主力切换 When 旧回执到达 Then 不推进成功水位", async () => {
  const f = await fixture();
  await post(f.h, f.room, f.bot);
  const run = (await claim(f.h, f.bot))!;
  expect(
    (
      await finish(f.h, run, "complete", "one:a", {
        content: [{ type: "card", namespace: "forged" }],
      })
    ).status,
  ).toBe(501);
  expect(
    (await finish(f.h, run, "complete", "one:a", { epoch: run.epoch - 1 }))
      .status,
  ).toBe(409);
  expect(
    (
      await f.h.call(
        "/preferences",
        "POST",
        {
          operationId: randomUUID(),
          expectedRevision: 0,
          key: "companion.profile.v1",
          value: {
            name: "合成伙伴",
            description: "",
            soul: "",
            systemPrompt: "",
            user: "",
          },
        },
        f.bot,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await f.h.call(`/actors/${f.bot}`, "PATCH", {
        homeDeviceId: "b",
        expectedHomeDeviceId: "a",
      })
    ).status,
  ).toBe(200);
  expect((await finish(f.h, run)).status).toBe(403);
  f.h.advance(61000);
  await post(f.h, f.room, f.bot);
  const moved = (await claim(f.h, f.bot, "one:b"))!;
  expect(moved.attachment_after_seq).toBe("0");
  await finish(f.h, moved, "complete", "one:b");
  await post(f.h, f.room, f.bot);
  expect((await claim(f.h, f.bot, "one:b"))!.attachment_after_seq).toBe(
    moved.context_seq,
  );
});

test("Given 成功记录持久化与旧JSON缺字段 When 重启再领取 Then 新记录保留水位而旧记录不冒充成功证明", async () => {
  const f = await fixture();
  await post(f.h, f.room, f.bot);
  const done = (await claim(f.h, f.bot))!;
  await finish(f.h, done);
  const dir = f.h.root;
  await f.h.close();
  const restored = await harness(dir);
  await post(restored, f.room, f.bot);
  const next = (await claim(restored, f.bot))!;
  expect(next.attachment_after_seq).toBe(done.context_seq);
  await finish(restored, next, "cancel");
  await restored.close();
  const file = path.join(dir, "state.json");
  const old = JSON.parse(await readFile(file, "utf8")) as State;
  for (const o of Object.values(old.owners))
    for (const r of o.rooms)
      for (const e of r.executions) delete (e as Run).attachment_after_seq;
  await writeFile(file, JSON.stringify(old));
  const legacy = await harness(dir);
  await post(legacy, f.room, f.bot);
  expect((await claim(legacy, f.bot))!.attachment_after_seq).toBe("0");
});

test("Given 同一伙伴的两个分工步骤 When 前一步成功与同一步重试 Then 不跨步骤继承成功水位", async () => {
  const f = await fixture();
  const source = (
    await f.h.call(`/conversations/${f.room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text: "两步核对" }],
      mentions: [],
      deferExecution: true,
    })
  ).data.id;
  const created = await f.h.call(`/conversations/${f.room}/plans`, "POST", {
    operationId: randomUUID(),
    sourceMessageId: source,
    request: "两步核对",
    organizerId: f.bot,
    steps: [
      { botId: f.bot, task: "第一步" },
      { botId: f.bot, task: "第二步" },
    ],
  });
  expect(created.status).toBe(200);
  const plan = created.data as unknown as GroupPlan;
  await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
    operationId: randomUUID(),
    expectedRevision: plan.revision,
    action: "start",
  });
  const first = (await claim(f.h, f.bot))!;
  expect(first.plan_step).toBe(0);
  expect(first.attachment_after_seq).toBe("0");
  await finish(f.h, first, "complete", "one:a", {
    content: [{ type: "text", text: "第一步完成" }],
  });
  const note = await f.h.call(
    `/conversations/${f.room}/plans/${plan.id}/messages`,
    "POST",
    {
      operationId: randomUUID(),
      content: [{ type: "text", text: "补充条件" }],
    },
  );
  expect(note.status).toBe(200);
  const extra = (await claim(f.h, f.bot))!;
  expect(extra.plan_step).toBe(0);
  expect(extra.attachment_after_seq).toBe(first.context_seq);
  expect((await finish(f.h, extra, "fail")).status).toBe(200);
  const failed = (
    (await f.h.call(`/conversations/${f.room}/plans?ids=${plan.id}`))
      .data as unknown as GroupPlan[]
  )[0]!;
  expect(
    (
      await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
        operationId: randomUUID(),
        expectedRevision: failed.revision,
        action: "retry",
      })
    ).status,
  ).toBe(200);
  const retry = (await claim(f.h, f.bot))!;
  expect(retry.attachment_after_seq).toBe(first.context_seq);
  expect(
    (
      await finish(f.h, retry, "complete", "one:a", {
        content: [{ type: "text", text: "补充完成" }],
      })
    ).status,
  ).toBe(200);
  const fresh = (
    (await f.h.call(`/conversations/${f.room}/plans?ids=${plan.id}`))
      .data as unknown as GroupPlan[]
  )[0]!;
  await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
    operationId: randomUUID(),
    expectedRevision: fresh.revision,
    action: "continue",
  });
  const second = (await claim(f.h, f.bot))!;
  expect(second.plan_step).toBe(1);
  expect(second.attachment_after_seq).toBe("0");
});

test("Given 租约超时与已成功的旧领取回执 When 后续领取和回放 Then 超时不推进且旧快照不重算", async () => {
  const f = await fixture();
  await post(f.h, f.room, f.bot);
  const op = randomUUID();
  const first = (await claim(f.h, f.bot, "one:a", op))!;
  f.h.advance(61000);
  await post(f.h, f.room, f.bot);
  const next = (await claim(f.h, f.bot))!;
  expect(next.attachment_after_seq).toBe("0");
  expect((await finish(f.h, first)).status).toBe(409);
  expect((await finish(f.h, next)).status).toBe(200);
  await post(f.h, f.room, f.bot);
  expect((await claim(f.h, f.bot))!.attachment_after_seq).toBe(
    next.context_seq,
  );
  expect((await claim(f.h, f.bot, "one:a", op))!.attachment_after_seq).toBe(
    "0",
  );
});

test("Given 私聊执行 When 领取 Then 保持原私聊协议不写群附件水位", async () => {
  const h = await harness();
  const { room, bot } = await setup(h);
  await post(h, room, bot);
  const run = (await claim(h, bot))!;
  expect(run).not.toHaveProperty("attachment_after_seq");
  expect((await finish(h, run)).status).toBe(200);
  const state = JSON.parse(
    await readFile(path.join(h.root, "state.json"), "utf8"),
  ) as State;
  const stored = Object.values(state.owners)[0]!.rooms.find(
    (r) => r.id === room,
  )!.executions[0]!;
  stored.attachment_after_seq = "0";
  expect(() => validateState(state)).toThrow("INVALID_STORE");
});

test("Given 已落盘水位 When 数字格式或执行快照损坏 Then 拒绝启动而不清空历史", async () => {
  const f = await fixture();
  await post(f.h, f.room, f.bot);
  const run = (await claim(f.h, f.bot))!;
  await finish(f.h, run);
  const state = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  for (const invalid of [
    -1,
    "-1",
    "1.5",
    "NaN",
    "10000000000000000",
    (BigInt(run.context_seq) + 1n).toString(),
    null,
  ]) {
    const corrupt = structuredClone(state);
    const record = Object.values(corrupt.owners)[0]!.rooms.find(
      (r) => r.id === f.room,
    )!.executions[0]!;
    Object.assign(record, { attachment_after_seq: invalid });
    expect(() => validateState(corrupt)).toThrow("INVALID_STORE");
  }
  expect(() => validateState(state)).not.toThrow();
});
