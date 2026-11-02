import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import type { State } from "./state.ts";
import WebSocket from "ws";
import { harness, setup, cleanups } from "./testHarness.ts";
type Harness = Awaited<ReturnType<typeof harness>>;
interface Run {
  id: string;
  epoch: number;
  context_seq: string;
  bot_id: string;
  source_message_id: string;
  status: string;
}
async function group(h: Harness, count = 2) {
  const first = await setup(h);
  const bots = [first.bot];
  for (let i = 1; i < count; i++) {
    const bot = (
      await h.call("/actors", "POST", {
        operationId: `bot-${i}`,
        kind: "bot",
        externalId: `bot-${i}`,
        name: `伙伴${i}`,
      })
    ).data.id;
    expect(
      (
        await h.call(`/actors/${bot}`, "PATCH", {
          homeDeviceId: "a",
          expectedHomeDeviceId: null,
        })
      ).status,
    ).toBe(200);
    bots.push(bot);
  }
  const room = await h.call("/conversations", "POST", {
    operationId: "group",
    kind: "group",
    name: "合成群聊",
    participants: bots,
  });
  expect(room.status).toBe(200);
  return { ...first, direct: first.room, room: room.data.id, bots };
}
async function send(
  h: Harness,
  room: string,
  extra: Record<string, unknown> = {},
) {
  const response = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "问题" }],
    mentions: [],
    ...extra,
  });
  expect(response.status).toBe(200);
  return response.data as unknown as { id: string; seq: string };
}
async function claim(
  h: Harness,
  bot: string,
  operationId: string = randomUUID(),
) {
  const response = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId,
      executorId: "worker",
      accessPolicyVersion: 1,
      planVersion: 1,
      directRoomVersion: 1,
    },
    bot,
  );
  expect(response.status).toBe(200);
  return response.data.execution as unknown as Run | null;
}
function finish(
  h: Harness,
  room: string,
  run: Run,
  extra: Record<string, unknown> = {},
) {
  return h.call(
    `/conversations/${room}/executions/${run.id}`,
    "POST",
    {
      operationId: `done:${run.id}:${run.epoch}`,
      executorId: "worker",
      epoch: run.epoch,
      action: "complete",
      ...extra,
    },
    run.bot_id,
  );
}
async function messages(h: Harness, room: string) {
  return (await h.call(`/conversations/${room}/messages`))
    .data as unknown as Array<{
    id: string;
    seq: string;
    authorId: string;
    content: Array<{ text: string }>;
  }>;
}

test("Given 群与单聊 When 创建、修订、只读和重启 Then 原入口持久化且原单聊兼容", async () => {
  const h = await harness();
  const { room, direct, bots, human } = await group(h);
  const snapshot = (await h.call(`/conversations/${room}/snapshot`))
    .data as unknown as {
    room: { kind: string; revision: number };
    members: Array<{ id: string }>;
  };
  expect(snapshot.room.kind).toBe("group");
  expect(snapshot.members.map((m) => m.id)).toEqual([human, ...bots]);
  const update = {
    operationId: "settings",
    expectedRevision: 1,
    name: "新的群名",
    description: "背景",
    topic: "",
    responseMode: "mentioned",
    speakingMode: "sequential",
    organizerId: bots[1],
  };
  expect((await h.call(`/conversations/${room}`, "PATCH", update)).status).toBe(
    200,
  );
  expect((await h.call(`/conversations/${room}`, "PATCH", update)).status).toBe(
    200,
  );
  expect(
    (
      await h.call(`/conversations/${room}`, "PATCH", {
        ...update,
        operationId: "stale",
      })
    ).status,
  ).toBe(409);
  expect((await h.call(`/conversations/${direct}/snapshot`)).status).toBe(200);
  await h.close();
  const restored = await harness(h.root);
  expect(
    (await restored.call(`/conversations/${room}/snapshot`)).data,
  ).toMatchObject({
    room: { name: "新的群名", description: "背景", revision: 2 },
  });
  expect(
    (await restored.call(`/conversations/${direct}/snapshot`)).status,
  ).toBe(200);
});

test("Given 自动首圈 When 两位伙伴领取并交付 Then 共同上下文、独立回复且终态幂等", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  const source = await send(h, room, { operationId: "question" });
  const first = (await claim(h, bots[0]!))!;
  const second = (await claim(h, bots[1]!))!;
  expect(first.context_seq).toBe(second.context_seq);
  const reply = {
    content: [{ type: "text", text: "回答一" }],
    continueDiscussion: false,
  };
  expect((await finish(h, room, first, reply)).status).toBe(200);
  expect((await finish(h, room, first, reply)).status).toBe(200);
  expect((await finish(h, room, second)).status).toBe(200);
  expect(await messages(h, room)).toHaveLength(2);
  expect((await messages(h, room))[1]!.id).toBe(source.id);
  expect(await claim(h, bots[0]!)).toBeNull();
});

test("Given 定向顺序 When 后位抢领、前位失败和顺序回复 Then 后位等候且读取已发布上下文", async () => {
  const h = await harness();
  const { room, bots } = await group(h, 3);
  await send(h, room, { mentions: [bots[2], bots[0], bots[1]] });
  expect(await claim(h, bots[0]!)).toBeNull();
  const first = (await claim(h, bots[2]!))!;
  expect(
    (
      await finish(h, room, first, {
        content: [{ type: "text", text: "先发言" }],
      })
    ).status,
  ).toBe(200);
  const second = (await claim(h, bots[0]!))!;
  expect(BigInt(second.context_seq)).toBeGreaterThan(BigInt(first.context_seq));
  expect(
    (
      await finish(h, room, second, {
        action: "fail",
        detail: "cindy-runtime-error:MODEL_UNAVAILABLE",
      })
    ).status,
  ).toBe(200);
  expect(await claim(h, bots[1]!)).not.toBeNull();
});

test("Given 多伙伴自动续圈 When 达到回复额度 Then 最多三圈十条且 NO_REPLY 不计回复", async () => {
  const h = await harness();
  const { room, bots } = await group(h, 6);
  await send(h, room);
  let replies = 0;
  for (let sweep = 0; sweep < 8; sweep++)
    for (const bot of bots) {
      const run = await claim(h, bot);
      if (!run) continue;
      expect(
        (
          await finish(h, room, run, {
            content: [{ type: "text", text: `回答${++replies}` }],
            continueDiscussion: true,
          })
        ).status,
      ).toBe(200);
    }
  expect(replies).toBe(10);
  expect(await messages(h, room)).toHaveLength(11);
  await h.close();
  const again = await harness(h.root);
  for (const bot of bots) expect(await claim(again, bot)).toBeNull();
});

test("Given 主群排队、停止和移除成员 When 新消息与旧执行交付 Then 不丢运行任务且明确撤权仍拒绝交付", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  await send(h, room);
  const old = (await claim(h, bots[0]!))!;
  await send(h, room);
  expect(await claim(h, bots[0]!)).toBeNull();
  expect(
    (
      await finish(h, room, old, {
        content: [{ type: "text", text: "已运行任务正常完成" }],
      })
    ).status,
  ).toBe(200);
  const next = (await claim(h, bots[0]!))!;
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: "remove",
        actorId: bots[0],
        action: "remove",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await finish(h, room, next, {
        content: [{ type: "text", text: "仍不应出现" }],
      })
    ).status,
  ).toBe(403);
  expect(
    (await h.call(`/conversations/${room}/snapshot`, "GET", undefined, bots[0]))
      .status,
  ).toBe(403);
  const other = (await claim(h, bots[1]!))!;
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${other.id}/control`,
        "POST",
        { operationId: "stop", action: "stop" },
      )
    ).status,
  ).toBe(200);
  expect((await finish(h, room, other)).status).toBe(409);
  expect(await messages(h, room)).toHaveLength(3);
});

test("Given owner 边界、撤销与成员角色 When 管理或读取 Then 不越权且拒绝不改变群", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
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
        `/conversations/${room}`,
        "PATCH",
        { operationId: "denied", expectedRevision: 1, name: "覆盖" },
        bots[0],
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: "role",
        actorId: bots[0],
        action: "role",
        role: "admin",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}`,
        "PATCH",
        {
          operationId: "allowed",
          expectedRevision: 2,
          description: "管理员修改",
        },
        bots[0],
      )
    ).status,
  ).toBe(200);
  h.revoked.add("one:a");
  expect((await h.call(`/conversations/${room}/snapshot`)).status).toBe(401);
  h.revoked.clear();
  expect((await h.call(`/conversations/${room}/snapshot`)).data).toMatchObject({
    room: { description: "管理员修改" },
  });
});

test("Given 延后派发和超时租约 When 继续或恢复 Then 源消息保留且不自动重跑失败者", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  const source = await send(h, room, { deferExecution: true });
  expect(await claim(h, bots[0]!)).toBeNull();
  expect(
    (
      await h.call(
        `/conversations/${room}/messages/${source.id}/continue`,
        "POST",
        { operationId: "continue" },
      )
    ).status,
  ).toBe(200);
  const first = (await claim(h, bots[0]!))!;
  h.advance(61000);
  const second = (await claim(h, bots[1]!))!;
  expect(second).not.toBeNull();
  expect((await finish(h, room, first)).status).toBe(409);
  expect((await finish(h, room, second)).status).toBe(200);
  expect(await claim(h, bots[0]!)).toBeNull();
  expect(
    (await h.call(`/conversations/${room}/execution-failures`)).data,
  ).toMatchObject([{ id: first.id, failure_code: "RUNTIME_TIMEOUT" }]);
});

test("Given 管理权限已降级 When 重放旧成功请求 Then 仍需当前角色且不恢复旧授权", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: "promote",
    actorId: bots[0],
    action: "role",
    role: "admin",
  });
  const update = {
    operationId: "old-admin",
    expectedRevision: 2,
    description: "曾有权限",
  };
  expect(
    (await h.call(`/conversations/${room}`, "PATCH", update, bots[0])).status,
  ).toBe(200);
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: "demote",
    actorId: bots[0],
    action: "role",
    role: "member",
  });
  expect(
    (await h.call(`/conversations/${room}`, "PATCH", update, bots[0])).status,
  ).toBe(403);
  await send(h, room);
  expect(await claim(h, bots[0]!, "claimed")).not.toBeNull();
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: "remove",
    actorId: bots[0],
    action: "remove",
  });
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        {
          operationId: "claimed",
          executorId: "worker",
          accessPolicyVersion: 1,
          planVersion: 1,
          directRoomVersion: 1,
        },
        bots[0],
      )
    ).status,
  ).toBe(403);
});

test("Given 只点名真人或空闲群 When 持续领取 Then 不扩大接收人且不消耗持久化配额", async () => {
  const h = await harness();
  const { room, bots, human } = await group(h);
  await send(h, room, { mentions: [human] });
  const filename = path.join(h.root, "state.json");
  const before = await readFile(filename, "utf8");
  const modified = (await stat(filename)).mtimeMs;
  for (let i = 0; i < 12; i++)
    for (const bot of bots) expect(await claim(h, bot)).toBeNull();
  expect(await readFile(filename, "utf8")).toBe(before);
  expect((await stat(filename)).mtimeMs).toBe(modified);
});

test.each([false, true])("Given 单发言=%s 的延期请求 When 取消后重启超时领取 Then 不复活且归档保留已读", async (groupSingleSpeaker) => {
  const h = await harness(undefined, { groupSingleSpeaker });
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupCancelPlanning: 1 } });
  const { room, bots } = await group(h);
  const cancelled = await send(h, room, { deferExecution: true });
  expect((await h.call(
    `/conversations/${room}/messages/${cancelled.id}/cancel-planning`,
    "POST",
    { operationId: "cancel" },
    bots[0],
  )).status).toBe(403);
  expect((await h.call(
    `/conversations/${room}/messages/${cancelled.id}/cancel-planning`,
    "POST",
    { operationId: "cancel" },
  )).status).toBe(200);
  await h.close();
  const restored = await harness(h.root, { groupSingleSpeaker });
  restored.advance(121000);
  expect(await claim(restored, bots[0]!)).toBeNull();
  const deferred = await send(restored, room, { deferExecution: true });
  restored.advance(121000);
  const run = (await claim(restored, bots[0]!))!;
  expect(run.source_message_id).toBe(deferred.id);
  expect(
    (
      await restored.call(`/conversations/${room}`, "PATCH", {
        operationId: "archive",
        expectedRevision: 1,
        archived: true,
      })
    ).status,
  ).toBe(200);
  expect((await finish(restored, room, run)).status).toBe(409);
  expect(
    (
      await restored.call(`/conversations/${room}/messages`, "POST", {
        operationId: "blocked",
        content: [{ type: "text", text: "不能发送" }],
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await restored.call(`/conversations/${room}/read`, "POST", {
        operationId: "read",
        readSeq: deferred.seq,
      })
    ).status,
  ).toBe(200);
  expect(
    (await restored.call(`/conversations/${room}/snapshot`)).data,
  ).toMatchObject({ reads: [{ thread_key: "main", read_seq: deferred.seq }] });
  expect(
    (
      await restored.call(`/conversations/${room}`, "PATCH", {
        operationId: "restore",
        expectedRevision: 2,
        archived: false,
      })
    ).status,
  ).toBe(200);
  await send(restored, room);
  expect(await claim(restored, bots[0]!)).not.toBeNull();
});

test("Given 单伙伴、三圈与整圈静默 When 完成回复 Then 续圈边界与手动继续遵守原预算", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  const source = await send(h, room);
  let replies = 0;
  for (let sweep = 0; sweep < 8; sweep++)
    for (const bot of bots) {
      const run = await claim(h, bot);
      if (run) {
        replies++;
        expect(
          (
            await finish(h, room, run, {
              content: [{ type: "text", text: "继续" }],
              continueDiscussion: true,
            })
          ).status,
        ).toBe(200);
      }
    }
  expect(replies).toBe(6);
  expect(
    (
      await h.call(
        `/conversations/${room}/messages/${source.id}/continue`,
        "POST",
        { operationId: "again" },
      )
    ).status,
  ).toBe(200);
  expect(await claim(h, bots[1]!)).toBeNull();
  for (const bot of bots) {
    const run = (await claim(h, bot))!;
    expect(
      (await finish(h, room, run, { continueDiscussion: true })).status,
    ).toBe(200);
  }
  for (const bot of bots) expect(await claim(h, bot)).toBeNull();
  await send(h, room, { mentions: [bots[1]] });
  const solo = (await claim(h, bots[1]!))!;
  expect(
    (
      await finish(h, room, solo, {
        content: [{ type: "text", text: "一人一圈" }],
        continueDiscussion: true,
      })
    ).status,
  ).toBe(200);
  expect(await claim(h, bots[1]!)).toBeNull();
});

test("Given 已领执行的伙伴停用 When 旧交付与重新读取 Then 执行撤回而历史保留", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
  await send(h, room);
  const run = (await claim(h, bots[0]!))!;
  expect(
    (await h.call(`/actors/${bots[0]}`, "PATCH", { disabled: true })).status,
  ).toBe(200);
  expect((await finish(h, room, run)).status).toBe(403);
  expect((await h.call(`/conversations/${room}/snapshot`)).status).toBe(200);
  expect((await h.call(`/conversations/${room}/executions`)).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: run.id, status: "cancelled" }),
    ]),
  );
});

test("Given 损坏的群成员快照 When 重启 Then 拒绝加载且不覆盖原文件", async () => {
  const h = await harness();
  await group(h);
  await h.close();
  const filename = path.join(h.root, "state.json");
  const state = JSON.parse(await readFile(filename, "utf8")) as State;
  const r = Object.values(state.owners)[0]!.rooms.find(
    (r) => r.kind === "group",
  )!;
  if (r.kind !== "group") throw Error("缺少群");
  r.members[0]!.state = "removed";
  const bytes = JSON.stringify(state);
  await writeFile(filename, bytes);
  await expect(harness(h.root)).rejects.toThrow("INVALID_STORE");
  expect(await readFile(filename, "utf8")).toBe(bytes);
});

test("Given 群 WS 订阅 When 跨 owner 订阅或原会话撤销 Then 拒绝越权并终止旧推送", async () => {
  const h = await harness();
  const { room } = await group(h);
  interface Event {
    type: string;
    error?: { code: string };
    changes?: Array<{ type: string }>;
  }
  async function connect(token: string) {
    const socket = new WebSocket(h.url.replace("http", "ws") + "/v1/ws");
    cleanups.push(async () => {
      socket.terminate();
    });
    const events: Event[] = [];
    socket.on("message", (data) =>
      events.push(JSON.parse(data.toString()) as Event),
    );
    await new Promise<void>((resolve) => socket.once("open", resolve));
    socket.send(JSON.stringify({ type: "auth", token }));
    await expect.poll(() => events.some((e) => e.type === "ready")).toBe(true);
    socket.send(
      JSON.stringify({
        type: "subscribe",
        scope: `conversation:${room}`,
        after: "0",
      }),
    );
    return { socket, events };
  }
  const outsider = await connect("two:a");
  await expect
    .poll(
      () => outsider.events.find((e) => e.type === "scope_error")?.error?.code,
    )
    .toBe("PERMISSION_DENIED");
  const owner = await connect("one:a");
  await send(h, room);
  await expect
    .poll(() =>
      owner.events.some((e) =>
        e.changes?.some((c) => c.type === "message.created"),
      ),
    )
    .toBe(true);
  expect(outsider.events.some((e) => e.changes?.length)).toBe(false);
  h.revoked.add("one:a");
  await expect
    .poll(() => owner.socket.readyState, { timeout: 3000 })
    .toBe(WebSocket.CLOSED);
});

test("Given 当前管理员与成员生命周期 When 归档、封禁、解禁和退出 Then 角色与成员状态及时复核", async () => {
  const h = await harness();
  const { room, bots, human } = await group(h);
  const member = (
    action: string,
    actorId: string,
    extra: Record<string, unknown> = {},
    acting?: string,
  ) =>
    h.call(
      `/conversations/${room}/members`,
      "POST",
      { operationId: randomUUID(), action, actorId, ...extra },
      acting,
    );
  expect((await member("leave", human)).status).toBe(403);
  expect((await member("role", bots[0]!, { role: "admin" })).status).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}`,
        "PATCH",
        { operationId: "archive-admin", expectedRevision: 2, archived: true },
        bots[0],
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}`,
        "PATCH",
        {
          operationId: "unarchive-admin",
          expectedRevision: 3,
          archived: false,
        },
        bots[0],
      )
    ).status,
  ).toBe(200);
  expect((await member("ban", bots[1]!, {}, bots[0])).status).toBe(200);
  expect((await member("invite", bots[1]!)).status).toBe(403);
  expect((await member("unban", bots[1]!)).status).toBe(200);
  expect((await member("invite", bots[1]!)).status).toBe(200);
  expect((await member("leave", bots[1]!, {}, bots[1])).status).toBe(200);
  expect(
    (await h.call(`/conversations/${room}/snapshot`, "GET", undefined, bots[1]))
      .status,
  ).toBe(403);
});

test("Given 两位伙伴已领首圈 When 主力换机结束末位旧执行 Then 下一圈可领取且旧主力不能交付", async () => {
  const h = await harness();
  const { room, bots } = await group(h);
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
        bots[1],
      )
    ).status,
  ).toBe(200);
  await send(h, room);
  const first = (await claim(h, bots[0]!))!;
  const old = (await claim(h, bots[1]!))!;
  expect(
    (
      await finish(h, room, first, {
        content: [{ type: "text", text: "继续讨论" }],
        continueDiscussion: true,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/actors/${bots[1]}`,
        "PATCH",
        { homeDeviceId: "b", expectedHomeDeviceId: "a" },
        undefined,
        "one:b",
      )
    ).status,
  ).toBe(200);
  expect((await finish(h, room, old)).status).toBe(403);
  const next = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: "new-home",
      executorId: "worker-b",
      accessPolicyVersion: 1,
      planVersion: 1,
    },
    bots[1],
    "one:b",
  );
  expect(next.status).toBe(200);
  expect(next.data.execution).not.toBeNull();
  expect(next.data.execution.id).not.toBe(old.id);
});
