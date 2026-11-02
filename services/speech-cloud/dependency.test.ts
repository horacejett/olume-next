import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createSpeechCloud } from "./index.ts";
import { fixture, provider, sessionBody } from "./fixture.ts";
const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start() {
  const f = await fixture();
  active.push(f);
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定fa2227的启用合同与有界依赖等待", () => {
  it("公共HTTPS及asr.invalid配置仍可独立构造，不要求额外适配器", async () => {
    const f = await start();
    let authenticated = false;
    const service = createSpeechCloud({
      config: {
        ...f.config,
        publicBaseUrl: "https://speech.example.invalid",
        allowLoopback: false,
        asr: {
          [provider]: {
            url: "wss://asr.invalid/realtime",
            headers: { Authorization: "Bearer synthetic-only" },
          },
        },
        refiner: {
          url: "https://refiner.invalid/completions",
          headers: { Authorization: "Bearer synthetic-only" },
          model: "synthetic",
        },
      },
      authenticate: async () => {
        authenticated = true;
        throw Error("不应连接真实账户");
      },
    });
    expect(service.enabled).toBe(true);
    await service.close();
    expect(authenticated).toBe(false);
    expect(f.socketCalls).toHaveLength(0);
    expect(f.gatewayCalls).toHaveLength(0);
  });
  it("身份验证不返回时按既有gatewayTimeoutMs失败，零供应商调用", async () => {
    const f = await start();
    f.behavior.authenticate = () => new Promise(() => {});
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "DEPENDENCY_TIMEOUT" },
    });
    expect(f.socketCalls).toHaveLength(0);
  });
  it("业务准入不返回时不把未知状态当允许或登录失效", async () => {
    const f = await start();
    f.behavior.authorize = () => new Promise<boolean>(() => {});
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "DEPENDENCY_TIMEOUT" },
    });
    expect(f.socketCalls).toHaveLength(0);
  });
  it("业务准入异常不会泄漏原始错误或误触401刷新", async () => {
    const f = await start();
    f.behavior.authorize = async () => {
      throw Error("synthetic-private-detail");
    };
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).toContain("AUTHORIZATION_UNAVAILABLE");
    expect(text).not.toContain("private-detail");
  });
  it("停机立即取消挂起身份等待，无须等待整个依赖超时", async () => {
    const f = await start();
    let entered = false;
    f.behavior.authenticate = () => {
      entered = true;
      return new Promise(() => {});
    };
    const pending = f
      .post("/api/voice/sessions", sessionBody)
      .catch(() => null);
    await expect.poll(() => entered).toBe(true);
    const before = performance.now();
    await f.service.close();
    expect(performance.now() - before).toBeLessThan(
      f.config.limits.gatewayTimeoutMs / 2,
    );
    await pending;
    expect(f.socketCalls).toHaveLength(0);
  });
  it("取消HTTP后挂起的准入不阻塞停机，迟到允许没有后续调用", async () => {
    const f = await start();
    let release!: () => void;
    f.behavior.authorize = () =>
      new Promise<boolean>((resolve) => {
        release = () => resolve(true);
      });
    const controller = new AbortController();
    const pending = fetch(f.origin + "/api/voice/sessions", {
      method: "POST",
      headers: {
        Authorization: "Bearer alice",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(sessionBody),
      signal: controller.signal,
    }).catch(() => null);
    await expect.poll(() => !!release).toBe(true);
    controller.abort();
    await pending;
    const before = performance.now();
    await f.service.close();
    expect(performance.now() - before).toBeLessThan(
      f.config.limits.gatewayTimeoutMs / 2,
    );
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.socketCalls).toHaveLength(0);
    expect(f.gatewayCalls).toHaveLength(0);
  });
  it("upgrade阶段取消后迟到的准入不会连接供应商", async () => {
    const f = await start();
    const session = await f.allocate();
    let release!: () => void;
    f.behavior.authorize = () =>
      new Promise<boolean>((resolve) => {
        release = () => resolve(true);
      });
    const socket = new WebSocket(session.asr.websocketUrl, {
      headers: { Authorization: `Bearer ${session.ticket}` },
    });
    socket.on("error", () => {});
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );
    await expect.poll(() => !!release).toBe(true);
    socket.terminate();
    await closed;
    const before = performance.now();
    await f.service.close();
    expect(performance.now() - before).toBeLessThan(
      f.config.limits.gatewayTimeoutMs / 2,
    );
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.socketCalls).toHaveLength(0);
  });
});
