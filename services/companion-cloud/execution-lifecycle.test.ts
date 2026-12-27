import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { harness, setup } from "./testHarness.ts";
import type { Execution } from "./state.ts";

type Harness = Awaited<ReturnType<typeof harness>>;
async function send(h: Harness, room: string) {
  const result = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "合成请求" }],
  });
  expect(result.status).toBe(200);
  return result.data.id;
}
async function claim(
  h: Harness,
  bot: string,
  extra: Record<string, unknown> = {},
) {
  const result = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      executorId: "executor",
      accessPolicyVersion: 1,
      directRoomVersion: 1,
      planVersion: 1,
      ...extra,
    },
    bot,
  );
  expect(result.status).toBe(200);
  return result.data.execution as unknown as Execution | null;
}
async function update(
  h: Harness,
  run: Execution,
  action: string,
  operationId = `${run.id}:${action}`,
) {
  return h.call(
    `/conversations/${run.conversation_id}/executions/${run.id}`,
    "POST",
    { operationId, executorId: "executor", epoch: run.epoch, action },
    run.bot_id,
  );
}
async function stop(h: Harness, run: Execution) {
  return h.call(
    `/conversations/${run.conversation_id}/executions/${run.id}/control`,
    "POST",
    { operationId: `stop:${run.id}`, action: "stop" },
  );
}
async function executions(h: Harness, room: string) {
  return (await h.call(`/conversations/${room}/executions`))
    .data as unknown as Array<Execution & { output_message_id: string | null }>;
}

test("Given 跨房间请求与旧房间新消息 When 原领取轮询 Then 按执行创建时间选最老而非房间创建顺序", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  const group = (
    await h.call("/conversations", "POST", {
      operationId: "group",
      kind: "group",
      name: "另一会话",
      participants: [bot],
    })
  ).data.id;
  const earlier = await send(h, group);
  h.advance(1000);
  await send(h, room);
  expect((await claim(h, bot))?.source_message_id).toBe(earlier);
});

test.each(["direct", "group"])(
  "Given %s 执行正在运行 When 跨设备停止、重启及取消回执重放 Then 停止握手不会交付回复或重启模型",
  async (kind) => {
    const h = await harness();
    const { bot, room: direct } = await setup(h);
    const room =
      kind === "direct"
        ? direct
        : (
            await h.call("/conversations", "POST", {
              operationId: "group",
              kind: "group",
              name: "取消群",
              participants: [bot],
            })
          ).data.id;
    await send(h, room);
    const run = (await claim(h, bot))!;
    expect((await stop(h, run)).status).toBe(200);
    expect((await executions(h, room))[0]!.status).toBe("stopping");
    expect((await update(h, run, "heartbeat")).data.error.code).toBe(
      "STOP_REQUESTED",
    );
    expect((await update(h, run, "complete")).data.error.code).toBe(
      "STOP_REQUESTED",
    );
    expect(await claim(h, bot)).toBeNull();
    await h.close();
    const restored = await harness(h.root);
    expect((await executions(restored, room))[0]!.status).toBe("stopping");
    expect((await update(restored, run, "cancel")).status).toBe(200);
    expect((await update(restored, run, "cancel")).status).toBe(200);
    expect((await executions(restored, room))[0]!.status).toBe("cancelled");
    expect(
      (await restored.call(`/conversations/${room}/messages`)).data,
    ).toHaveLength(1);
    expect((await update(restored, run, "complete", "late")).status).toBe(409);
  },
);

test("Given 停止后执行器失联 When 租约过期 Then 取消终态清理并释放后续请求", async () => {
  const h = await harness();
  const { room, bot } = await setup(h);
  await send(h, room);
  const run = (await claim(h, bot))!;
  await stop(h, run);
  h.advance(61000);
  const next = await send(h, room);
  expect((await claim(h, bot))?.source_message_id).toBe(next);
  expect((await executions(h, room)).find((e) => e.id === run.id)?.status).toBe(
    "cancelled",
  );
  expect((await update(h, run, "cancel")).status).toBe(409);
});

test("Given 原单聊及群交付合同 When 完成与重放 Then succeeded与输出消息引用一致", async () => {
  const h = await harness();
  const { room, bot } = await setup(h);
  await send(h, room);
  const direct = (await claim(h, bot))!;
  expect((await update(h, direct, "complete")).data).toMatchObject({
    status: "succeeded",
  });
  expect((await executions(h, room))[0]).toMatchObject({
    status: "succeeded",
    output_message_id: null,
  });
  const group = (
    await h.call("/conversations", "POST", {
      operationId: "group",
      kind: "group",
      name: "交付群",
      participants: [bot],
    })
  ).data.id;
  await send(h, group);
  const run = (await claim(h, bot))!;
  const body = {
    operationId: "reply",
    executorId: "executor",
    epoch: run.epoch,
    action: "complete",
    content: [{ type: "text", text: "唯一成果" }],
  };
  expect(
    (
      await h.call(
        `/conversations/${group}/executions/${run.id}`,
        "POST",
        body,
        bot,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${group}/executions/${run.id}`,
        "POST",
        body,
        bot,
      )
    ).status,
  ).toBe(200);
  const finished = (await executions(h, group))[0]!;
  expect(finished.status).toBe("succeeded");
  expect(
    (
      await h.call(
        `/conversations/${group}/messages/${finished.output_message_id}`,
      )
    ).data,
  ).toMatchObject({ content: [{ type: "text", text: "唯一成果" }] });
});

test("Given 原主力停用合同与未结束投递 When 携带home CAS停用 Then 拒绝非主力并取消运行和排队状态", async () => {
  const h = await harness(undefined, { canUseHomeDevice: async () => true });
  const { room, bot } = await setup(h);
  await send(h, room);
  const run = (await claim(h, bot))!;
  await stop(h, run);
  await send(h, room);
  const retire = {
    disabled: true,
    homeDeviceId: "a",
    expectedHomeDeviceId: "a",
  };
  expect(
    (await h.call(`/actors/${bot}`, "PATCH", retire, undefined, "one:b")).data
      .error.code,
  ).toBe("NOT_HOME");
  expect(
    (
      await h.call(`/actors/${bot}`, "PATCH", {
        ...retire,
        expectedHomeDeviceId: "b",
      })
    ).data.error.code,
  ).toBe("HOME_DEVICE_CONFLICT");
  expect((await h.call(`/actors/${bot}`, "PATCH", retire)).status).toBe(200);
  expect((await executions(h, room)).map((run) => run.status)).toEqual([
    "cancelled",
    "cancelled",
  ]);
  expect((await update(h, run, "cancel")).status).toBe(403);
});

test.each(["queued", "running"])(
  "群聊 %s 的停止代次匹配下一次领取，过期停止不修改队列，重放只确认原操作",
  async (status) => {
    const h = await harness();
    const { bot } = await setup(h);
    const room = (await h.call("/conversations", "POST", {
      operationId: randomUUID(), kind: "group", participants: [bot], name: "设备停止",
    })).data.id;
    await send(h, room);
    const [work] = await executions(h, room);
    const runEpoch = work!.epoch + 1;
    if (status === "running") expect((await claim(h, bot))?.epoch).toBe(runEpoch);
    const route = `/conversations/${room}/executions/${work!.id}/control?runEpoch=`;
    const stopRun = (value: string | number, operationId = randomUUID()) =>
      h.call(route + value, "POST", { operationId, action: "stop" });
    for (const value of ["", "1.0", "1&runEpoch=1", "1e0", "-1"])
      expect((await stopRun(value)).status).toBe(400);
    const stale = await stopRun(runEpoch + 1);
    expect(stale.status).toBe(409);
    expect(stale.data.error.code).toBe("STALE_EXECUTION");
    expect((await executions(h, room))[0]!.status).toBe(status);
    const op = randomUUID();
    const first = await stopRun(runEpoch, op);
    expect(first.status).toBe(200);
    expect(await stopRun(runEpoch, op)).toEqual(first);
    expect((await stopRun(runEpoch + 1, op)).data.error.code).toBe("OPERATION_CONFLICT");
    expect((await executions(h, room))[0]!.status).toBe(status === "queued" ? "cancelled" : "stopping");
  },
);
