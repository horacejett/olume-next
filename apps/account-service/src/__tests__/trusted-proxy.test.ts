import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { request, type Server } from "node:http";
import { createAccountHttpServer } from "../http-server.ts";
import { createAccountService } from "../service.ts";
import { createNewApiAdapter } from "../new-api.ts";
import { createStateStore } from "../store.ts";
import { digest } from "../sessions.ts";
import { resolveRequestAddress } from "../request-address.ts";

const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }
});
const authorize = "/api/auth/account/authorize?" + new URLSearchParams({
  client_type: "mobile", device_id: "synthetic-device", client_state: "synthetic-state",
  code_challenge_method: "S256", code_challenge: digest("synthetic-verifier"), redirect_uri: "olumecn://auth",
});
async function fixture(trustLoopbackProxy?: boolean, rateLimited = false, host = "127.0.0.1") {
  const publicUrl = "https://account.test.invalid";
  const handle = rateLimited ? createAccountService({
    publicUrl, region: "cn", store: createStateStore(), signingKey: new Uint8Array(32).fill(1),
    gateway: createNewApiAdapter({ region: "cn", tokenNamespace: "olume-synthetic" }),
  }) : async (_request: Request, address: string) => Response.json({ address });
  const server = createAccountHttpServer({ publicUrl, handle, trustLoopbackProxy });
  servers.push(server);
  server.listen(0, host);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("合成监听未就绪");
  const origin = `http://${host === "::1" ? "[::1]" : host}:${address.port}`;
  // 使用原始 header 数组，确保相同/不同大小写的重复字段实际经过 Node HTTP parser。
  const send = (headers: string[] = []) => new Promise<{ status: number; text: string; retryAfter?: string }>((resolve, reject) => {
    const req = request(origin + (rateLimited ? authorize : "/"), {
      headers: ["Host", new URL(origin).host, "Connection", "close", ...headers],
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode!, text, retryAfter: response.headers["retry-after"] }));
      response.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("合成请求超时")));
    req.end();
  });
  return { server, send };
}

describe("真实 HTTP 回环代理来源", () => {
  it("默认关闭，伪造 X-Real-IP/XFF/Forwarded 仍使用 socket 来源", async () => {
    const f = await fixture();
    expect(JSON.parse((await f.send(["X-Real-IP", "198.51.100.1", "X-Forwarded-For", "203.0.113.1", "Forwarded", "for=203.0.113.2"])).text))
      .toEqual({ address: "127.0.0.1" });
  });

  it.each(["127.0.0.1", "::1"])("显式开启且 %s 精确回环时只使用单一 X-Real-IP", async (host) => {
    const f = await fixture(true, false, host);
    expect(JSON.parse((await f.send(["x-rEaL-iP", "198.51.100.1", "X-Forwarded-For", "203.0.113.9"])).text))
      .toEqual({ address: "198.51.100.1" });
    expect(JSON.parse((await f.send(["X-Real-IP", "2001:0DB8:0000:0000:0000:0000:0000:0001"])).text))
      .toEqual({ address: "2001:db8::1" });
  });

  it("重复/逗号/非法值和只有 XFF 都回退到 socket，不选择其中一个值", async () => {
    const f = await fixture(true);
    const invalid = ["", "198.51.100.1, 203.0.113.2", "unknown", "198.51.100.1:123", "[2001:db8::1]",
      "fe80::1%en0", "127.000.0.1", "https://example.invalid", "for=198.51.100.1"];
    const headers = [
      ...invalid.map((value) => ["X-Real-IP", value]),
      ["X-Real-IP", "198.51.100.1", "X-Real-IP", "198.51.100.1"],
      ["X-Real-IP", "198.51.100.1", "x-real-ip", "203.0.113.2"],
      ["X-Real-IP", "198.51.100.1", ...Array.from({ length: 70 }, (_, index) => [`X-Synthetic-${index}`, "test"]).flat(), "X-Real-IP", "203.0.113.2"],
      ["X-Forwarded-For", "198.51.100.1"], [],
    ];
    for (const values of headers)
      expect(JSON.parse((await f.send(values)).text)).toEqual({ address: "127.0.0.1" });
  });

  it("公网、其他回环和映射 socket 地址都不能冒充确切的受信代理", () => {
    for (const remoteAddress of ["203.0.113.1", "127.0.0.2", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1", undefined]) {
      expect(resolveRequestAddress({ trustLoopbackProxy: true, listenAddress: "127.0.0.1", remoteAddress,
        rawHeaders: ["X-Real-IP", "198.51.100.1"] })).toBe(remoteAddress ?? "unknown");
    }
  });

  it("达到 Node header 数量上限时不再信任可能截断的字段集合", async () => {
    const f = await fixture(true);
    const headers = ["X-Real-IP", "198.51.100.1", ...Array.from({ length: 60 }, (_, index) => [`X-Synthetic-${index}`, "test"]).flat()];
    // 加上发送器的 Host/Connection 分别为 63 和 64 个字段。
    expect(JSON.parse((await f.send(headers)).text)).toEqual({ address: "198.51.100.1" });
    expect(JSON.parse((await f.send([...headers, "X-One-More", "test"])).text)).toEqual({ address: "127.0.0.1" });
  });

  it("监听端必须确切回环；HTTP 桥核对实际 listener，不仅相信开关或 socket", async () => {
    for (const listenAddress of ["0.0.0.0", "::", "localhost", "127.0.0.2", "::ffff:127.0.0.1", undefined]) {
      expect(resolveRequestAddress({ trustLoopbackProxy: true, listenAddress, remoteAddress: "127.0.0.1",
        rawHeaders: ["X-Real-IP", "198.51.100.1"] })).toBe("127.0.0.1");
    }
    const f = await fixture(true);
    // 实际只绑定 loopback；模拟误接线的通配 listener 元数据，避免测试暴露公网端口。
    vi.spyOn(f.server, "address").mockReturnValue({ address: "0.0.0.0", family: "IPv4", port: 1 });
    expect(JSON.parse((await f.send(["X-Real-IP", "198.51.100.1"])).text)).toEqual({ address: "127.0.0.1" });
  });

  it("同一 IP 用尽原授权桶后返回 429，另一个 IP 独立；IPv6 等价写法不拆桶", async () => {
    const f = await fixture(true, true);
    for (let i = 0; i < 60; i++)
      expect((await f.send(["X-Real-IP", "2001:db8::1"])).status).toBe(200);
    const limited = await f.send(["X-Real-IP", "2001:0DB8:0:0:0:0:0:1", "X-Forwarded-For", "203.0.113.7"]);
    expect(limited).toMatchObject({ status: 429, retryAfter: "600" });
    expect(JSON.parse(limited.text)).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect((await f.send(["X-Real-IP", "2001:db8::2"])).status).toBe(200);
  });

  it("默认关闭时更换头无法逃逸同一 socket 桶；开启后的坏头也共用回退桶", async () => {
    const off = await fixture(false, true);
    for (let i = 0; i < 60; i++)
      expect((await off.send(["X-Real-IP", `198.51.100.${i + 1}`])).status).toBe(200);
    expect((await off.send(["X-Real-IP", "203.0.113.1"])).status).toBe(429);
    const on = await fixture(true, true);
    for (let i = 0; i < 60; i++)
      expect((await on.send(["X-Forwarded-For", `198.51.100.${i + 1}`])).status).toBe(200);
    expect((await on.send(["X-Real-IP", "198.51.100.1", "X-Real-IP", "203.0.113.1"])).status).toBe(429);
    expect((await on.send(["X-Real-IP", "not-an-ip"])).status).toBe(429);
    expect((await on.send(["X-Real-IP", "198.51.100.1"])).status).toBe(200);
  });
});
