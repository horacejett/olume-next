import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { SpeechSessions } from "./sessions.ts";
import { fixture, connect, refineBody, sessionBody } from "./fixture.ts";
const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start() {
  const f = await fixture();
  active.push(f);
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定按真实身份执行的可选语音准入钩子", () => {
  it("异步拒绝明确返回403/FORBIDDEN且零供应商调用", async () => {
    const f = await start();
    const authorize = vi.fn(async () => false);
    f.behavior.authorize = authorize;
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "alice",
        region: "cn",
        sessionId: "s1",
        deviceId: "d1",
      }),
    );
    expect(f.socketCalls).toHaveLength(0);
    expect(f.gatewayCalls).toHaveLength(0);
  });
  it("无效签名身份和跨区域身份不进入准入回调", async () => {
    const f = await start();
    const authorize = vi.fn(() => true);
    f.behavior.authorize = authorize;
    for (const token of ["invalid", "global"])
      expect(
        (await f.post("/api/voice/sessions", sessionBody, token)).status,
      ).toBe(401);
    expect(authorize).not.toHaveBeenCalled();
  });
  it("名单允许的账户可申请；未提供业务限制时保留原行为", async () => {
    const f = await start();
    await f.allocate();
    f.behavior.authorize = (principal) => principal.ownerId === "alice";
    await f.allocate("alice");
    expect(
      (await f.post("/api/voice/sessions", sessionBody, "bob")).status,
    ).toBe(403);
  });
  it("名单变化阻止未消费票据并中断活跃ASR", async () => {
    const f = await start();
    let allowed = true;
    f.behavior.authorize = async () => allowed;
    const used = await f.allocate();
    const pending = await f.allocate();
    const socket = await connect(used);
    const closed = once(socket, "close");
    await expect.poll(() => f.socketCalls.length).toBe(1);
    allowed = false;
    await expect(connect(pending)).rejects.toThrow("403");
    expect((await closed)[0]).toBe(1008);
    expect(f.socketCalls).toHaveLength(1);
    expect(
      (
        await f.post(
          `/api/voice/sessions/${used.sessionId}/refine?provider=auto`,
          refineBody,
        )
      ).status,
    ).toBe(403);
    expect(f.gatewayCalls).toHaveLength(0);
  });
  it("润色等待期间撤权也会关闭上游，403不伪装成401", async () => {
    const f = await start();
    let allowed = true;
    let entered = false;
    let upstreamClosed = false;
    f.behavior.authorize = () => allowed;
    f.behavior.http = (request, response) => {
      request.resume();
      entered = true;
      response.once("close", () => {
        upstreamClosed = true;
      });
    };
    const session = await f.allocate();
    const request = f.post(
      `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      refineBody,
    );
    await expect.poll(() => entered).toBe(true);
    allowed = false;
    expect((await request).status).toBe(403);
    await expect.poll(() => upstreamClosed).toBe(true);
  });
  it("异步准入等待期间注销，必须重新校验真实会话", async () => {
    const f = await start();
    let revoked = false;
    let release!: () => void;
    const store = new SpeechSessions(
      f.config,
      async () => {
        if (revoked) throw Error("synthetic-revoked");
        return {
          ownerId: "alice",
          sessionId: "s",
          deviceId: "d",
          region: "cn",
          expiresAt: Date.now() + 60000,
        };
      },
      Date.now,
      undefined,
      async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return true;
      },
    );
    const identity = store.identity("synthetic-token");
    await expect.poll(() => !!release).toBe(true);
    revoked = true;
    release();
    await expect(identity).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
    });
    expect(f.socketCalls).toHaveLength(0);
    expect(f.gatewayCalls).toHaveLength(0);
  });

  it("准入等待期间取消HTTP，迟到允许不读取旧正文或调用供应商", async () => {
    const f = await start();
    let release!: () => void;
    f.behavior.authorize = () =>
      new Promise<boolean>((resolve) => {
        release = () => resolve(true);
      });
    const controller = new AbortController();
    const result = fetch(f.origin + "/api/voice/sessions", {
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
    await result;
    release();
    await f.service.close();
    expect(f.socketCalls).toHaveLength(0);
    expect(f.gatewayCalls).toHaveLength(0);
  });
});
