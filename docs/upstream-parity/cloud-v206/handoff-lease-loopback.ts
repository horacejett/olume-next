// 由 automation.mjs 放入 v206 源码副本。复用原版协议、发送器、接收器和回执簿。
// 本地替身只提供合成登录、权限开关、可见的普通会话和队列落点。
import { expect, onTestFinished, test, vi } from "vitest";
import WebSocket from "ws";
import { sharedTaskFixture } from "../../../../../services/device-link/shared-task/fixture.ts";
import {
  computeAllowlistHash,
  DeviceLinkClient,
  DL_SESSION_HANDOFF_CHANNEL as channel,
  REMOTE_INVOKE_ALLOWLIST,
  type InvokePayload,
  type InvokeResultPayload,
} from "@cindy/device-link";
import { runDeviceLinkInvokeContext } from "./src/main/device-link/invoke-context.js";
import {
  assertRemoteBotInvocationAllowed,
  setRemoteBotSessionLookup,
} from "./src/main/device-link/remoteBotSessionBoundary.js";
import type { IpcHandler } from "./src/main/maker-ipc/ipcHandlerRegistry.js";
import {
  registerSessionHandoffHandlers,
  type SessionHandoffSendParams,
} from "./src/main/maker-ipc/sessionHandoffCore.js";
import {
  assertRemoteTaskActionReceiptCurrent,
  releaseRemoteTaskActionReceipt,
  renewTaskActionLeases,
  setTaskActionLeaseTransport,
} from "./src/main/maker-ipc/remoteTaskActionReceipt.js";
import { createRemoteSessionHandoff } from "./src/main/mcp-integrations/sessionHandoffRemote.js";

const expired = "TASK_ACTION_AUTHORIZATION_EXPIRED";
const appVersion = "0.0.0-test";
const offer = { appVersion, controllerName: "发送机", protocolVersion: 1 };

function receiptId(item: SessionHandoffSendParams) {
  if (!item.clientId?.startsWith("remote-task-action:")) throw Error("交接缺少回执");
  return item.clientId.slice("remote-task-action:".length);
}

function registerReceiver(queue: SessionHandoffSendParams[], validate: () => Promise<boolean>) {
  let handler: IpcHandler | undefined;
  registerSessionHandoffHandlers(
    {
      handle(name, fn) {
        expect(name).toBe(channel);
        handler = fn;
      },
    },
    {
      validate,
      async send(params) {
        await params.taskActionDeliveryGuard!();
        queue.push(params);
        return {
          ok: true,
          wakeKind: "queued",
          agentKind: "codex",
          targetTitle: null,
          targetLastUserSendAt: null,
        };
      },
    },
  );
  if (!handler) throw Error("未注册交接处理器");
  return handler;
}

async function oneWay(target: string) {
  const f = await sharedTaskFixture(false);
  // 发送器在模块内按目标记住上一次续租时间，各场景使用不同的目标设备。
  const b = f.actor(f.host.ownerId, target);
  const a = f.actor(b.ownerId, "sender");
  const clients: DeviceLinkClient[] = [];
  const sockets: WebSocket[] = [];
  const queue: SessionHandoffSendParams[] = [];
  const errors: unknown[] = [];
  const exchanges: { request: unknown; result: unknown }[] = [];
  const updates: InvokeResultPayload[] = [];
  const attempts: Record<string, unknown>[] = [];
  const failures: unknown[] = [];
  let dropLeaseResponse = false;
  const validate = vi.fn(async () => false);
  const reverse: string[] = [];
  // 只推进业务时钟。真实的 WS 往返、重传和租约定时器仍按系统时间调度。
  const now = Date.now;
  let offset = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now() + offset);
  const advance = (ms: number) => {
    offset += ms;
  };
  setRemoteBotSessionLookup(async () => "ordinary");
  onTestFinished(() => {
    setTaskActionLeaseTransport(null);
    for (const item of queue) releaseRemoteTaskActionReceipt(receiptId(item));
    setRemoteBotSessionLookup(null);
    for (const client of clients) client.stop();
    for (const socket of sockets) socket.terminate();
    expect(errors).toEqual([]);
    expect(reverse).toEqual([]);
    expect(validate).not.toHaveBeenCalled();
  });

  let handle = registerReceiver(queue, validate);
  async function deliver(client: DeviceLinkClient, src: string, id: string, payload: InvokePayload) {
    expect(src).toBe(a.deviceId);
    expect(payload.channel).toBe(channel);
    expect(REMOTE_INVOKE_ALLOWLIST.has(channel)).toBe(true);
    await assertRemoteBotInvocationAllowed(payload.args, channel);
    const result = await runDeviceLinkInvokeContext({ controllerDeviceId: src, channel }, () =>
      handle({}, ...payload.args),
    );
    const request = payload.args[0] as { action?: string };
    exchanges.push({ request, result });
    // 接收方已经执行撤权，此时断开发送机，确保它没有收到响应。
    if (dropLeaseResponse && request.action === "task-action-lease") {
      dropLeaseResponse = false;
      sender.stop();
      return;
    }
    client.sendInvokeResult(src, id, { ok: true, result });
  }

  async function connect(who: typeof a, remoteControlEnabled: boolean) {
    const client = new DeviceLinkClient({
      getWsUrl: () => f.base.replace("http:", "ws:") + "/api/device-link/ws",
      getToken: async () => who.sessionId,
      getHello: () => ({
        deviceName: who.deviceId,
        platform: "darwin",
        appVersion,
        busy: false,
        remoteControlEnabled,
      }),
      createWebSocket(url, headers) {
        const socket = new WebSocket(url, { headers });
        sockets.push(socket);
        return socket;
      },
      timing: { requestTimeoutMs: 4000, transportRetryIntervalMs: 100 },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    clients.push(client);
    client.onFrame((frame) => {
      if (frame.kind !== "link-open" && frame.kind !== "invoke") return;
      if (who === a) {
        reverse.push(frame.kind);
        return;
      }
      const { src, id } = frame;
      if (!src || !id) return;
      if (frame.kind === "link-open") {
        client.sendLinkAccept(src, id, { appVersion, allowlistHash: computeAllowlistHash() });
        return;
      }
      void deliver(client, src, id, frame.payload as InvokePayload).catch((error) => {
        errors.push(error);
        client.sendInvokeResult(src, id, {
          ok: false,
          error: { code: "IPC_ERROR", message: "合成接收失败" },
        });
      });
    });
    client.start();
    await vi.waitFor(() => expect(client.getStatus()).toBe("online"), { timeout: 4000 });
    return client;
  }

  const sender = await connect(a, false);
  await connect(b, true);
  await sender.openLink(b.deviceId, offer);
  const invoke: Parameters<typeof createRemoteSessionHandoff>[0]["invoke"] = (
    deviceId,
    name,
    args,
    options,
  ) => sender.invoke(deviceId, { channel: name, args }, 4000, options);
  setTaskActionLeaseTransport(async (deviceId, request) => {
    attempts.push(request);
    try {
      const response = await invoke(deviceId, channel, [request]);
      updates.push(response);
      return response;
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });
  async function send(message: string) {
    let allowed = true;
    const dispatch = createRemoteSessionHandoff({
      captureAccess: () => () => {
        if (!allowed) throw Error("权限已撤回");
      },
      inboundAccessBlock: () => "remote-control",
      invoke,
    });
    const before = queue.length;
    const response = await dispatch(
      { deviceId: b.deviceId, sessionId: "target" },
      { message, sender: async () => ({ sessionId: "source" }) },
    );
    expect(errors).toEqual([]);
    expect(response).toMatchObject({ ok: true, wakeKind: "queued", replyAccess: "remote-control" });
    expect(queue).toHaveLength(before + 1);
    const item = queue[before]!;
    expect(item.origin).toMatchObject({ senderSessionId: a.deviceId + "::source", replyUnavailable: true });
    const id = receiptId(item);
    return {
      id,
      guard: item.taskActionDeliveryGuard!,
      revoke: () => {
        allowed = false;
      },
    };
  }
  return {
    send,
    updates,
    queue,
    exchanges,
    advance,
    rebind: () => {
      handle = registerReceiver(queue, validate);
    },
    replay: (request: unknown) => invoke(b.deviceId, channel, [request]),
    attempts,
    failures,
    interruptNextUpdate: () => {
      dropLeaseResponse = true;
    },
    reconnect: async () => {
      sender.start();
      await vi.waitFor(() => expect(sender.getStatus()).toBe("online"));
      await sender.openLink(b.deviceId, offer);
    },
  };
}

test("发送机关闭远控，批量续租后撤回一条、结清另一条，重放不入队", async () => {
  const link = await oneWay("batch-target");
  const first = await link.send("第一条");
  const second = await link.send("第二条");
  expect(link.exchanges[0]).toMatchObject({
    request: { action: "task-action-capability", sessionId: "target" },
    result: { taskActionVersion: 1, taskActionLease: 1 },
  });
  const request = link.exchanges[1]!.request;
  expect(request).toMatchObject({
    taskActionLease: 1,
    taskActionReceipt: first.id,
    sender: { replyUnavailable: true },
  });
  await renewTaskActionLeases();
  await vi.waitFor(() => expect(link.updates).toHaveLength(1));
  expect(link.exchanges.at(-1)?.request).toEqual({
    action: "task-action-lease",
    renew: [first.id, second.id],
    revoke: [],
  });
  expect(link.updates[0]).toEqual({ ok: true, result: { settled: [], unknown: [] } });
  first.revoke();
  await renewTaskActionLeases();
  await vi.waitFor(() => expect(link.updates).toHaveLength(2));
  expect(link.exchanges.at(-1)?.request).toEqual({
    action: "task-action-lease",
    renew: [second.id],
    revoke: [first.id],
  });
  await expect(first.guard()).rejects.toThrow(expired);
  await expect(second.guard()).resolves.toBeUndefined();
  await second.guard.onSettled!();
  link.advance(11000);
  await renewTaskActionLeases();
  await vi.waitFor(() =>
    expect(link.updates[2]).toEqual({ ok: true, result: { settled: [second.id], unknown: [] } }),
  );
  await expect(assertRemoteTaskActionReceiptCurrent(second.id)).rejects.toThrow(expired);
  expect(await link.replay(request)).toMatchObject({
    ok: true,
    result: { ok: false, errorCode: "DELIVERY_UNKNOWN" },
  });
  expect(link.queue).toHaveLength(2);
  await expect(assertRemoteTaskActionReceiptCurrent(first.id)).rejects.toThrow(expired);
});

test("真实定时器首次续租，超出新鲜期后交付等待续租，接收簿重建后未知回执停止续租", async () => {
  const link = await oneWay("rebind-target");
  const task = await link.send("等待后再交付");
  await vi.waitFor(() => expect(link.updates).toHaveLength(1), { timeout: 6000 });
  link.advance(26000);
  const delivered = vi.fn();
  const waiting = task.guard().then(delivered);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(delivered).not.toHaveBeenCalled();
  await renewTaskActionLeases();
  await waiting;
  await vi.waitFor(() => expect(link.updates).toHaveLength(2));
  expect(delivered).toHaveBeenCalledOnce();
  link.rebind();
  link.advance(11000);
  await renewTaskActionLeases();
  await vi.waitFor(() =>
    expect(link.updates[2]).toEqual({ ok: true, result: { settled: [], unknown: [task.id] } }),
  );
  await expect(assertRemoteTaskActionReceiptCurrent(task.id)).rejects.toThrow(expired);
  link.advance(11000);
  await renewTaskActionLeases();
  expect(link.queue).toHaveLength(1);
  expect(link.updates).toHaveLength(3);
  expect(link.attempts).toHaveLength(3);
}, 12000);

test("撤权执行后丢失响应，重连只补发撤权，交付仍被拒且不重派正文", async () => {
  const link = await oneWay("retry-target");
  const task = await link.send("撤权后断线");
  link.interruptNextUpdate();
  task.revoke();
  await renewTaskActionLeases();
  await vi.waitFor(() => expect(link.failures).toHaveLength(1));
  expect(link.updates).toHaveLength(0);
  await expect(task.guard()).rejects.toThrow(expired);
  await link.reconnect();
  link.advance(11000);
  await renewTaskActionLeases();
  await vi.waitFor(() => expect(link.updates).toEqual([{ ok: true, result: { settled: [], unknown: [] } }]));
  const revoke = { action: "task-action-lease", renew: [], revoke: [task.id] };
  expect(link.attempts).toEqual([revoke, revoke]);
  expect(link.exchanges.slice(-2).map((entry) => entry.request)).toEqual([revoke, revoke]);
  await expect(task.guard()).rejects.toThrow(expired);
  link.advance(11000);
  await renewTaskActionLeases();
  expect(link.attempts).toHaveLength(2);
  expect(link.queue).toHaveLength(1);
});

test("同账户向关闭远控的目标发起连接和交接均被拒，其他账户看不到目标", async () => {
  const f = await sharedTaskFixture(false);
  const disabled = await f.connect(f.host, false);
  const peer = await f.connect(f.actor(f.host.ownerId, "other"), false);
  const outsider = await f.connect(f.outsider, false);
  const dst = f.host.deviceId;
  const payload = { channel, args: [{ action: "task-action-capability", sessionId: "target" }] };
  peer.send({ v: 1, id: "open", kind: "link-open", dst, payload: offer });
  peer.send({ v: 1, id: "call", kind: "invoke", dst, payload });
  outsider.send({ v: 1, id: "outside", kind: "invoke", dst, payload });
  await vi.waitFor(() => {
    for (const id of ["open", "call"])
      expect(peer.frames.find((frame) => frame.id === id)?.payload).toMatchObject({
        code: "REMOTE_DISABLED",
      });
    expect(outsider.frames.find((frame) => frame.id === "outside")?.payload).toMatchObject({
      code: "DEVICE_OFFLINE",
    });
  });
  expect(disabled.frames.some((frame) => frame.kind === "invoke" || frame.kind === "link-open")).toBe(false);
});
