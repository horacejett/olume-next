import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { createDeviceLinkService } from "./index.ts";
import {
  ProviderDelegations,
  type ProviderDelegationAuthority,
  type ProviderDelegationIdentity,
  type ProviderDelegationOptions,
} from "./provider-delegations.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const request = {
  shareId: "share",
  memberId: "member",
  guestDeviceId: "guest",
  executorDeviceId: "executor",
};
interface Grant {
  generation: string;
  expiresAt: number;
}
function authority(): ProviderDelegationAuthority {
  const device = (ownerId: string, deviceId: string) => ({
    ownerId,
    deviceId,
    region: "global" as const,
    sessionId: `${ownerId}-${deviceId}-global`,
    generation: "registered-1",
    authorized: true,
  });
  return {
    shareId: "share",
    memberId: "member",
    joinedAt: "2026-11-02T01:00:00.000Z",
    accessVersion: "1",
    active: true,
    host: device("owner", "host"),
    guest: device("visitor", "guest"),
    executor: device("owner", "executor"),
  };
}
function harness(extra: Partial<ProviderDelegationOptions> = {}) {
  let now = Date.now();
  let mono = 1000;
  let facts: ProviderDelegationAuthority | null = authority();
  const sessions = new Map<string, CloudPrincipal>();
  const actor = (
    ownerId: string,
    deviceId: string,
    region: CloudPrincipal["region"] = "global",
  ) => {
    const value = {
      ownerId,
      deviceId,
      region,
      sessionId: `${ownerId}-${deviceId}-${region}`,
      expiresAt: now + 24 * 60 * 60_000,
    };
    sessions.set(value.sessionId, value);
    return value;
  };
  const host = actor("owner", "host"),
    executor = actor("owner", "executor"),
    guest = actor("visitor", "guest"),
    outsider = actor("another", "other");
  const isSessionActive = (identity: ProviderDelegationIdentity) => {
    const saved = sessions.get(identity.sessionId);
    return (
      !!saved &&
      saved.ownerId === identity.ownerId &&
      saved.region === identity.region &&
      saved.deviceId === identity.deviceId &&
      saved.expiresAt > now
    );
  };
  const options: ProviderDelegationOptions = {
    readAuthority: () => facts,
    isSessionActive,
    now: () => now,
    monotonicNow: () => mono,
    ...extra,
  };
  const service = new ProviderDelegations(options);
  const grant = () => service.execute("grant", request, host) as Grant;
  const check = () => service.execute("check", request, executor);
  return {
    service,
    options,
    sessions,
    actor,
    host,
    executor,
    guest,
    outsider,
    grant,
    check,
    get facts() {
      return facts!;
    },
    removeFacts() {
      facts = null;
    },
    clock(wall: number, monotonic = wall) {
      now += wall;
      mono += monotonic;
    },
  };
}
async function httpFixture(enabled = true) {
  const h = harness();
  const directory = await mkdtemp(path.join(tmpdir(), "olume-delegation-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  let onAuthenticated: (() => void) | undefined;
  const service = createDeviceLinkService({
    dataDirectory: directory,
    region: "global",
    providerDelegations: enabled ? h.options : undefined,
    isSessionActive: h.options.isSessionActive,
    authenticate: async (token) => {
      const actor = h.sessions.get(token);
      if (!actor) throw new Error("UNAUTHORIZED");
      const captured = { ...actor };
      onAuthenticated?.();
      return captured;
    },
    revokeDeviceSessions: async (principal, deviceId) => {
      for (const [id, session] of h.sessions)
        if (
          session.ownerId === principal.ownerId &&
          session.region === principal.region &&
          session.deviceId === deviceId
        )
          h.sessions.delete(id);
    },
  });
  const server = createServer((req, res) => {
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    void service.handleUpgrade(req, socket, head);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("无合成端口");
  const base = `http://127.0.0.1:${address.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  const api = (
    action = "",
    body: unknown = request,
    actor = h.host,
    method = "POST",
  ) =>
    fetch(base + "/api/device-link/provider-shares/delegations" + action, {
      method,
      headers: {
        Authorization: `Bearer ${actor.sessionId}`,
        "Content-Type": "application/json",
      },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });
  return {
    ...h,
    api,
    close,
    base,
    observeAuthentication(callback: () => void) {
      onAuthenticated = callback;
    },
  };
}

describe("供应商委派 / 权威状态与代次边界", () => {
  it("Given 已批准成员与登记 G/O/M，When O 签发，Then 只有同 owner 的 M 可核对 30 分钟许可", () => {
    const h = harness();
    const lease = h.grant();
    expect(lease.generation).toMatch(/^[a-f0-9-]{36}$/);
    expect(lease.expiresAt).toBe(h.options.now!() + 30 * 60_000);
    expect(h.check()).toEqual({
      ...lease,
      active: true,
      ownerDeviceId: "host",
    });
    for (const actor of [h.host, h.guest, h.outsider])
      expect(h.service.execute("check", request, actor)).toEqual({
        active: false,
      });
  });
  it("Given 同账号另一设备、访客和第三方，Then 均不能冒充分享所在 O", () => {
    const h = harness();
    expect(() => h.service.execute("grant", request, h.executor)).toThrow(
      "PROVIDER_SHARE_NOT_HOST_DEVICE",
    );
    for (const actor of [h.guest, h.outsider])
      expect(() => h.service.execute("grant", request, actor)).toThrow(
        "NOT_FOUND",
      );
  });
  it.each(["host", "guest", "executor"] as const)(
    "Given %s 被撤权或重新登记，Then 原许可不再有效",
    (device) => {
      const h = harness();
      h.grant();
      h.facts[device].generation = "registered-2";
      expect(h.check()).toEqual({ active: false });
      h.facts[device].generation = "registered-1";
      expect(h.check()).toEqual({ active: false });
    },
  );
  it.each(["host", "guest", "executor"] as const)(
    "Given %s 尚未授权登记，Then 不签发许可",
    (device) => {
      const h = harness();
      h.facts[device].authorized = false;
      expect(() => h.grant()).toThrow("NOT_FOUND");
    },
  );
  it("Given 暂停恢复之间没有请求，Then 权限版本变化仍阻止旧许可复活", () => {
    const h = harness();
    h.grant();
    h.facts.active = false;
    h.facts.accessVersion = "2";
    h.facts.active = true;
    h.facts.accessVersion = "3";
    expect(h.check()).toEqual({ active: false });
  });
  it("Given 删除再审批复用 memberId，Then joinedAt 变化使旧许可失效", () => {
    const h = harness();
    h.grant();
    h.facts.joinedAt = "2026-11-02T02:00:00.000Z";
    expect(h.check()).toEqual({ active: false });
  });
  it("Given G/M 对续权，When 旧代撤销迟到，Then 不撤销新代", () => {
    const h = harness();
    const first = h.grant();
    const second = h.grant();
    expect(second.generation).not.toBe(first.generation);
    h.service.execute(
      "revoke",
      { ...request, generation: first.generation },
      h.host,
    );
    expect(h.check()).toMatchObject({
      active: true,
      generation: second.generation,
    });
    expect(() =>
      h.service.execute(
        "revoke",
        { ...request, generation: second.generation },
        h.guest,
      ),
    ).toThrow("PROVIDER_SHARE_NOT_HOST_DEVICE");
    h.service.execute(
      "revoke",
      { ...request, generation: second.generation },
      h.host,
    );
    h.service.execute(
      "revoke",
      { ...request, generation: second.generation },
      h.host,
    );
    expect(h.check()).toEqual({ active: false });
  });
  it.each(["wall", "monotonic"])(
    "Given %s 期限耗尽，Then 不因另一时钟回退而延长",
    (clock) => {
      const h = harness();
      h.grant();
      h.clock(
        clock === "wall" ? 30 * 60_000 : -60_000,
        clock === "wall" ? 0 : 30 * 60_000,
      );
      expect(h.check()).toEqual({ active: false });
    },
  );
  it("Given O 会话撤销，Then 原许可不能因同设备重新登录而恢复", () => {
    const h = harness();
    h.grant();
    h.sessions.delete(h.host.sessionId);
    expect(h.check()).toEqual({ active: false });
    h.actor("owner", "host");
    expect(h.check()).toEqual({ active: false });
  });
  it.each(["owner", "region", "device"])(
    "Given 权威 M 的 %s 改变，Then 拒绝跨账号/区域/冒名委派",
    (field) => {
      const h = harness();
      if (field === "owner") h.facts.executor.ownerId = "another";
      if (field === "region") h.facts.executor.region = "cn";
      if (field === "device") h.facts.executor.deviceId = "elsewhere";
      expect(() => h.grant()).toThrow("NOT_FOUND");
    },
  );
  it.each(["host", "guest", "executor"] as const)(
    "Given 账户移除 %s 设备，Then 立即清理匹配许可",
    (device) => {
      const h = harness();
      h.grant();
      h.service.revokeDevice(h.facts[device], h.facts[device].deviceId);
      expect(h.check()).toEqual({ active: false });
    },
  );
  it("Given 不存在权威分享或异步/损坏适配，Then 不依据客户端数据批准", () => {
    const h = harness();
    h.removeFacts();
    expect(() => h.grant()).toThrow("NOT_FOUND");
    for (const value of [
      {},
      Promise.resolve(authority()),
      Promise.reject(new Error("合成异步失败")),
    ]) {
      const broken = harness({
        readAuthority: () => value as ProviderDelegationAuthority,
      });
      expect(() => broken.grant()).toThrow("INTERNAL");
    }
    const unavailable = harness({
      isSessionActive: () => {
        throw Error("合成账户失败");
      },
    });
    expect(() => unavailable.grant()).toThrow("UNAUTHORIZED");
    for (const value of [
      Promise.resolve(true),
      Promise.reject(new Error("合成异步账户失败")),
    ]) {
      const asynchronous = harness({
        isSessionActive: () => value as unknown as boolean,
      });
      expect(() => asynchronous.grant()).toThrow("UNAUTHORIZED");
    }
  });
  it.each([
    {},
    { ...request, approved: true },
    { ...request, ownerId: "owner" },
    { ...request, guestDeviceId: "bad\nvalue" },
    { ...request, shareId: "../other" },
  ])("Given 非法或自报授权字段，Then 严格拒绝 %j", (value) => {
    const h = harness();
    expect(() => h.service.execute("grant", value, h.host)).toThrow(
      "BAD_REQUEST",
    );
  });
  it("Given 容量/频率上限，Then 不逐出有效许可来签发新权限", () => {
    const h = harness({ maxLeases: 1 });
    const lease = h.grant();
    const other = { ...request, memberId: "another" };
    h.facts.memberId = "another";
    expect(() => h.service.execute("grant", other, h.host)).toThrow(
      "RATE_LIMITED",
    );
    h.facts.memberId = "member";
    expect(h.check()).toMatchObject({ generation: lease.generation });
    for (let i = 1; i < 60; i++) h.grant();
    expect(() => h.grant()).toThrow("RATE_LIMITED");
    h.clock(60_000);
    expect(() => h.grant()).not.toThrow();
  });
  it("Given 停机或新实例，Then 许可清空且不从旧参数复活", () => {
    const h = harness();
    h.grant();
    h.service.close();
    expect(() => h.check()).toThrow("UNAUTHORIZED");
    const restarted = new ProviderDelegations(h.options);
    expect(restarted.execute("check", request, h.executor)).toEqual({
      active: false,
    });
  });
});

describe("供应商委派 / 真实 HTTP 的可选服务边界", () => {
  it("Given 显式权威适配，When 原 grant/check/revoke 请求，Then 响应符合消费者合同", async () => {
    const f = await httpFixture();
    const response = await f.api();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const lease = (await response.json()) as Grant;
    expect(await (await f.api("/check", request, f.executor)).json()).toEqual({
      active: true,
      ownerDeviceId: "host",
      ...lease,
    });
    expect(
      (await f.api("/revoke", { ...request, generation: lease.generation }))
        .status,
    ).toBe(200);
    expect(await (await f.api("/check", request, f.executor)).json()).toEqual({
      active: false,
    });
  });
  it.each([false, true])(
    "Given 委派适配 enabled=%s，Then 不假报邀请或 scoped relay 能力",
    async (enabled) => {
      const f = await httpFixture(enabled);
      expect((await f.api()).status).toBe(enabled ? 200 : 501);
      const ws = new WebSocket(
        f.base.replace("http:", "ws:") + "/api/device-link/ws",
        { headers: { Authorization: `Bearer ${f.host.sessionId}` } },
      );
      await once(ws, "open");
      const messages: string[] = [];
      ws.on("message", (data) => messages.push(String(data)));
      ws.send(
        JSON.stringify({
          v: 1,
          kind: "hello",
          payload: {
            deviceName: "合成设备",
            platform: "darwin",
            appVersion: "test",
            remoteControlEnabled: true,
            busy: false,
            capabilities: ["provider-share-v1"],
          },
        }),
      );
      await vi.waitFor(() =>
        expect(
          messages.some((raw) => JSON.parse(raw).kind === "hello-ack"),
        ).toBe(true),
      );
      expect(
        JSON.parse(
          messages.find((raw) => JSON.parse(raw).kind === "hello-ack")!,
        ).payload.capabilities,
      ).toEqual([]);
      ws.send(
        JSON.stringify({
          v: 1,
          kind: "invoke",
          dst: "executor",
          providerShare: { shareId: "share", target: { role: "host" } },
          payload: {},
        }),
      );
      await vi.waitFor(() =>
        expect(
          messages.some(
            (raw) => JSON.parse(raw).payload?.code === "BAD_REQUEST",
          ),
        ).toBe(true),
      );
      ws.terminate();
    },
  );
  it("Given 账户移除执行设备后重新登录，Then 旧许可仍已被清除", async () => {
    const f = await httpFixture();
    const ws = new WebSocket(
      f.base.replace("http:", "ws:") + "/api/device-link/ws",
      {
        headers: { Authorization: `Bearer ${f.executor.sessionId}` },
      },
    );
    await once(ws, "open");
    const received = once(ws, "message");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: "合成执行机",
          platform: "darwin",
          appVersion: "test",
          remoteControlEnabled: true,
          busy: false,
        },
      }),
    );
    await received;
    expect((await f.api()).status).toBe(200);
    const removed = await fetch(f.base + "/api/device-link/devices/executor", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.host.sessionId}` },
    });
    expect(removed.status).toBe(200);
    const renewed = f.actor("owner", "executor");
    expect(await (await f.api("/check", request, renewed)).json()).toEqual({
      active: false,
    });
    ws.terminate();
  });

  it("Given 伪造授权字段或权威库错误，Then 返回稳定错误且不泄漏内部内容", async () => {
    const f = await httpFixture();
    const rejected = await f.api("", { ...request, approved: true });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({
      error: { code: "BAD_REQUEST", message: "BAD_REQUEST" },
    });
    f.options.readAuthority = () => {
      throw Error("不应泄漏的内部地址与口令");
    };
    const failed = await f.api();
    expect(failed.status).toBe(500);
    expect(await failed.text()).toBe(
      '{"error":{"code":"INTERNAL","message":"INTERNAL"}}',
    );
  });

  it("Given POST 体传输中身份变化，Then 不把旧请求归到新身份", async () => {
    const f = await httpFixture();
    const body = JSON.stringify(request);
    const req = httpRequest(
      f.base + "/api/device-link/provider-shares/delegations",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${f.host.sessionId}`,
          "Content-Length": Buffer.byteLength(body),
        },
      },
    );
    const result = new Promise<number>((resolve, reject) => {
      req.once("response", (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.once("error", reject);
    });
    const authenticated = new Promise<void>((resolve) =>
      f.observeAuthentication(resolve),
    );
    req.write(body.slice(0, 1));
    await authenticated;
    // 首次认证捕获旧身份后，才变更会话并送完正文；不靠 sleep 争抢时序。
    f.sessions.set(f.host.sessionId, { ...f.executor });
    req.end(body.slice(1));
    expect(await result).toBe(401);
  });
});
