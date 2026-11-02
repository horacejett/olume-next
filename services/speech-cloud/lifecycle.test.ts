import { afterEach, describe, expect, it } from "vitest";
import { once } from "node:events";
import { connect, fixture, refineBody, sessionBody } from "./fixture.ts";
import { SpeechSessions } from "./sessions.ts";
const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start() {
  const f = await fixture();
  active.push(f);
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定生命周期和传输边界", () => {
  it("冷启动不恢复旧票据或旧会话；新会话仍可工作", async () => {
    const first = await start();
    const old = await first.allocate();
    await first.close();
    active.splice(active.indexOf(first), 1);
    const second = await start();
    const stale = {
      ...old,
      asr: {
        ...old.asr,
        websocketUrl: old.asr.websocketUrl.replace(
          first.origin.replace("http", "ws"),
          second.origin.replace("http", "ws"),
        ),
      },
    };
    await expect(connect(stale)).rejects.toThrow("404");
    const socket = await connect(await second.allocate());
    socket.close();
  });
  it("失效会话和过期配额桶被回收，申请可以重试", async () => {
    const f = await start();
    for (let i = 0; i < 10; i++) await f.allocate();
    expect((await f.post("/api/voice/sessions", sessionBody)).status).toBe(429);
    f.clock.value += 60001;
    const socket = await connect(await f.allocate());
    socket.close();
  });
  it("资源限额按累计字节而非单帧执行", async () => {
    const f = await start();
    const socket = await connect(await f.allocate());
    const closed = once(socket, "close");
    // 每帧等待回显，单独验证总量上限，避免先触发待发送缓冲限制。
    for (let i = 0; i < 16; i++) {
      const echoed = once(socket, "message");
      socket.send(Buffer.alloc(65536));
      await echoed;
    }
    socket.send(Buffer.alloc(65536));
    expect((await closed)[0]).toBe(1008);
  });
  it("取消慢正文和停机不会留下待处理请求", async () => {
    const f = await start();
    const { request } = await import("node:http");
    const incoming = request(f.origin + "/api/voice/sessions", {
      method: "POST",
      headers: {
        Authorization: "Bearer alice",
        "Content-Type": "application/json",
        "Content-Length": "100",
      },
    });
    incoming.on("error", () => {});
    incoming.write('{"mode":');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await f.service.close();
    incoming.destroy();
  });
  it("润色并发拒绝，取消后允许重试", async () => {
    const f = await start();
    let entered = false;
    f.behavior.http = (request, response) => {
      request.resume();
      entered = true;
      response.on("error", () => {});
    };
    const session = await f.allocate();
    const controller = new AbortController();
    const route = `/api/voice/sessions/${session.sessionId}/refine?provider=auto`;
    const first = fetch(f.origin + route, {
      method: "POST",
      headers: {
        Authorization: "Bearer alice",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(refineBody),
      signal: controller.signal,
    }).catch(() => null);
    await expect.poll(() => entered).toBe(true);
    expect((await f.post(route, refineBody)).status).toBe(429);
    controller.abort();
    await first;
    f.behavior.http = undefined;
    await expect
      .poll(async () => {
        const response = await f.post(route, refineBody);
        await response.text();
        return response.status;
      })
      .toBe(200);
  });
  it("超量 SSE 不能以正常完整响应返回", async () => {
    const f = await start();
    f.behavior.http = (request, response) => {
      request.resume();
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end("data: " + "x".repeat(70000));
    };
    const session = await f.allocate();
    const result = f
      .post(
        `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
        refineBody,
      )
      .then((response) => response.text());
    await expect(result).rejects.toThrow();
  });
  it("供应商重定向不能把认证头带到新地址", async () => {
    const f = await start();
    let count = 0;
    f.behavior.http = (request, response) => {
      request.resume();
      count++;
      response.writeHead(307, {
        Location: f.gatewayOrigin + "/redirect-target",
      });
      response.end();
    };
    const session = await f.allocate();
    expect(
      (
        await f.post(
          `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
          refineBody,
        )
      ).status,
    ).toBe(502);
    expect(count).toBe(1);
  });
  it("票据哈希与账户令牌只保留在内存；关闭时清空", async () => {
    const f = await start();
    const store = new SpeechSessions(
      f.config,
      async () => ({
        ownerId: "alice",
        sessionId: "s",
        deviceId: "d",
        region: "cn",
        expiresAt: f.clock.value + 60000,
      }),
      () => f.clock.value,
    );
    const result = await store.allocate(sessionBody, "synthetic-account-token");
    const record = store.get(result.sessionId);
    expect(record.ticketHash).not.toBe(result.ticket);
    expect(record.ticketHash).toHaveLength(64);
    store.close();
    expect(record.token).toBe("");
    expect(record.ticketHash).toBeNull();
    expect(store.records.size).toBe(0);
  });
});
