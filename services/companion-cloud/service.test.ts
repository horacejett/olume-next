import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateState, type State } from "./state.ts";
import WebSocket from "ws";
import { harness, setup, cleanups } from "./testHarness.ts";
interface SocketEvent {
  type: string;
  actorId?: string;
  changes?: Array<{ type: string }>;
}
test("Given 合成双 owner When 注册、幂等重试与越权读取 Then 资料/房间/身份隔离", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  expect(
    (
      await h.call("/actors", "POST", {
        operationId: "bot",
        kind: "bot",
        externalId: "local-bot",
        name: "合成伙伴",
      })
    ).data.id,
  ).toBe(bot);
  expect(
    (
      await h.call("/actors", "POST", {
        operationId: "bot",
        kind: "bot",
        externalId: "local-bot",
        name: "改名",
      })
    ).status,
  ).toBe(409);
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
    (await h.call("/preferences", "GET", undefined, bot, "two:a")).status,
  ).toBe(403);
  expect(
    (await h.call("/me", "GET", undefined, undefined, "global:a")).status,
  ).toBe(403);
  expect(
    (await h.call("/me", "GET", undefined, undefined, "unknown")).status,
  ).toBe(401);
});
test("Given 主力 a When b 写资料或比较错误切换 Then 拒绝；正确本设备接管隔离旧主力", async () => {
  const h = await harness();
  const { bot } = await setup(h);
  const body = {
    operationId: "p1",
    key: "companion.profile.v1",
    expectedRevision: 0,
    value: { name: "n", description: "", soul: "", systemPrompt: "", user: "" },
  };
  expect(
    (await h.call("/preferences", "POST", body, bot, "one:b")).status,
  ).toBe(403);
  expect((await h.call("/preferences", "POST", body, bot)).data.revision).toBe(
    1,
  );
  expect(
    (await h.call("/preferences", "POST", { ...body, operationId: "p2" }, bot))
      .data.error.code,
  ).toBe("REVISION_CONFLICT");
  expect(
    (
      await h.call(
        `/actors/${bot}`,
        "PATCH",
        { homeDeviceId: "b", expectedHomeDeviceId: null },
        undefined,
        "one:b",
      )
    ).data.error.code,
  ).toBe("HOME_DEVICE_CONFLICT");
  expect(
    (
      await h.call(
        `/actors/${bot}`,
        "PATCH",
        { homeDeviceId: "b", expectedHomeDeviceId: "a" },
        undefined,
        "one:b",
      )
    ).status,
  ).toBe(200);
  expect((await h.call("/preferences", "POST", body, bot)).status).toBe(403);
});
test("Given 镜像历史 When 重试、重新打开磁盘与分页 Then 无重复且时间和角色保留", async () => {
  const h = await harness();
  const { human, room } = await setup(h);
  const messages = Array.from({ length: 105 }, (_, i) => ({
    sourceId: `m${i}`,
    authorId: human,
    createdAt: new Date(100000 + i).toISOString(),
    content: [{ type: "text", text: `原文${i}` }],
  }));
  for (const batch of [messages.slice(0, 100), messages.slice(100)]) {
    const body = { operationId: batch[0]!.sourceId, messages: batch };
    expect(
      (await h.call(`/conversations/${room}/import`, "POST", body)).status,
    ).toBe(200);
    expect(
      (await h.call(`/conversations/${room}/import`, "POST", body)).status,
    ).toBe(200);
  }
  await h.close();
  const restarted = await harness(h.root);
  const first = (
    await restarted.call(`/conversations/${room}/messages?limit=100`)
  ).data;
  expect(first).toHaveLength(100);
  expect(first[0].content[0].text).toBe("原文104");
  expect(first[0].sourceId).toBeUndefined();
  const second = (
    await restarted.call(
      `/conversations/${room}/messages?before=${first[99].seq}`,
    )
  ).data;
  expect(second).toHaveLength(5);
});
test("直聊接受显式关闭分工，拒绝延期和非布尔值", async () => {
  const h = await harness();
  const { room } = await setup(h);
  const route = "/conversations/" + room + "/messages";
  const send = (deferExecution: unknown) => h.call(route, "POST", {
    operationId: randomUUID(), content: [{ type: "text", text: "请确认" }], deferExecution,
  });
  for (const value of [true, null, 0, "false"]) expect((await send(value)).status).toBe(501);
  expect((await send(false)).status).toBe(200);
  expect((await h.call(route)).data).toHaveLength(1);
});
test("Given 一对一排队 When 领取、续租、重复完成 Then 仅主力设备领取一次且完成不追加假回复", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  const body = {
    operationId: "send",
    content: [{ type: "text", text: "hello" }],
    mentions: [],
  };
  expect(
    (await h.call(`/conversations/${room}/messages`, "POST", body)).status,
  ).toBe(200);
  await h.call(`/conversations/${room}/messages`, "POST", body);
  const claim = {
    operationId: "claim",
    executorId: "install",
    directRoomVersion: 1,
    accessPolicyVersion: 1,
    planVersion: 1,
  };
  expect(
    (await h.call("/executions/claim", "POST", claim, bot, "one:b")).status,
  ).toBe(403);
  const e = (await h.call("/executions/claim", "POST", claim, bot)).data
    .execution;
  expect(e.status).toBe("running");
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        { ...claim, operationId: "claim2" },
        bot,
      )
    ).data.execution,
  ).toBeNull();
  const update = {
    operationId: "heartbeat",
    executorId: "install",
    epoch: e.epoch,
    action: "heartbeat",
  };
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        update,
        bot,
      )
    ).status,
  ).toBe(200);
  const terminal = {
    ...update,
    operationId: "complete",
    action: "complete",
    continueDiscussion: false,
  };
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        terminal,
        bot,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        terminal,
        bot,
      )
    ).status,
  ).toBe(200);
  expect((await h.call(`/conversations/${room}/messages`)).data).toHaveLength(
    1,
  );
});
test("Given 租约到期 When 旧执行器补交与重新领取 Then 不重放不确定的执行", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "send",
    content: [{ type: "text", text: "hello" }],
  });
  const claim = {
    operationId: "claim",
    executorId: "install",
    directRoomVersion: 1,
  };
  const e = (await h.call("/executions/claim", "POST", claim, bot)).data
    .execution;
  h.advance(61000);
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        {
          operationId: "late",
          executorId: "install",
          epoch: e.epoch,
          action: "complete",
        },
        bot,
      )
    ).data.error.code,
  ).toBe("STALE_EXECUTOR");
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        { ...claim, operationId: "retry" },
        bot,
      )
    ).data.execution,
  ).toBeNull();
});
test("Given WS 已认证 When 订阅/推送和会话撤销 Then 游标递增且撤销后断开", async () => {
  const h = await harness();
  const { human, room } = await setup(h);
  const ws = new WebSocket(h.url.replace("http", "ws") + "/v1/ws");
  cleanups.push(async () => {
    ws.terminate();
  });
  const events: SocketEvent[] = [];
  ws.on("message", (data) => events.push(JSON.parse(data.toString())));
  await new Promise<void>((resolve) => ws.once("open", resolve));
  ws.send(JSON.stringify({ type: "auth", token: "one:a" }));
  await expect
    .poll(() => events.find((e) => e.type === "ready")?.actorId)
    .toBe(human);
  ws.send(
    JSON.stringify({
      type: "subscribe",
      scope: `conversation:${room}`,
      after: "0",
    }),
  );
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "消息" }],
  });
  await expect
    .poll(() =>
      events.some((e) => e.changes?.some((c) => c.type === "message.created")),
    )
    .toBe(true);
  h.revoked.add("one:a");
  await expect
    .poll(() => ws.readyState, { timeout: 3000 })
    .toBe(WebSocket.CLOSED);
});

test("Given 同主力确认与停止 When 租约仍在运行 Then 确认不撤租，停止拒绝晚到完成", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "send",
    content: [{ type: "text", text: "任务" }],
  });
  const e = (
    await h.call(
      "/executions/claim",
      "POST",
      { operationId: "claim", executorId: "x", directRoomVersion: 1 },
      bot,
    )
  ).data.execution;
  await h.call(`/actors/${bot}`, "PATCH", {
    homeDeviceId: "a",
    expectedHomeDeviceId: "a",
  });
  const update = {
    operationId: "hb",
    executorId: "x",
    epoch: e.epoch,
    action: "heartbeat",
  };
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        update,
        bot,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}/control`,
        "POST",
        { operationId: "stop", action: "stop" },
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        { ...update, operationId: "finish", action: "complete" },
        bot,
      )
    ).status,
  ).toBe(409);
});

test("Given 未配置媒体或未知房间类型 When 请求 Then 明确拒绝且不写入消息", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  expect(
    (
      await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: "media",
        content: [{ type: "media", mediaId: "../../secret" }],
      })
    ).status,
  ).toBe(501);
  expect((await h.call(`/conversations/${room}/messages`)).data).toHaveLength(
    0,
  );
  expect(
    (
      await h.call("/conversations", "POST", {
        operationId: "group",
        kind: "channel",
        name: "群",
        participants: [bot],
      })
    ).status,
  ).toBe(501);
  expect(
    (
      await h.call(`/conversations/${room}/media`, "POST", {
        name: "../../secret",
      })
    ).status,
  ).toBe(501);
});

test("直聊已读只在本账户设备间前进，旧进度、其他账号和 BOT 不能改写", async () => {
  const h = await harness();
  const { human, bot, room } = await setup(h);
  const route = "/conversations/" + room;
  const send = async () => (await h.call(route + "/messages", "POST", {
    operationId: randomUUID(), content: [{ type: "text", text: "请确认" }],
  })).data as unknown as { seq: string };
  const first = await send(), last = await send();
  const changes = "/changes?scope=actor:" + human;
  const { cursor } = (await h.call(changes + "&after=0")).data as unknown as { cursor: string };
  const mark = (readSeq: string, token = "one:a", actor?: string, extra?: object) =>
    h.call(route + "/read", "POST", { operationId: randomUUID(), readSeq, ...extra }, actor, token);
  expect((await mark(last.seq, "two:a")).status).toBe(404);
  expect((await mark(last.seq, "one:a", bot)).status).toBe(403);
  expect((await mark(last.seq, "one:a", undefined, { notificationMode: "none" })).status).toBe(501);
  expect((await mark(cursor)).status).toBe(400);
  expect((await mark("0")).data).toEqual({ readSeq: "0" });
  expect((await mark(last.seq, "one:b")).data).toEqual({ readSeq: last.seq });
  expect((await mark(first.seq)).data).toEqual({ readSeq: last.seq });
  expect((await h.call(changes + "&after=" + cursor)).data).toMatchObject({
    changes: [{ type: "read.changed", entityId: room, data: { conversationId: room } }],
  });
  expect((await h.call(route + "/snapshot", "GET", undefined, bot)).data).toMatchObject({ reads: [] });
  await h.close();
  const resumed = await harness(h.root);
  const snapshot = (await resumed.call(route + "/snapshot")).data;
  expect(snapshot).toMatchObject({ reads: [{ thread_key: "main", read_seq: last.seq }] });
  expect(snapshot).not.toHaveProperty("room.ownerReadSeq");
  const saved = JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;
  const direct = Object.values(saved.owners).flatMap(o => o.rooms).find(r => r.id === room)!;
  Object.assign(direct, { ownerReadSeq: cursor });
  expect(() => validateState(saved)).toThrow("INVALID_STORE");
  Reflect.deleteProperty(direct, "ownerReadSeq");
  expect(() => validateState(saved)).not.toThrow();
});
