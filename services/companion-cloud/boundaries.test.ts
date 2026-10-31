import { expect, test } from "vitest";
import { mkdtemp, readFile, writeFile, access, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";
import { harness, setup, cleanups } from "./testHarness.ts";
import { createCompanionCloud } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";

const identity: CloudPrincipal = {
  ownerId: "synthetic",
  region: "cn",
  deviceId: "a",
  sessionId: "session",
  expiresAt: Date.now() + 3600_000,
};
function gate() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  return {
    release,
    count: () => calls,
    authenticate: async () => {
      calls++;
      await waiting;
      return identity;
    },
  };
}
async function socket(url: string) {
  const ws = new WebSocket(url.replace("http", "ws") + "/v1/ws");
  ws.on("error", () => {});
  cleanups.push(async () => ws.terminate());
  await new Promise<void>((resolve) => ws.once("open", resolve));
  return ws;
}
async function closed(ws: WebSocket) {
  await expect.poll(() => ws.readyState).toBe(WebSocket.CLOSED);
}

test("Given 未鉴权连接占满预算 When 新连接或认证超时 Then 拒绝并回收", async () => {
  const h = await harness(undefined, {
    realtimeLimits: { connections: 1, authTimeoutMs: 200 },
  });
  const first = await socket(h.url);
  const second = new WebSocket(h.url.replace("http", "ws") + "/v1/ws");
  const status = await new Promise<number>((resolve) => {
    second.on("unexpected-response", (_req, res) => {
      resolve(res.statusCode!);
      res.resume();
      second.terminate();
    });
    second.on("error", () => {});
  });
  expect(status).toBe(503);
  await closed(first);
  const third = await socket(h.url);
  third.send(JSON.stringify({ type: "auth", token: "one:a" }));
  const ready = await new Promise<string>((resolve) =>
    third.once("message", (data) => resolve(JSON.parse(data.toString()).type)),
  );
  expect(ready).toBe("ready");
});

test.each([
  { pendingFrames: 2, pendingBytes: 65536 },
  { pendingFrames: 32, pendingBytes: 80 },
])(
  "Given 阻塞中的鉴权 When 帧数/字节数超限 %j Then 断开且晚到认证不写盘",
  async (limits) => {
    const auth = gate();
    const h = await harness(undefined, {
      authenticate: auth.authenticate,
      realtimeLimits: limits,
    });
    const ws = await socket(h.url);
    for (let i = 0; i < 4; i++)
      ws.send(JSON.stringify({ type: "auth", token: "synthetic-token" }));
    await closed(ws);
    auth.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(access(path.join(h.root, "state.json"))).rejects.toThrow();
  },
);

test("Given 已开始但尚未返回的认证 When 服务关闭 Then HTTP/WS 都不能写入", async () => {
  const auth = gate();
  const h = await harness(undefined, { authenticate: auth.authenticate });
  const request = h.call("/me");
  const ws = await socket(h.url);
  ws.send(JSON.stringify({ type: "auth", token: "synthetic" }));
  await expect.poll(auth.count).toBe(2);
  await h.service.close();
  auth.release();
  expect((await request).data.error.code).toBe("SERVICE_CLOSED");
  await closed(ws);
  await expect(access(path.join(h.root, "state.json"))).rejects.toThrow();
  await expect(access(path.join(h.root, ".writer.lock"))).rejects.toThrow();
});

test("Given 同 owner 连接已达上限 When 再认证或订阅别人的 scope Then 拒绝", async () => {
  const h = await harness(undefined, {
    realtimeLimits: { ownerConnections: 1 },
  });
  const own = await setup(h);
  const stranger = (await h.call("/me", "GET", undefined, undefined, "two:a"))
    .data.actor.id;
  const first = await socket(h.url);
  const events: Array<{ type: string; error?: { code: string } }> = [];
  first.on("message", (data) => events.push(JSON.parse(data.toString())));
  first.send(JSON.stringify({ type: "auth", token: "one:a" }));
  await expect
    .poll(() => events.some((event) => event.type === "ready"))
    .toBe(true);
  first.send(
    JSON.stringify({
      type: "subscribe",
      scope: `actor:${stranger}`,
      after: "0",
    }),
  );
  await expect
    .poll(() =>
      events.some(
        (event) =>
          event.type === "scope_error" &&
          event.error?.code === "PERMISSION_DENIED",
      ),
    )
    .toBe(true);
  const second = await socket(h.url);
  second.send(JSON.stringify({ type: "auth", token: "one:b" }));
  await closed(second);
  first.send(
    JSON.stringify({
      type: "subscribe",
      scope: `conversation:${own.room}`,
      after: "0",
    }),
  );
  await expect
    .poll(() => events.some((event) => event.type === "changes"))
    .toBe(true);
});

test.each([
  "{",
  JSON.stringify({ version: 1, owners: { bad: {} } }),
  JSON.stringify({ version: 2, owners: {} }),
])(
  "Given 损坏的存储 When 启动失败 Then 保留原文件并释放锁 %s",
  async (contents) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "olume-corrupt-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await writeFile(path.join(dir, "state.json"), contents);
    expect(() =>
      createCompanionCloud({
        dataDir: dir,
        region: "cn",
        authenticate: async () => identity,
      }),
    ).toThrow();
    expect(await readFile(path.join(dir, "state.json"), "utf8")).toBe(contents);
    await expect(access(path.join(dir, ".writer.lock"))).rejects.toThrow();
  },
);

test("Given 活跃写锁与已保存排队消息 When 并行启动或重启 Then 不双写且队列只领取一次", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  expect(() =>
    createCompanionCloud({
      dataDir: h.root,
      region: "cn",
      authenticate: async () => identity,
    }),
  ).toThrow();
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "queued",
    content: [{ type: "text", text: "重启后领取" }],
  });
  await h.close();
  const restart = await harness(h.root);
  const claims = await Promise.all(
    ["first", "second"].map((operationId) =>
      restart.call(
        "/executions/claim",
        "POST",
        { operationId, executorId: operationId, directRoomVersion: 1 },
        bot,
      ),
    ),
  );
  expect(
    claims.filter((result) => result.data.execution !== null),
  ).toHaveLength(1);
  await restart.close();
  const again = await harness(h.root);
  expect(
    (
      await again.call(
        "/executions/claim",
        "POST",
        { operationId: "third", executorId: "third", directRoomVersion: 1 },
        bot,
      )
    ).data.execution,
  ).toBeNull();
  again.advance(61000);
  expect(
    (
      await again.call(
        "/executions/claim",
        "POST",
        { operationId: "expired", executorId: "fourth", directRoomVersion: 1 },
        bot,
      )
    ).data.execution,
  ).toBeNull();
});

test("Given 空队列 When 周期性领取 Then 不膨胀持久回执；不完整资料不能接管", async () => {
  const h = await harness();
  const { bot } = await setup(h);
  const previous = await readFile(path.join(h.root, "state.json"), "utf8");
  for (let n = 0; n < 10; n++)
    await h.call(
      "/executions/claim",
      "POST",
      { operationId: `poll${n}`, executorId: "x", directRoomVersion: 1 },
      bot,
    );
  expect(await readFile(path.join(h.root, "state.json"), "utf8")).toBe(
    previous,
  );
  await h.call(
    "/preferences",
    "POST",
    {
      operationId: "partial",
      key: "companion.profile.v1",
      expectedRevision: 0,
      value: { name: "不完整" },
    },
    bot,
  );
  expect(
    (
      await h.call(
        `/actors/${bot}`,
        "PATCH",
        { homeDeviceId: "b", expectedHomeDeviceId: "a" },
        undefined,
        "one:b",
      )
    ).data.error.code,
  ).toBe("PROFILE_REQUIRED");
});

test("Given 超时认证仍在等待 When 断线后不断重新连接 Then 未完成认证预算不会释放", async () => {
  const auth = gate();
  const h = await harness(undefined, {
    authenticate: auth.authenticate,
    realtimeLimits: { authTimeoutMs: 100, authRequests: 1 },
  });
  const first = await socket(h.url);
  first.send(JSON.stringify({ type: "auth", token: "synthetic" }));
  await expect.poll(auth.count).toBe(1);
  await closed(first);
  const second = await socket(h.url);
  second.send(JSON.stringify({ type: "auth", token: "synthetic" }));
  await closed(second);
  expect(auth.count()).toBe(1);
  auth.release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await expect(access(path.join(h.root, "state.json"))).rejects.toThrow();
});

test("Given 游标已滑出回放窗口 When 订阅旧游标 Then RESET_REQUIRED 后从新游标继续", async () => {
  const h = await harness();
  const { human, room } = await setup(h);
  const cursor = (await h.call(`/conversations/${room}/snapshot`))
    .data as unknown as { cursor: string };
  for (let batch = 0; batch < 11; batch++) {
    const messages = Array.from({ length: 100 }, (_, index) => ({
      sourceId: `${batch}:${index}`,
      authorId: human,
      createdAt: new Date().toISOString(),
      content: [{ type: "text", text: "回放" }],
    }));
    expect(
      (
        await h.call(`/conversations/${room}/import`, "POST", {
          operationId: `batch${batch}`,
          messages,
        })
      ).status,
    ).toBe(200);
  }
  const ws = await socket(h.url);
  const events: Array<{
    type: string;
    cursor?: string;
    error?: { code: string; details: { head: string } };
    changes?: Array<{ type: string }>;
  }> = [];
  ws.on("message", (data) => events.push(JSON.parse(data.toString())));
  ws.send(JSON.stringify({ type: "auth", token: "one:a" }));
  await expect
    .poll(() => events.some((event) => event.type === "ready"))
    .toBe(true);
  const scope = `conversation:${room}`;
  ws.send(JSON.stringify({ type: "subscribe", scope, after: cursor.cursor }));
  await expect
    .poll(() => events.find((event) => event.error?.code === "RESET_REQUIRED"))
    .toBeDefined();
  const reset = events.find((event) => event.error?.code === "RESET_REQUIRED")!;
  ws.send(
    JSON.stringify({
      type: "subscribe",
      scope,
      after: reset.error!.details.head,
    }),
  );
  await expect
    .poll(() => events.some((event) => event.type === "changes"))
    .toBe(true);
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "after-reset",
    content: [{ type: "text", text: "继续" }],
  });
  await expect
    .poll(() =>
      events.some((event) =>
        event.changes?.some((change) => change.type === "message.created"),
      ),
    )
    .toBe(true);
});

test("Given 同设备重新登录为新会话 When 提交旧租约 Then 会话绑定拒绝完成", async () => {
  let sessionId = "first-session";
  const h = await harness(undefined, {
    authenticate: async () => ({ ...identity, sessionId }),
  });
  const { bot, room } = await setup(h);
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "input",
    content: [{ type: "text", text: "租约" }],
  });
  const execution = (
    await h.call(
      "/executions/claim",
      "POST",
      { operationId: "claim", executorId: "x", directRoomVersion: 1 },
      bot,
    )
  ).data.execution;
  sessionId = "new-session";
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${execution.id}`,
        "POST",
        {
          operationId: "finish",
          executorId: "x",
          epoch: execution.epoch,
          action: "complete",
        },
        bot,
      )
    ).data.error.code,
  ).toBe("STALE_EXECUTOR");
});

test("Given 请求读取期间身份变更 When 第二次认证返回其他 owner Then 不创建任何账号状态", async () => {
  let count = 0;
  const h = await harness(undefined, {
    authenticate: async () => ({
      ...identity,
      ownerId: ++count === 1 ? "first" : "second",
    }),
  });
  expect((await h.call("/me")).data.error.code).toBe("UNAUTHENTICATED");
  await expect(access(path.join(h.root, "state.json"))).rejects.toThrow();
});

test("Given 执行失败 When 提交公开错误标记或原始异常 Then 只持久化安全分类", async () => {
  const h = await harness();
  const { bot, room } = await setup(h);
  for (const [index, detail] of [
    "cindy-runtime-error:MODEL_UNAVAILABLE",
    "敏感原始异常",
  ].entries()) {
    await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: `input${index}`,
      content: [{ type: "text", text: "触发" }],
    });
    const e = (
      await h.call(
        "/executions/claim",
        "POST",
        { operationId: `claim${index}`, executorId: "x", directRoomVersion: 1 },
        bot,
      )
    ).data.execution;
    expect(
      (
        await h.call(
          `/conversations/${room}/executions/${e.id}`,
          "POST",
          {
            operationId: `failed${index}`,
            executorId: "x",
            epoch: e.epoch,
            action: "fail",
            detail,
          },
          bot,
        )
      ).status,
    ).toBe(200);
  }
  const failures = (await h.call(`/conversations/${room}/execution-failures`))
    .data as unknown as Array<{ failure_code: string; executorId?: string }>;
  expect(failures.map((row) => row.failure_code)).toEqual([
    "MODEL_UNAVAILABLE",
    "RUNTIME_ERROR",
  ]);
  expect(failures.every((row) => row.executorId === undefined)).toBe(true);
  // 幂等摘要可保存 payload hash，正文与结果不得回显/持久化原始异常。
  expect(await readFile(path.join(h.root, "state.json"), "utf8")).not.toContain(
    "敏感原始异常",
  );
});
