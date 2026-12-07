import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createDeviceLinkService, type DeviceLinkOptions } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import {
  MAX_FRAME_BYTES,
  WS_MAX_PAYLOAD_BYTES,
  type Envelope,
} from "../../packages/device-link-protocol/src/index.ts";
import {
  DeviceLinkClient,
  type InvokePayload,
} from "../../packages/device-link/src/index.ts";
import { parseDesktopIceConfig } from "../../packages/device-link/src/remoteDesktopIceConfig.ts";
import type { TurnIceConfiguration } from "./turn.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const hello = {
  deviceName: "合成设备",
  platform: "darwin",
  appVersion: "0.0.0-test",
  busy: false,
  remoteControlEnabled: true,
};
async function fixture(
  overrides: Partial<DeviceLinkOptions> = {},
  existingDirectory?: string,
) {
  const dataDirectory =
    existingDirectory ?? (await mkdtemp(path.join(tmpdir(), "olume-relay-")));
  if (!existingDirectory)
    cleanup.push(() => rm(dataDirectory, { recursive: true, force: true }));
  const sessions = new Map<string, CloudPrincipal>();
  function token(
    deviceId: string,
    ownerId = "synthetic-owner",
    region: CloudPrincipal["region"] = "global",
    ttl = 60_000,
  ) {
    const value = `synthetic-${deviceId}-${ownerId}-${region}`;
    sessions.set(value, {
      ownerId,
      region,
      deviceId,
      sessionId: `session-${deviceId}`,
      expiresAt: Date.now() + ttl,
    });
    return value;
  }
  const authenticate = vi.fn(async (value: string) => {
    const principal = sessions.get(value);
    if (!principal || principal.expiresAt <= Date.now())
      throw new Error("合成认证拒绝");
    return { ...principal };
  });
  const isSessionActive = vi.fn(
    (identity: Parameters<DeviceLinkOptions["isSessionActive"]>[0]) =>
      [...sessions.values()].some(
        (saved) =>
          saved.ownerId === identity.ownerId &&
          saved.region === identity.region &&
          saved.deviceId === identity.deviceId &&
          saved.sessionId === identity.sessionId &&
          saved.expiresAt > Date.now(),
      ),
  );
  const service = createDeviceLinkService({
    authenticate,
    isSessionActive,
    region: "global",
    dataDirectory,
    maintenanceIntervalMs: 25,
    ...overrides,
  });
  const server = createServer((request, response) => {
    void service.handleHttp(request, response).then((handled) => {
      if (!handled) {
        response.statusCode = 404;
        response.end();
      }
    });
  });
  server.on("upgrade", (request, socket, head) => {
    void service.handleUpgrade(request, socket, head).then((handled) => {
      if (!handled) socket.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("未绑定测试端口");
  const url = `http://127.0.0.1:${address.port}`;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  cleanup.push(close);
  async function request(
    route: string,
    value?: string,
    method = "GET",
    body?: unknown,
  ) {
    return fetch(url + "/api/device-link" + route, {
      method,
      headers: value
        ? {
            authorization: `Bearer ${value}`,
            "content-type": "application/json",
          }
        : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function connect(value: string, sendHello = true) {
    const ws = new WebSocket(
      url.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { authorization: `Bearer ${value}` } },
    );
    const frames: Envelope[] = [];
    const closedCodes: number[] = [];
    ws.on("message", (data) =>
      frames.push(JSON.parse(data.toString()) as Envelope),
    );
    ws.on("close", (code) => closedCodes.push(code));
    ws.on("error", () => {});
    await once(ws, "open");
    if (sendHello) {
      ws.send(JSON.stringify({ v: 1, kind: "hello", payload: hello }));
      await vi.waitFor(() =>
        expect(frames.some((frame) => frame.kind === "hello-ack")).toBe(true),
      );
    }
    return {
      ws,
      frames,
      closedCodes,
      send(frame: object) {
        ws.send(JSON.stringify(frame));
      },
    };
  }
  return {
    service,
    server,
    dataDirectory,
    url,
    token,
    sessions,
    authenticate,
    isSessionActive,
    request,
    connect,
    close,
  };
}

describe("Device Link 真实 HTTP/WS 合同", () => {
  it("启用 TURN 后按当前账户签发，忽略请求自报归属；凭据不缓存、不落盘、不写日志", async () => {
    const secret = "synthetic-turn-secret-for-tests-only-0001";
    const turn = {
      enabled: true,
      urls: ["turn:relay.example.test:3478?transport=udp"],
      sharedSecret: secret,
    };
    const logs = (["log", "info", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      const f = await fixture({ turn });
      const value = f.token("desktop", "synthetic-owner", "global", 3600_000);
      const response = await f.request(
        "/ice-servers?ownerId=forged&region=cn&deviceId=forged",
        value,
      );
      const body = (await response.json()) as TurnIceConfiguration;
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(Object.keys(body).sort()).toEqual(["expiresAt", "iceServers"]);
      expect(parseDesktopIceConfig(body)).toEqual(body.iceServers);
      expect(body.iceServers[0].username?.split(":")[1]).toBe(
        "7aba2a7511602093367ff13d07ed232d9ebc4b4c4faf230922d712516148dba4",
      );
      const another = (await (
        await f.request(
          "/ice-servers",
          f.token("desktop", "other-owner", "global", 3600_000),
        )
      ).json()) as TurnIceConfiguration;
      expect(another.iceServers[0].username?.split(":")[1]).not.toBe(
        body.iceServers[0].username?.split(":")[1],
      );
      expect(f.authenticate).toHaveBeenCalledTimes(2);
      expect(await readdir(f.dataDirectory)).toEqual([]);
      for (const privateValue of [
        secret,
        value,
        "synthetic-owner",
        "session-desktop",
      ]) {
        expect(JSON.stringify(body)).not.toContain(privateValue);
        expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(
          privateValue,
        );
      }
      expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(
        body.iceServers[0].credential,
      );
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });

  it("每次领取 TURN 都重验账户；撤销、过期、跨区域或错误凭据不能领取", async () => {
    const f = await fixture({
      turn: {
        enabled: true,
        urls: ["turn:relay.example.test:3478"],
        sharedSecret: "synthetic-turn-secret-for-tests-only-0001",
      },
    });
    const value = f.token("desktop", "owner", "global", 3600_000);
    expect((await f.request("/ice-servers", value)).status).toBe(200);
    f.sessions.delete(value);
    for (const rejected of [
      undefined,
      value,
      f.token("expired", "owner", "global", -1),
      f.token("cn", "owner", "cn", 3600_000),
    ]) {
      const response = await f.request("/ice-servers", rejected);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "UNAUTHORIZED" });
    }
    expect(
      (
        await fetch(f.url + "/api/device-link/ice-servers", {
          headers: {
            authorization: "CindyRelay synthetic-self-hosted-credential",
          },
        })
      ).status,
    ).toBe(401);
    const nearExpiry = await f.request(
      "/ice-servers",
      f.token("near-expiry", "owner", "global", 150_000),
    );
    expect(nearExpiry.status).toBe(200);
    expect(await nearExpiry.json()).toEqual({
      iceServers: [],
      expiresAt: null,
    });
  });

  it("主力资格只接受同 owner/区域的在线桌面，随远控关闭、会话撤销与停机失效", async () => {
    const f = await fixture({ maintenanceIntervalMs: 60_000 });
    const callerToken = f.token("phone");
    const caller = await f.authenticate(callerToken);
    const targetToken = f.token("desktop");
    expect(await f.service.canUseHomeDevice(caller, "desktop")).toBe(false);
    const target = await f.connect(targetToken);
    expect(await f.service.canUseHomeDevice(caller, "desktop")).toBe(true);
    expect(await f.service.canUseHomeDevice({ ...caller, ownerId: "other" }, "desktop")).toBe(false);
    expect(await f.service.canUseHomeDevice({ ...caller, region: "cn" }, "desktop")).toBe(false);
    expect(await f.service.canUseHomeDevice({ ...caller, expiresAt: 0 }, "desktop")).toBe(false);
    target.send({ v: 1, kind: "presence-set", payload: { remoteControlEnabled: false } });
    await vi.waitFor(async () => expect(await f.service.canUseHomeDevice(caller, "desktop")).toBe(false));
    target.send({ v: 1, kind: "presence-set", payload: { remoteControlEnabled: true } });
    await vi.waitFor(async () => expect(await f.service.canUseHomeDevice(caller, "desktop")).toBe(true));
    f.sessions.delete(targetToken);
    expect(await f.service.canUseHomeDevice(caller, "desktop")).toBe(false);
    await f.close();
    expect(await f.service.canUseHomeDevice(caller, "desktop")).toBe(false);
  });

  it("手机和未完成 hello 的连接不能成为伙伴主力", async () => {
    const f = await fixture();
    const caller = await f.authenticate(f.token("caller"));
    const mobile = await f.connect(f.token("mobile"), false);
    expect(await f.service.canUseHomeDevice(caller, "mobile")).toBe(false);
    mobile.send({ v: 1, kind: "hello", payload: { ...hello, platform: "ios" } });
    await vi.waitFor(() => expect(mobile.frames.some(frame => frame.kind === "hello-ack")).toBe(true));
    expect(await f.service.canUseHomeDevice(caller, "mobile")).toBe(false);
  });

  it("固定原客户端互控/可靠分片/push/断线恢复；单 peer 断开不影响第二控制端", async () => {
    let f = await fixture();
    function originalClient(id: string, controlled = true) {
      const token = f.token(id);
      const sockets: WebSocket[] = [];
      const frames: Envelope[] = [];
      const executions = new Map<string, number>();
      let holdNext = false;
      let heldReply: (() => void) | undefined;
      const client = new DeviceLinkClient({
        getWsUrl: () => f.url.replace("http:", "ws:") + "/api/device-link/ws",
        getToken: async () => token,
        getHello: () => ({
          ...hello,
          deviceName: id,
          platform: controlled ? "darwin" : "ios",
          remoteControlEnabled: controlled,
        }),
        createWebSocket: (url, headers) => {
          const socket = new WebSocket(url, { headers });
          sockets.push(socket);
          return socket;
        },
        timing: {
          reconnectBaseMs: 30,
          reconnectMaxMs: 100,
          requestTimeoutMs: 4000,
          pingIntervalMs: 1000,
          transportRetryIntervalMs: 100,
        },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      });
      client.onFrame((frame) => {
        frames.push(frame);
        if (!frame.src || !frame.id) return;
        if (frame.kind === "link-open")
          client.sendLinkAccept(frame.src, frame.id, {
            appVersion: hello.appVersion,
            allowlistHash: "synthetic-application",
          });
        if (frame.kind === "invoke") {
          executions.set(frame.id, (executions.get(frame.id) ?? 0) + 1);
          const payload = frame.payload as InvokePayload;
          const reply = () =>
            client.sendInvokeResult(frame.src!, frame.id!, {
              ok: true,
              result: payload.args,
            });
          if (holdNext) {
            holdNext = false;
            heldReply = reply;
          } else reply();
        }
      });
      cleanup.push(async () => {
        client.stop();
        for (const socket of sockets) socket.terminate();
      });
      client.start();
      return {
        client,
        sockets,
        frames,
        executions,
        hold() {
          holdNext = true;
        },
        release() {
          heldReply?.();
        },
        get held() {
          return !!heldReply;
        },
      };
    }
    const host = originalClient("host");
    const desktop = originalClient("desktop");
    const mobile = originalClient("mobile", false);
    await vi.waitFor(() =>
      expect(
        [host, desktop, mobile].map((peer) => peer.client.getStatus()),
      ).toEqual(["online", "online", "online"]),
    );
    const offer = {
      controllerName: "原协议客户端",
      protocolVersion: 1,
      appVersion: hello.appVersion,
    };
    await mobile.client.openLink("host", offer);
    await desktop.client.openLink("host", offer);
    await host.client.openLink("desktop", offer);
    expect(
      await host.client.invoke("desktop", {
        channel: "maker:input:get",
        args: ["双向"],
      }),
    ).toEqual({ ok: true, result: ["双向"] });
    const large = "汉".repeat(800_000); // 大于 2 MiB 的逻辑消息，经原 transport 分片。
    expect(
      await mobile.client.invoke("host", {
        channel: "maker:input:get",
        args: [large],
      }),
    ).toEqual({ ok: true, result: [large] });
    host.client.sendPush("mobile", "local-db:sessions:created", {
      id: "synthetic-session",
    });
    await vi.waitFor(() =>
      expect(
        mobile.frames.some(
          (frame) =>
            frame.kind === "push" &&
            (frame.payload as { channel?: string }).channel ===
              "local-db:sessions:created",
        ),
      ).toBe(true),
    );
    host.hold();
    const inFlight = mobile.client.invoke("host", {
      channel: "maker:input:get",
      args: ["恢复中"],
    });
    await vi.waitFor(() => expect(host.held).toBe(true));
    const executionsBefore = [...host.executions.values()].reduce(
      (sum, count) => sum + count,
      0,
    );
    mobile.sockets.at(-1)!.terminate();
    expect(
      await desktop.client.invoke("host", {
        channel: "maker:input:get",
        args: ["独立控制端"],
      }),
    ).toEqual({ ok: true, result: ["独立控制端"] });
    await vi.waitFor(() => expect(mobile.sockets.length).toBeGreaterThan(1));
    await vi.waitFor(() => expect(mobile.client.getStatus()).toBe("online"));
    await mobile.client.openLink("host", offer);
    host.release();
    expect(await inFlight).toEqual({ ok: true, result: ["恢复中"] });
    expect(
      [...host.executions.values()].reduce((sum, count) => sum + count, 0),
    ).toBe(executionsBefore + 1);
    expect(host.sockets).toHaveLength(1);
    expect(desktop.sockets).toHaveLength(1);

    const invocations = [...host.executions.values()].reduce((sum, count) => sum + count, 0);
    host.hold();
    const duringRestart = mobile.client.invoke("host", {
      channel: "maker:input:get",
      args: ["中继重启"],
    });
    await vi.waitFor(() => expect([...host.executions.values()].reduce((sum, count) => sum + count, 0))
      .toBe(invocations + 1));
    const oldSockets = [host, desktop, mobile].map((peer) => once(peer.sockets.at(-1)!, "close"));
    await f.close();
    expect((await Promise.all(oldSockets)).map(([code]) => code)).toEqual([1012, 1012, 1012]);
    f = await fixture({}, f.dataDirectory);
    for (const device of ["host", "desktop"]) f.token(device);
    const mobileToken = f.token("mobile");
    await vi.waitFor(() => expect([host, desktop, mobile].map((peer) => peer.client.getStatus()))
      .toEqual(["online", "online", "online"]));
    await mobile.client.openLink("host", offer);
    host.release();
    expect(await duringRestart).toEqual({ ok: true, result: ["中继重启"] });
    expect([...host.executions.values()].reduce((sum, count) => sum + count, 0)).toBe(invocations + 1);
    mobile.client.closeLink("host", "user");
    await vi.waitFor(() =>
      expect(
        host.frames.some(
          (frame) => frame.kind === "link-close" && frame.src === "mobile",
        ),
      ).toBe(true),
    );
    f.sessions.delete(mobileToken);
    await vi.waitFor(() => expect(mobile.client.getStatus()).not.toBe("online"));
    await expect(f.connect(mobileToken)).rejects.toThrow("401");
    expect(host.client.getStatus()).toBe("online");
    expect(
      parseDesktopIceConfig(
        await (await f.request("/ice-servers", f.token("desktop"))).json(),
      ),
    ).toEqual([]);
  }, 15_000);
  it("Given 同 owner 设备，注册并发现、覆写来源、透明转发且不伪报能力", async () => {
    const f = await fixture();
    const ta = f.token("a");
    const tb = f.token("b");
    const a = await f.connect(ta);
    const b = await f.connect(tb);
    const list = await (await f.request("/devices", ta)).json();
    expect(list.devices).toHaveLength(2);
    expect(
      list.devices.find((d: { deviceId: string }) => d.deviceId === "a"),
    ).toMatchObject({
      name: hello.deviceName,
      online: true,
      isSelf: true,
      appVersion: hello.appVersion,
    });
    expect(
      a.frames.find((frame) => frame.kind === "hello-ack")?.payload,
    ).toMatchObject({
      userId: "synthetic-owner",
      deviceId: "a",
      capabilities: [],
    });
    const payload = { opaque: { nested: ["not", "server", "business"] } };
    a.send({
      v: 1,
      kind: "invoke",
      id: "request-1",
      src: "attacker",
      dst: "b",
      payload,
    });
    await vi.waitFor(() =>
      expect(b.frames.find((frame) => frame.id === "request-1")).toEqual({
        v: 1,
        kind: "invoke",
        id: "request-1",
        src: "a",
        dst: "b",
        payload,
      }),
    );
    b.send({
      v: 1,
      kind: "invoke-result",
      id: "request-1",
      dst: "a",
      payload: { ok: true, result: 42 },
    });
    await vi.waitFor(() =>
      expect(a.frames.some((frame) => frame.kind === "invoke-result")).toBe(
        true,
      ),
    );
    expect(
      await readFile(path.join(f.dataDirectory, "devices.json"), "utf8"),
    ).not.toContain(ta);
  });
  it("跨 owner 不发现、不路由，不接受 scoped 绕行；跨 region 与过期 token 在升级前拒绝", async () => {
    const f = await fixture();
    const ta = f.token("a");
    const tb = f.token("b", "other");
    const a = await f.connect(ta);
    const b = await f.connect(tb);
    expect(
      (await (await f.request("/devices", ta)).json()).devices,
    ).toHaveLength(1);
    a.send({
      v: 1,
      kind: "link-open",
      id: "cross-owner",
      dst: "b",
      payload: {},
    });
    a.send({
      v: 1,
      kind: "invoke",
      id: "cross-scope",
      dst: "b",
      sharedTask: { sharedTaskId: "x", target: { role: "host" } },
      payload: {},
    });
    await vi.waitFor(() =>
      expect(
        a.frames.filter((frame) => frame.kind === "relay-error"),
      ).toHaveLength(2),
    );
    expect(
      a.frames.find((frame) => frame.id === "cross-owner")?.payload,
    ).toMatchObject({ code: "DEVICE_OFFLINE" });
    expect(
      a.frames.find((frame) => frame.id === "cross-scope")?.payload,
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(b.frames.some((frame) => frame.src === "a")).toBe(false);
    for (const value of [
      f.token("cn", "synthetic-owner", "cn"),
      f.token("expired", "synthetic-owner", "global", -1),
      "synthetic-invalid",
    ]) {
      expect((await f.request("/devices", value)).status).toBe(401);
      await expect(f.connect(value)).rejects.toThrow("401");
    }
  });
  it("允许被控开关只限制 link-open/invoke，回程与关闭仍可达", async () => {
    const f = await fixture();
    const a = await f.connect(f.token("a"));
    const b = await f.connect(f.token("b"));
    b.send({
      v: 1,
      kind: "presence-set",
      payload: { remoteControlEnabled: false, busy: true },
    });
    await vi.waitFor(() =>
      expect(
        a.frames.some(
          (frame) =>
            frame.kind === "presence-changed" &&
            (frame.payload as { busy?: boolean }).busy,
        ),
      ).toBe(true),
    );
    a.send({ v: 1, kind: "invoke", id: "disabled", dst: "b", payload: {} });
    a.send({
      v: 1,
      kind: "link-close",
      id: "close",
      dst: "b",
      payload: { reason: "user" },
    });
    a.send({
      v: 1,
      kind: "invoke-result",
      id: "result",
      dst: "b",
      payload: { ok: true },
    });
    await vi.waitFor(() =>
      expect(b.frames.some((frame) => frame.id === "result")).toBe(true),
    );
    expect(
      a.frames.find((frame) => frame.id === "disabled")?.payload,
    ).toMatchObject({ code: "REMOTE_DISABLED" });
    expect(b.frames.some((frame) => frame.id === "close")).toBe(true);
  });
  it("重复连接替换旧连接，旧 close 不清掉新路由；仅失效 peer 离线", async () => {
    const f = await fixture();
    const token = f.token("a");
    const a = await f.connect(token);
    const b = await f.connect(f.token("b"));
    const replacement = await f.connect(token, false);
    replacement.send({
      v: 1,
      kind: "hello",
      payload: {
        ...hello,
        deviceName: "替换后的设备",
        appVersion: "0.0.1-test",
      },
    });
    await vi.waitFor(() =>
      expect(
        replacement.frames.some((frame) => frame.kind === "hello-ack"),
      ).toBe(true),
    );
    await vi.waitFor(() => expect(a.closedCodes).toContain(4409));
    const snapshot = JSON.parse(
      await readFile(path.join(f.dataDirectory, "devices.json"), "utf8"),
    ) as { devices: Array<{ deviceId: string; hello: typeof hello }> };
    expect(
      snapshot.devices.find((device) => device.deviceId === "a")?.hello,
    ).toMatchObject({
      deviceName: "替换后的设备",
      appVersion: "0.0.1-test",
    });
    b.send({ v: 1, kind: "invoke", id: "new-route", dst: "a", payload: {} });
    await vi.waitFor(() =>
      expect(replacement.frames.some((frame) => frame.id === "new-route")).toBe(
        true,
      ),
    );
    await vi.waitFor(() =>
      expect(
        b.frames
          .filter(
            (frame) =>
              frame.kind === "presence-changed" &&
              (frame.payload as { deviceId?: string }).deviceId === "a",
          )
          .at(-1)?.payload,
      ).toMatchObject({ online: true }),
    );
    f.sessions.delete(token);
    await vi.waitFor(() => expect(replacement.closedCodes).toContain(4401));
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    expect(
      (await (await f.request("/devices", f.token("b"))).json()).devices.find(
        (d: { deviceId: string }) => d.deviceId === "a",
      ).online,
    ).toBe(false);
  });
  it("握手后 token 到期主动断开；无 hello 或无心跳连接有界清理", async () => {
    const f = await fixture({ helloTimeoutMs: 40, idleTimeoutMs: 80 });
    const waiting = await f.connect(f.token("waiting"), false);
    await vi.waitFor(() => expect(waiting.closedCodes).toContain(4408));
    const idle = await f.connect(f.token("idle"));
    await vi.waitFor(() => expect(idle.closedCodes).toContain(4408));
    // 到期测试使用独立的正常心跳窗口，避免70/80ms两种关闭原因在同一维护tick竞争。
    const expiry = await fixture();
    const expiring = await expiry.connect(
      expiry.token("expires", "synthetic-owner", "global", 200),
    );
    await vi.waitFor(() => expect(expiring.closedCodes).toContain(4401));
  });
  it("非法 hello/设备冒名/未知帧拒绝，版本不兼容关闭；2 MiB 软限额不拆连接", async () => {
    const f = await fixture();
    const a = await f.connect(f.token("a"), false);
    const b = await f.connect(f.token("b"));
    a.send({ v: 1, kind: "hello", payload: { ...hello, deviceId: "b" } });
    await vi.waitFor(() =>
      expect(a.frames[0]?.payload).toMatchObject({ code: "BAD_REQUEST" }),
    );
    a.send({ v: 1, kind: "hello", payload: hello });
    await vi.waitFor(() =>
      expect(a.frames.some((frame) => frame.kind === "hello-ack")).toBe(true),
    );
    const exact = { v: 1, kind: "invoke", id: "exact", dst: "b", payload: "" };
    exact.payload = "x".repeat(
      MAX_FRAME_BYTES - Buffer.byteLength(JSON.stringify(exact)),
    );
    a.send(exact);
    await vi.waitFor(() =>
      expect(b.frames.some((frame) => frame.id === "exact")).toBe(true),
    );
    a.send({
      v: 1,
      kind: "invoke",
      id: "large",
      dst: "b",
      payload: "x".repeat(MAX_FRAME_BYTES),
    });
    await vi.waitFor(() =>
      expect(
        a.frames.find((frame) => frame.id === "large")?.payload,
      ).toMatchObject({ code: "PAYLOAD_TOO_LARGE" }),
    );
    a.send({ v: 1, kind: "ping" });
    await vi.waitFor(() =>
      expect(a.frames.some((frame) => frame.kind === "pong")).toBe(true),
    );
    a.send({ v: 2, kind: "ping" });
    await vi.waitFor(() => expect(a.closedCodes).toContain(4400));
    const huge = await f.connect(f.token("huge"));
    huge.ws.send("x".repeat(WS_MAX_PAYLOAD_BYTES + 1));
    await vi.waitFor(() => expect(huge.closedCodes).toContain(1009));
  });
  it("离线目录与手工名称跨服务重启保留，在线状态不持久化，未知功能不假成功", async () => {
    const f = await fixture();
    const value = f.token("a");
    await f.connect(value);
    expect(
      (await f.request("/devices/a", value, "PATCH", { name: "新名称" }))
        .status,
    ).toBe(200);
    expect(
      (await f.request("/devices/other", value, "PATCH", { name: "越权" }))
        .status,
    ).toBe(404);
    expect(
      (
        await f.request("/devices/a", value, "PATCH", {
          name: "x".repeat(5000),
        })
      ).status,
    ).toBe(400);
    expect((await f.request("/ice-servers", value)).status).toBe(200);
    expect(await (await f.request("/ice-servers", value)).json()).toEqual({
      iceServers: [],
      expiresAt: null,
    });
    for (const [route, method] of [
      ["/identities", "POST"],
      ["/push-token", "PUT"],
      ["/devices/a", "DELETE"],
    ])
      expect((await f.request(route, value, method)).status).toBe(501);
    await f.close();
    const restarted = await fixture({}, f.dataDirectory);
    const nextToken = restarted.token("a");
    expect(
      (await (await restarted.request("/devices", nextToken)).json())
        .devices[0],
    ).toMatchObject({ name: "新名称", online: false });
    await restarted.connect(nextToken);
    expect(
      (await (await restarted.request("/devices", nextToken)).json())
        .devices[0],
    ).toMatchObject({ name: "新名称", online: true });
  });
  it("账户撤销钩子提交后在线移除，4410 清路由；旧 token 不可重登，新登录可以登记", async () => {
    const revoke = vi.fn(async (actor: CloudPrincipal, deviceId: string) => {
      for (const [token, principal] of f.sessions)
        if (
          principal.ownerId === actor.ownerId &&
          principal.region === actor.region &&
          principal.deviceId === deviceId
        )
          f.sessions.delete(token);
    });
    const f = await fixture({ revokeDeviceSessions: revoke });
    const owner = f.token("a");
    const targetToken = f.token("b");
    const a = await f.connect(owner);
    const b = await f.connect(targetToken);
    expect((await f.request("/devices/b", owner, "DELETE")).status).toBe(200);
    await vi.waitFor(() => expect(b.closedCodes).toContain(4410));
    expect((await f.request("/devices", targetToken)).status).toBe(401);
    await expect(f.connect(targetToken)).rejects.toThrow("401");
    a.send({
      v: 1,
      kind: "invoke",
      id: "removed-route",
      dst: "b",
      payload: {},
    });
    await vi.waitFor(() =>
      expect(
        a.frames.find((frame) => frame.id === "removed-route")?.payload,
      ).toMatchObject({ code: "DEVICE_OFFLINE" }),
    );
    expect(
      (await (await f.request("/devices", owner)).json()).devices,
    ).toHaveLength(1);
    await f.connect(f.token("b"));
    expect(
      (await (await f.request("/devices", owner)).json()).devices,
    ).toHaveLength(2);
    expect(revoke).toHaveBeenCalledOnce();
  });
  it("慢鉴权下同一来源严格按帧顺序转发，改写身份后不继续使用旧路由", async () => {
    const f = await fixture();
    const ta = f.token("a");
    const a = await f.connect(ta);
    const b = await f.connect(f.token("b"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = f.authenticate.getMockImplementation()!;
    let held = false;
    f.authenticate.mockImplementation(async (value) => {
      if (value === ta && !held) {
        held = true;
        await gate;
      }
      return original(value);
    });
    a.send({ v: 1, kind: "invoke", id: "ordered-1", dst: "b", payload: {} });
    a.send({ v: 1, kind: "invoke", id: "ordered-2", dst: "b", payload: {} });
    await vi.waitFor(() => expect(held).toBe(true));
    release();
    await vi.waitFor(() =>
      expect(
        b.frames
          .filter((frame) => frame.id?.startsWith("ordered"))
          .map((frame) => frame.id),
      ).toEqual(["ordered-1", "ordered-2"]),
    );
    const identity = f.sessions.get(ta)!;
    f.sessions.set(ta, { ...identity, ownerId: "switched" });
    a.send({ v: 1, kind: "invoke", id: "stale-owner", dst: "b", payload: {} });
    await vi.waitFor(() => expect(a.closedCodes).toContain(4401));
    expect(b.frames.some((frame) => frame.id === "stale-owner")).toBe(false);
  });

  it.each([
    ["a", "b", "destination"],
    ["b", "a", "destination"],
    ["a", "b", "source"],
    ["b", "a", "source"],
  ] as const)(
    "普通%s→%s：最后一次来源鉴权等待时%s注销，迟到帧不得投递",
    async (source, target, revoked) => {
      const f = await fixture({ maintenanceIntervalMs: 60_000 });
      const sourceToken = f.token(source),
        targetToken = f.token(target);
      const sender = await f.connect(sourceToken),
        receiver = await f.connect(targetToken);
      const original = f.authenticate.getMockImplementation()!;
      let release!: () => void,
        reached!: () => void,
        calls = 0;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      f.authenticate.mockImplementation(async (token) => {
        const principal = await original(token);
        if (token === sourceToken && ++calls === 2) {
          reached();
          await blocked;
        }
        return principal;
      });
      sender.send({
        v: 1,
        kind: source === "a" ? "invoke" : "invoke-result",
        id: "late-revoked",
        dst: target,
        payload: {},
      });
      await entered;
      f.sessions.delete(revoked === "source" ? sourceToken : targetToken);
      release();
      if (revoked === "destination") {
        sender.send({ v: 1, kind: "ping", id: "processed" });
        await vi.waitFor(() =>
          expect(
            sender.frames.some(
              (frame) => frame.id === "processed" && frame.kind === "pong",
            ),
          ).toBe(true),
        );
        expect(
          receiver.frames.some((frame) => frame.id === "late-revoked"),
        ).toBe(false);
      }
      await vi.waitFor(() =>
        expect(
          sender.frames.some(
            (frame) =>
              frame.id === "late-revoked" && frame.kind === "relay-error",
          ),
        ).toBe(true),
      );
      expect(receiver.frames.some((frame) => frame.id === "late-revoked")).toBe(
        false,
      );
    },
  );

  it("未配置同步会话核验器时明确拒绝启动普通中继", async () => {
    await expect(fixture({ isSessionActive: undefined })).rejects.toThrow(
      "设备中继需要同步会话核验器",
    );
  });
  it.each(["false", "throw", "async"] as const)(
    "普通投递同步核验%s时失败关闭",
    async (mode) => {
      const f = await fixture({ maintenanceIntervalMs: 60_000 }),
        sender = await f.connect(f.token("a")),
        receiver = await f.connect(f.token("b"));
      f.isSessionActive.mockImplementation(() => {
        if (mode === "throw") throw Error("合成核验失败");
        return mode === "async"
          ? (Promise.resolve(true) as unknown as boolean)
          : false;
      });
      sender.send({
        v: 1,
        kind: "invoke",
        id: "invalid-checker",
        dst: "b",
        payload: {},
      });
      await vi.waitFor(() =>
        expect(
          sender.frames.some(
            (frame) =>
              frame.id === "invalid-checker" && frame.kind === "relay-error",
          ),
        ).toBe(true),
      );
      expect(
        receiver.frames.some((frame) => frame.id === "invalid-checker"),
      ).toBe(false);
    },
  );
  it.each(["source", "destination"] as const)(
    "普通投递最终时点的%s令牌到期不依赖账户session存活",
    async (expired) => {
      const f = await fixture({ maintenanceIntervalMs: 60_000 }),
        ta = f.token("a"),
        tb = f.token("b");
      const sender = await f.connect(ta),
        receiver = await f.connect(tb),
        original = f.authenticate.getMockImplementation()!;
      let release!: () => void,
        reached!: () => void,
        calls = 0;
      const blocked = new Promise<void>((resolve) => {
          release = resolve;
        }),
        entered = new Promise<void>((resolve) => {
          reached = resolve;
        });
      f.authenticate.mockImplementation(async (token) => {
        const principal = await original(token);
        if (token === (expired === "source" ? ta : tb))
          principal.expiresAt = Date.now() + 10_000;
        if (token === ta && ++calls === 2) {
          reached();
          await blocked;
        }
        return principal;
      });
      sender.send({
        v: 1,
        kind: "invoke",
        id: "expired-delivery",
        dst: "b",
        payload: {},
      });
      await entered;
      const realNow = Date.now;
      const clock = vi
        .spyOn(Date, "now")
        .mockImplementation(() => realNow() + 20_000);
      try {
        release();
        if (expired === "source") {
          // 来源到期先被异步鉴权拒绝并断开；不要求向失效连接发送错误帧。
          await vi.waitFor(() => expect(sender.closedCodes).toContain(4401));
        } else {
          await vi.waitFor(() =>
            expect(
              sender.frames.some(
                (frame) =>
                  frame.id === "expired-delivery" &&
                  frame.kind === "relay-error",
              ),
            ).toBe(true),
          );
        }
        expect(
          receiver.frames.some((frame) => frame.id === "expired-delivery"),
        ).toBe(false);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it.each(["replace", "close"] as const)(
    "普通投递等待时目的连接%s，不把旧帧送到失效或替代路由",
    async (action) => {
      const f = await fixture({ maintenanceIntervalMs: 60_000 }),
        ta = f.token("a"),
        tb = f.token("b");
      const sender = await f.connect(ta),
        receiver = await f.connect(tb),
        original = f.authenticate.getMockImplementation()!;
      let release!: () => void,
        reached!: () => void,
        calls = 0;
      const blocked = new Promise<void>((resolve) => {
          release = resolve;
        }),
        entered = new Promise<void>((resolve) => {
          reached = resolve;
        });
      f.authenticate.mockImplementation(async (token) => {
        const principal = await original(token);
        if (token === ta && ++calls === 2) {
          reached();
          await blocked;
        }
        return principal;
      });
      sender.send({
        v: 1,
        kind: "invoke",
        id: "replaced-delivery",
        dst: "b",
        payload: {},
      });
      await entered;
      let replacement: Awaited<ReturnType<typeof f.connect>> | undefined;
      if (action === "replace") replacement = await f.connect(tb);
      else {
        receiver.ws.close();
        await once(receiver.ws, "close");
      }
      release();
      sender.send({ v: 1, kind: "ping", id: "replacement-barrier" });
      await vi.waitFor(() =>
        expect(
          sender.frames.some(
            (frame) =>
              frame.id === "replacement-barrier" && frame.kind === "pong",
          ),
        ).toBe(true),
      );
      expect(
        sender.frames.find((frame) => frame.id === "replaced-delivery")
          ?.payload,
      ).toMatchObject({ code: "DEVICE_OFFLINE" });
      expect(
        [...receiver.frames, ...(replacement?.frames ?? [])].some(
          (frame) => frame.id === "replaced-delivery",
        ),
      ).toBe(false);
    },
  );

  it("待处理帧有界；鉴权阻塞时超额连接被关闭且健康 peer 不受影响", async () => {
    const f = await fixture({ authTimeoutMs: 120 });
    const ta = f.token("a");
    const a = await f.connect(ta);
    const b = await f.connect(f.token("b"));
    const original = f.authenticate.getMockImplementation()!;
    f.authenticate.mockImplementation((value) =>
      value === ta ? new Promise(() => {}) : original(value),
    );
    for (let i = 0; i < 150; i++) a.send({ v: 1, kind: "ping" });
    await vi.waitFor(() => expect(a.closedCodes).toContain(1013));
    b.send({ v: 1, kind: "ping" });
    await vi.waitFor(() =>
      expect(b.frames.some((frame) => frame.kind === "pong")).toBe(true),
    );
  });
  it("目录写入失败不向调用者报告成功；重启读取损坏目录失败关闭", async () => {
    const f = await fixture();
    const token = f.token("a");
    await f.connect(token);
    const filename = path.join(f.dataDirectory, "devices.json");
    await rename(filename, filename + ".backup");
    await mkdir(filename);
    expect(
      (await f.request("/devices/a", token, "PATCH", { name: "不能提交" }))
        .status,
    ).toBe(500);
    expect(
      (await (await f.request("/devices", token)).json()).devices[0].name,
    ).toBe(hello.deviceName);
    await rm(filename, { recursive: true });
    await rename(filename + ".backup", filename);
    await f.close();
    await writeFile(filename, '{"version":999,"devices":[]}');
    expect(() =>
      createDeviceLinkService({
        authenticate: f.authenticate,
        isSessionActive: f.isSessionActive,
        region: "global",
        dataDirectory: f.dataDirectory,
      }),
    ).toThrow("设备目录损坏");
  });
  it("显式关闭回收 WS 和计时队列，HTTP 不再受理新请求", async () => {
    const f = await fixture();
    const token = f.token("a");
    const peer = await f.connect(token);
    await f.service.close();
    await vi.waitFor(() => expect(peer.ws.readyState).toBe(WebSocket.CLOSED));
    expect((await f.request("/devices", token)).status).toBe(503);
    await expect(f.connect(token)).rejects.toThrow("503");
    await f.service.close();
  });
});
