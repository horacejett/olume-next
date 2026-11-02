import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingHttpHeaders } from "node:http2";
import { once } from "node:events";
import { generateKeyPairSync, verify } from "node:crypto";
import {
  ApnsProvider,
  parsePushConfiguration,
  readPushConfiguration,
  type ApnsApplication,
} from "./apns.ts";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const application: ApnsApplication = {
  appVariant: "global",
  environment: "sandbox",
  topic: "org.olume.test",
  teamId: "TEAM123456",
  keyId: "KEY1234567",
  privateKey: pair.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString(),
};
async function fixture(timeoutMs = 1000) {
  let status = 200;
  let response: unknown = {};
  let hold = false;
  let now = Date.now();
  const requests: Array<{ headers: IncomingHttpHeaders; body: string }> = [];
  const server = createServer();
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.on("error", () => undefined);
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      body += chunk;
    });
    stream.on("end", () => {
      requests.push({ headers, body });
      if (!hold) {
        stream.respond({ ":status": status });
        stream.end(status === 200 ? "" : JSON.stringify(response));
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无测试端口");
  const provider = new ApnsProvider([application], {
    testEndpoint: `http://127.0.0.1:${address.port}`,
    timeoutMs,
    now: () => now,
  });
  cleanup.push(async () => {
    provider.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const send = (overrides: Partial<Parameters<ApnsProvider["send"]>[0]> = {}) =>
    provider.send({
      appVariant: "global",
      environment: "sandbox",
      token: "ab".repeat(32),
      payload: '{"aps":{"alert":{"title":"合成通知"}}}',
      collapseId: "collapse",
      signal: new AbortController().signal,
      authorize: async () => true,
      ...overrides,
    });
  return {
    requests,
    provider,
    send,
    time: (value: number) => {
      now += value;
    },
    reply: (value: number, body: unknown = {}) => {
      status = value;
      response = body;
    },
    hold: () => {
      hold = true;
    },
  };
}
describe("APNs 合成 HTTP2 provider", () => {
  it("Given 未启用或非法密钥，Then 默认关闭并拒绝误配置", () => {
    expect(readPushConfiguration()).toBeUndefined();
    expect(parsePushConfiguration({ enabled: false })).toBeUndefined();
    expect(() =>
      parsePushConfiguration({
        enabled: true,
        applications: [{ ...application, privateKey: "not a key" }],
      }),
    ).toThrow("PUSH_CONFIG_INVALID");
    expect(
      () =>
        new ApnsProvider([application], {
          testEndpoint: "http://apple.invalid",
        }),
    ).toThrow("PUSH_TEST_ENDPOINT_INVALID");
  });
  it("Given 有效配置，When 发送，Then HTTP2/ES256/主题与 alert 请求符合合同且令牌复用", async () => {
    const f = await fixture();
    expect(await f.send()).toEqual({ status: 200 });
    await f.send();
    const headers = f.requests[0]!.headers;
    expect(headers[":path"]).toBe("/3/device/" + "ab".repeat(32));
    expect(headers["apns-topic"]).toBe(application.topic);
    expect(headers["apns-push-type"]).toBe("alert");
    expect(headers["apns-priority"]).toBe("10");
    expect(headers["apns-expiration"]).toBe("0");
    const jwt = String(headers.authorization).slice(7);
    const [header, body, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      alg: "ES256",
      kid: application.keyId,
    });
    expect(JSON.parse(Buffer.from(body!, "base64url").toString()).iss).toBe(
      application.teamId,
    );
    expect(
      verify(
        "sha256",
        Buffer.from(`${header}.${body}`),
        { key: pair.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
    expect(f.requests[1]!.headers.authorization).toBe(headers.authorization);
    f.time(46 * 60_000);
    await f.send();
    expect(f.requests[2]!.headers.authorization).not.toBe(
      headers.authorization,
    );
  });
  it.each([400, 403, 410, 429, 500, 503])(
    "Given provider 返回 %s，Then 不伪报200且不自动重试",
    async (status) => {
      const f = await fixture();
      f.reply(status, {
        reason: status === 410 ? "Unregistered" : "Failure",
        timestamp: 12345,
      });
      expect((await f.send()).status).toBe(status);
      expect(f.requests).toHaveLength(1);
      if ([403, 429, 500, 503].includes(status)) {
        await expect(f.send()).rejects.toThrow();
        expect(f.requests).toHaveLength(1);
      }
    },
  );
  it("Given 认证悬挂或 provider 悬挂，Then 超时关闭且无真实网络回退", async () => {
    const f = await fixture(100);
    await expect(
      f.send({ authorize: () => new Promise<boolean>(() => {}) }),
    ).rejects.toThrow("INTERNAL");
    expect(f.requests).toHaveLength(0);
    f.hold();
    await expect(f.send()).rejects.toThrow("INTERNAL");
    expect(f.requests).toHaveLength(1);
  });
  it("Given 取消或归属失效，Then 请求不提交/在途关闭", async () => {
    const f = await fixture();
    await expect(f.send({ authorize: async () => false })).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
    f.hold();
    const controller = new AbortController();
    const result = f
      .send({ signal: controller.signal })
      .catch((error) => error);
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    controller.abort();
    expect(await result).toMatchObject({ code: "INTERNAL" });
  });
  it("Given 载荷或 token 超限，Then 不触达 provider", async () => {
    const f = await fixture();
    await expect(f.send({ payload: "x".repeat(4097) })).rejects.toThrow(
      "BAD_REQUEST",
    );
    await expect(f.send({ token: "../token" })).rejects.toThrow("BAD_REQUEST");
    expect(f.requests).toHaveLength(0);
  });
  it("Given 16个待认证请求，Then 第17个限流且关闭释放全部", async () => {
    const f = await fixture();
    const pending = Array.from({ length: 16 }, () =>
      f
        .send({ authorize: () => new Promise<boolean>(() => {}) })
        .catch((error) => error),
    );
    await expect(f.send()).rejects.toThrow("RATE_LIMITED");
    f.provider.close();
    expect(
      (await Promise.all(pending)).every(
        (result) => result.code === "INTERNAL",
      ),
    ).toBe(true);
    expect(f.requests).toHaveLength(0);
  });
  it("Given provider异常超长响应，Then 关闭流且不接受伪结果", async () => {
    const f = await fixture();
    f.reply(500, { reason: "x".repeat(5000) });
    await expect(f.send()).rejects.toThrow("INTERNAL");
  });
});
