import { afterEach, describe, expect, it } from "vitest";
import { once } from "node:events";
import {
  fixture,
  connect,
  provider,
  refineBody,
  sessionBody,
} from "./fixture.ts";
import { validateSpeechConfig } from "./config.ts";

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start(...args: Parameters<typeof fixture>) {
  const f = await fixture(...args);
  active.push(f);
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定未配置或显式配置的托管语音服务", () => {
  it("未配置时明确关闭且不访问网关", async () => {
    const f = await start({}, true);
    expect(f.service.enabled).toBe(false);
    expect((await f.post("/api/voice/sessions", sessionBody)).status).toBe(503);
    expect(f.socketCalls).toHaveLength(0);
  });
  it("拒绝不完整、非 TLS、越界或含凭据 URL 的配置", async () => {
    const f = await start();
    for (const edit of [
      { asr: {} },
      { publicBaseUrl: "http://example.com" },
      { publicBaseUrl: "https://user:secret@example.com" },
      { limits: { ...f.config.limits, maxSessions: 0 } },
      { refiner: { ...f.config.refiner!, url: "https://example.com/#secret" } },
      {
        asr: {
          [provider]: {
            url: "wss://example.com",
            headers: { Host: "attacker" },
          },
        },
      },
    ])
      expect(() => validateSpeechConfig({ ...f.config, ...edit })).toThrow();
  });
  it.each(["invalid", "global"])("拒绝无效或跨区域身份 %s", async (token) => {
    const f = await start();
    expect(
      (await f.post("/api/voice/sessions", sessionBody, token)).status,
    ).toBe(401);
  });
  it("鉴权后仍拒绝未知供应商和任意网关参数", async () => {
    const f = await start();
    expect(
      (
        await f.post("/api/voice/sessions", {
          ...sessionBody,
          asrProvider: "https://attacker",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await f.post("/api/voice/sessions", {
          ...sessionBody,
          asrProvider: "litellm-gpt-realtime-whisper",
        })
      ).status,
    ).toBe(503);
  });
  it("分配短时票据而不下发网关 key，按服务配置宣告润色可用性", async () => {
    const f = await start({ refiner: undefined });
    const session = await f.allocate();
    expect(session.refiner.enabled).toBe(false);
    expect(JSON.stringify(session)).not.toMatch(
      /gateway-only|refiner-only|alice/,
    );
    expect(Date.parse(session.expiresAt)).toBe(
      f.clock.value + f.config.limits.ticketTtlMs,
    );
  });
  it("冻结启动配置，后续外部修改不能切换网关", async () => {
    const f = await start();
    f.config.asr[provider]!.url = "wss://invalid.example";
    const socket = await connect(await f.allocate());
    const reply = once(socket, "message");
    socket.send("synthetic");
    expect((await reply)[0].toString()).toBe("synthetic");
    socket.close();
  });
  it("账户限额统一返回 429 RATE_LIMITED，其他账户仍可申请", async () => {
    const f = await start();
    for (let i = 0; i < 10; i++) await f.allocate();
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: { code: "RATE_LIMITED" },
    });
    await f.allocate("bob");
  });
});

describe("给定已分配的单次 ASR 票据", () => {
  it("原样转发文本和二进制帧，只向网关注入服务凭据", async () => {
    const f = await start();
    const session = await f.allocate();
    const socket = await connect(session);
    for (const value of ["合成文本", Buffer.from([0x11, 0x12, 0, 255])]) {
      const reply = once(socket, "message");
      socket.send(value);
      const [data, binary] = await reply;
      expect(data).toEqual(Buffer.from(value));
      expect(binary).toBe(Buffer.isBuffer(value));
    }
    expect(f.socketCalls[0].authorization).toBe(
      "Bearer synthetic-gateway-only",
    );
    expect(JSON.stringify(f.socketCalls)).not.toContain(session.ticket);
    socket.close();
  });
  it("并发重放只有一次成功；失败重连需要新票据", async () => {
    const f = await start();
    const session = await f.allocate();
    const results = await Promise.allSettled([
      connect(session),
      connect(session),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const result of results)
      if (result.status === "fulfilled") result.value.close();
    await expect(connect(session)).rejects.toThrow("401");
    const fresh = await connect(await f.allocate());
    fresh.close();
  });
  it("过期或绑定其他会话的票据不能连接", async () => {
    const f = await start();
    const first = await f.allocate();
    const second = await f.allocate();
    await expect(connect(second, first.ticket)).rejects.toThrow("401");
    f.clock.value += 10001;
    await expect(connect(first)).rejects.toThrow("401");
    expect(f.socketCalls).toHaveLength(0);
  });
  it("注销会撤销尚未消费及正在使用的票据", async () => {
    const f = await start();
    const socket = await connect(await f.allocate());
    const pending = await f.allocate();
    const closed = once(socket, "close");
    f.revoked.add("alice");
    await expect(connect(pending)).rejects.toThrow("401");
    expect((await closed)[0]).toBe(1008);
  });
  it("客户端取消关闭上游连接，停机关闭剩余连接", async () => {
    const f = await start();
    let upstreamClosed = false;
    f.behavior.ws = (socket) => {
      socket.on("close", () => {
        upstreamClosed = true;
      });
    };
    const socket = await connect(await f.allocate());
    await expect.poll(() => f.socketCalls.length).toBe(1);
    socket.close();
    await expect.poll(() => upstreamClosed).toBe(true);
    const other = await connect(await f.allocate());
    const closed = once(other, "close");
    await f.service.close();
    await closed;
    expect((await f.post("/api/voice/sessions", sessionBody)).status).toBe(503);
  });
  it("上游拒绝或异常关闭不会产生假转写", async () => {
    const f = await start();
    f.behavior.ws = (socket) => socket.close(1011, "synthetic-upstream-detail");
    const client = await connect(await f.allocate());
    const [code, reason] = await once(client, "close");
    expect(code).toBe(1011);
    expect(reason.toString()).not.toContain("upstream-detail");
  });
  it("过大的帧触发连接关闭", async () => {
    const f = await start();
    const socket = await connect(await f.allocate());
    const closed = once(socket, "close");
    socket.send(Buffer.alloc(65537));
    expect((await closed)[0]).toBe(1009);
  });
});

describe("给定按会话的润色请求", () => {
  it("只使用账户令牌；固定服务模型并透明转发真实 SSE 与 usage", async () => {
    const f = await start();
    const session = await f.allocate();
    const response = await f.post(
      `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      { ...refineBody, prompt_cache_key: "same-cache" },
      "alice-refreshed",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"prompt_tokens":3');
    expect(f.gatewayCalls[0]).toMatchObject({
      headers: { authorization: "Bearer synthetic-refiner-only" },
      body: { model: "synthetic-refiner", max_tokens: 1024 },
    });
    expect(f.gatewayCalls[0].body.prompt_cache_key).not.toBe("same-cache");
  });
  it.each(["bob", "alice-device2", "alice-session2"])(
    "阻止跨账户、设备、会话润色 %s",
    async (token) => {
      const f = await start();
      const session = await f.allocate();
      expect(
        (
          await f.post(
            `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
            refineBody,
            token,
          )
        ).status,
      ).toBe(404);
      expect(f.gatewayCalls).toHaveLength(0);
    },
  );
  it("ASR ticket 不能用作账户凭据，预热缺失明确报错", async () => {
    const f = await start();
    const session = await f.allocate();
    expect(
      (
        await f.post(
          `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
          refineBody,
          session.ticket,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await f.post(
          `/api/voice/sessions/${session.sessionId}/refine-warmup`,
          {},
        )
      ).status,
    ).toBe(503);
    expect(f.gatewayCalls).toHaveLength(0);
  });
  it("网关限流、凭据错误与非协议响应不伪装为成功", async () => {
    const f = await start();
    const session = await f.allocate();
    for (const status of [429, 401, 200]) {
      f.behavior.http = (_request, response) => {
        response.writeHead(status, { "content-type": "text/html" });
        response.end("synthetic-private-detail");
      };
      const response = await f.post(
        `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
        refineBody,
      );
      expect(response.status).toBe(status === 429 ? 429 : 502);
      expect(await response.text()).not.toContain("private-detail");
    }
  });
  it("请求超时中断上游，释放同会话并发槽", async () => {
    const f = await start();
    let cancelled = false;
    f.behavior.http = (request, response) => {
      request.resume();
      response.on("close", () => {
        cancelled = true;
      });
    };
    const session = await f.allocate();
    const response = await f.post(
      `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      refineBody,
    );
    expect(response.status).toBe(504);
    await expect.poll(() => cancelled).toBe(true);
    f.behavior.http = undefined;
    expect(
      (
        await f.post(
          `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
          refineBody,
        )
      ).status,
    ).toBe(200);
  });
  it("客户端取消和账户撤销中断正在等待的上游请求", async () => {
    const f = await start();
    let closed = 0;
    f.behavior.http = (request, response) => {
      request.resume();
      response.on("close", () => {
        closed++;
      });
    };
    const session = await f.allocate();
    const controller = new AbortController();
    const result = fetch(
      `${f.origin}/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer alice",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(refineBody),
        signal: controller.signal,
      },
    ).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 40));
    controller.abort();
    await result;
    await expect.poll(() => closed).toBe(1);
    const next = f.post(
      `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      refineBody,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    f.revoked.add("alice");
    expect((await next).status).toBe(401);
    await expect.poll(() => closed).toBe(2);
  });
  it("过大请求被拒绝且不进入网关", async () => {
    const f = await start();
    const response = await f.post("/api/voice/sessions", {
      ...sessionBody,
      extra: "x".repeat(5000),
    });
    expect(response.status).toBe(413);
    expect(f.gatewayCalls).toHaveLength(0);
  });
});
