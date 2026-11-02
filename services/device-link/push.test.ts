import { afterEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import {
  createServer as createHttp2Server,
  type Http2Session,
  type ServerHttp2Stream,
} from "node:http2";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import WebSocket from "ws";
import { createDeviceLinkService } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { Envelope } from "../../packages/device-link-protocol/src/index.ts";
import { parseNotificationResponseDeepLink } from "./upstream/pushRegistrationModel.ts";
import { PushStore } from "./push-store.ts";
import { DeviceLinkClient } from "../../packages/device-link/src/index.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const key = randomBytes(32);
const signingKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const payload = {
  category: "session-done" as const,
  title: "合成任务",
  body: "合成正文",
  deepLink: "/sessions/session1?deviceId=desktop",
  collapseId: "session1",
};
async function fixture(enabled = true, existing?: string) {
  const directory =
    existing ?? (await mkdtemp(path.join(tmpdir(), "olume-push-")));
  if (!existing)
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const tokens = new Map<string, CloudPrincipal>();
  const sessions = new Map<string, CloudPrincipal>();
  const token = (
    deviceId: string,
    ownerId = "owner",
    region: CloudPrincipal["region"] = "global",
    sessionId = `session-${ownerId}-${deviceId}`,
  ) => {
    const value = `synthetic-${sessionId}`;
    const principal = {
      deviceId,
      ownerId,
      region,
      sessionId,
      expiresAt: Date.now() + 60_000,
    };
    tokens.set(value, principal);
    sessions.set(sessionId, principal);
    return value;
  };
  const desktop = token("desktop");
  const phone = token("phone");
  const received: Array<{
    token: string;
    body: Record<string, unknown>;
    stream: ServerHttp2Stream;
  }> = [];
  let hold = false;
  let status = 200;
  let timestamp = Date.now() + 1000;
  const h2sessions = new Set<Http2Session>();
  const h2 = createHttp2Server();
  h2.on("session", (session) => {
    h2sessions.add(session);
    session.on("close", () => h2sessions.delete(session));
  });
  h2.on("stream", (stream, headers) => {
    let body = "";
    stream.on("error", () => undefined);
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      body += chunk;
    });
    stream.on("end", () => {
      received.push({
        token: String(headers[":path"]).slice("/3/device/".length),
        body: JSON.parse(body) as Record<string, unknown>,
        stream,
      });
      if (!hold) {
        stream.respond({ ":status": status });
        stream.end(
          status === 200
            ? ""
            : JSON.stringify({ reason: "Unregistered", timestamp }),
        );
      }
    });
  });
  h2.listen(0, "127.0.0.1");
  await once(h2, "listening");
  const address = h2.address();
  if (!address || typeof address === "string") throw new Error("无端口");
  cleanup.push(async () => {
    for (const session of h2sessions) session.destroy();
    await new Promise<void>((resolve) => h2.close(() => resolve()));
  });
  const service = createDeviceLinkService({
    dataDirectory: directory,
    region: "global",
    isSessionActive: (identity) =>
      [...sessions.values()].some(
        (saved) =>
          saved.ownerId === identity.ownerId &&
          saved.region === identity.region &&
          saved.deviceId === identity.deviceId &&
          saved.sessionId === identity.sessionId &&
          saved.expiresAt > Date.now(),
      ),
    maintenanceIntervalMs: 20,
    authenticate: async (value) => {
      const principal = tokens.get(value);
      if (!principal || !sessions.has(principal.sessionId))
        throw new Error("合成认证失败");
      return { ...principal };
    },
    revokeDeviceSessions: async (actor, deviceId) => {
      for (const [id, session] of sessions) {
        if (
          session.ownerId === actor.ownerId &&
          session.region === actor.region &&
          session.deviceId === deviceId
        )
          sessions.delete(id);
      }
    },
    push: {
      configuration: {
        enabled,
        applications: [
          {
            appVariant: "global",
            environment: "sandbox",
            topic: "org.olume.test",
            teamId: "TEAM123456",
            keyId: "KEY1234567",
            privateKey: signingKey,
          },
        ],
      },
      storageKey: key,
      testEndpoint: `http://127.0.0.1:${address.port}`,
      timeoutMs: 500,
      isSessionActive: async (identity) => {
        const current = sessions.get(identity.sessionId);
        return (
          !!current &&
          current.ownerId === identity.ownerId &&
          current.region === identity.region &&
          current.deviceId === identity.deviceId
        );
      },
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
  const httpAddress = server.address();
  if (!httpAddress || typeof httpAddress === "string")
    throw new Error("无端口");
  const origin = `http://127.0.0.1:${httpAddress.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(close);
  const api = (
    method = "PUT",
    body: unknown = {
      token: "ab".repeat(32),
      platform: "ios",
      provider: "apns",
      appVariant: "global",
      apnsEnv: "sandbox",
    },
    auth = phone,
  ) =>
    fetch(origin + "/api/device-link/push-token", {
      method,
      headers: {
        Authorization: `Bearer ${auth}`,
        "Content-Type": "application/json",
      },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });
  const connect = async (auth = desktop) => {
    const ws = new WebSocket(
      origin.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: `Bearer ${auth}` } },
    );
    const frames: Envelope[] = [];
    ws.on("message", (data) =>
      frames.push(JSON.parse(data.toString()) as Envelope),
    );
    ws.on("error", () => undefined);
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: "合成设备",
          platform: "darwin",
          appVersion: "test",
          busy: false,
          remoteControlEnabled: true,
        },
      }),
    );
    await vi.waitFor(() =>
      expect(frames.some((frame) => frame.kind === "hello-ack")).toBe(true),
    );
    return {
      frames,
      notify: (value: unknown = payload, id = randomUUID()) => {
        ws.send(JSON.stringify({ v: 1, kind: "notify", id, payload: value }));
        return id;
      },
    };
  };
  return {
    origin,
    directory,
    sessions,
    tokens,
    token,
    desktop,
    phone,
    api,
    connect,
    received,
    close,
    hold: (value = true) => {
      hold = value;
    },
    reply: (value: number, at = Date.now() + 1000) => {
      status = value;
      timestamp = at;
    },
    registration: (extra: Record<string, unknown> = {}) => ({
      token: "ab".repeat(32),
      platform: "ios",
      provider: "apns",
      appVariant: "global",
      apnsEnv: "sandbox",
      ...extra,
    }),
  };
}
const errorFor = (frames: Envelope[], id: string) =>
  frames.find((frame) => frame.kind === "relay-error" && frame.id === id)
    ?.payload;
describe("账户推送真实 HTTP/WS + 合成 APNs", () => {
  it("Given 原 DeviceLinkClient，Then 能力关闭不发帧、开启后实际送入合成 provider", async () => {
    for (const enabled of [false, true]) {
      const f = await fixture(enabled);
      if (enabled) await f.api();
      const client = new DeviceLinkClient({
        getWsUrl: () =>
          f.origin.replace("http:", "ws:") + "/api/device-link/ws",
        getToken: async () => f.desktop,
        getHello: () => ({
          deviceName: "合成桌面",
          platform: "darwin",
          appVersion: "test",
          busy: false,
          remoteControlEnabled: true,
        }),
        createWebSocket: (url, headers) => new WebSocket(url, { headers }),
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      });
      cleanup.push(async () => {
        client.stop();
      });
      client.start();
      await vi.waitFor(() => expect(client.getStatus()).toBe("online"));
      expect(client.sendNotify(payload)).toBe(enabled);
      if (enabled) await vi.waitFor(() => expect(f.received).toHaveLength(1));
      else expect(f.received).toHaveLength(0);
      client.stop();
    }
  });
  it("Given 无配置，Then 不声明能力且注册明确不支持", async () => {
    const f = await fixture(false);
    expect((await f.api()).status).toBe(501);
    const client = await f.connect();
    expect(
      client.frames.find((frame) => frame.kind === "hello-ack")?.payload,
    ).toMatchObject({ capabilities: [] });
    const id = client.notify();
    await vi.waitFor(() =>
      expect(errorFor(client.frames, id)).toMatchObject({
        code: "BAD_REQUEST",
      }),
    );
    expect(f.received).toHaveLength(0);
    expect(await readdir(f.directory)).not.toContain("push-tokens.enc");
  });
  it("Given 注册手机，When notify，Then 同账户发送、成功无ACK，原手机解析器可打开深链", async () => {
    const f = await fixture();
    expect((await f.api()).status).toBe(204);
    const client = await f.connect();
    expect(
      client.frames.find((frame) => frame.kind === "hello-ack")?.payload,
    ).toMatchObject({ capabilities: ["notify"] });
    client.notify();
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    const body = f.received[0]!.body;
    expect(body).toMatchObject({
      category: "session-done",
      deepLink: payload.deepLink,
      aps: { alert: { title: payload.title, body: payload.body } },
    });
    expect(
      parseNotificationResponseDeepLink({
        notification: { request: { trigger: { payload: body } } },
      }),
    ).toBe(payload.deepLink);
    expect(
      client.frames.filter((frame) => frame.kind === "relay-error"),
    ).toEqual([]);
  });
  it("Given 同 token 换账号，Then 旧账户失去注册且旧会话 DELETE 不删除新归属", async () => {
    const f = await fixture();
    await f.api();
    const otherPhone = f.token("phone", "other");
    await f.api("PUT", f.registration(), otherPhone);
    expect((await f.api("DELETE", null)).status).toBe(204);
    const old = await f.connect();
    old.notify();
    const other = await f.connect(f.token("desktop", "other"));
    other.notify();
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    expect(f.received[0]!.token).toBe("ab".repeat(32));
  });
  it("Given 同设备新 session 注册，Then 旧 session/token 定向删除不可越界", async () => {
    const f = await fixture();
    await f.api();
    const next = f.token("phone", "owner", "global", "new-phone-session");
    await f.api("PUT", f.registration({ token: "cd".repeat(32) }), next);
    await f.api("DELETE", { token: "cd".repeat(32) }, f.phone);
    await f.api("DELETE", { token: "ab".repeat(32) }, next);
    const client = await f.connect();
    client.notify();
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    expect(f.received[0]!.token).toBe("cd".repeat(32));
    await f.api("DELETE", null, next);
    client.notify({ ...payload, title: "第二次" });
    expect(
      new PushStore(f.directory, key).targets(f.tokens.get(f.desktop)!),
    ).toHaveLength(0);
  });
  it("Given 隐藏预览，Then 不向 provider 暴露正文/标题/头像", async () => {
    const f = await fixture();
    await f.api("PUT", f.registration({ preview: false }));
    const client = await f.connect();
    client.notify({
      ...payload,
      sender: { id: "bot1", avatar: { kind: "symbol", value: "🐸" } },
    });
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    expect(JSON.stringify(f.received[0]!.body)).not.toContain("合成正文");
    expect(f.received[0]!.body).toMatchObject({
      aps: { alert: { title: "OLUME" } },
    });
    expect(f.received[0]!.body.sender).toBeUndefined();
  });
  it("Given targetDeviceId、异账户和发送者自己的注册，Then 仅选中同账户目标", async () => {
    const f = await fixture();
    await f.api();
    await f.api("PUT", f.registration({ token: "cd".repeat(32) }), f.desktop);
    await f.api(
      "PUT",
      f.registration({ token: "ef".repeat(32) }),
      f.token("other", "outsider"),
    );
    const client = await f.connect();
    client.notify({ ...payload, targetDeviceId: "phone" });
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    expect(f.received[0]!.token).toBe("ab".repeat(32));
  });
  it("Given 接收会话撤销，Then 后续不发且回收注册", async () => {
    const f = await fixture();
    await f.api();
    f.sessions.delete(f.tokens.get(f.phone)!.sessionId);
    const client = await f.connect();
    client.notify();
    await vi.waitFor(() =>
      expect(
        new PushStore(f.directory, key).targets(f.tokens.get(f.desktop)!)
          .length,
      ).toBe(0),
    );
    expect(f.received).toHaveLength(0);
  });
  it("Given 已登记的手机设备，When 账户入口移除设备，Then 同步清理推送注册", async () => {
    const f = await fixture();
    await f.api();
    await f.connect(f.phone);
    const removed = await fetch(f.origin + "/api/device-link/devices/phone", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.desktop}` },
    });
    expect(removed.status).toBe(200);
    expect(
      new PushStore(f.directory, key).targets(f.tokens.get(f.desktop)!),
    ).toHaveLength(0);
  });
  it("Given 重启与原 JWT 缺失，Then 仅依赖真实会话回查恢复注册，文件不含 token/正文/JWT", async () => {
    const f = await fixture();
    await f.api();
    const encrypted = await readFile(path.join(f.directory, "push-tokens.enc"));
    for (const sensitive of ["ab".repeat(32), f.phone, "合成正文", "owner"])
      expect(encrypted.includes(Buffer.from(sensitive))).toBe(false);
    expect(() => new PushStore(f.directory, randomBytes(32))).toThrow(
      "PUSH_STORAGE_INVALID",
    );
    await f.close();
    const restored = await fixture(true, f.directory);
    restored.tokens.delete(restored.phone);
    const client = await restored.connect();
    client.notify();
    await vi.waitFor(() => expect(restored.received).toHaveLength(1));
  });
  it("Given 重复帧/篡改同一 id，Then 已接受目标不重复且篡改 BAD_REQUEST", async () => {
    const f = await fixture();
    await f.api();
    const client = await f.connect();
    const id = client.notify();
    client.notify(payload, id);
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    client.notify(payload, id);
    client.notify({ ...payload, body: "篡改" }, id);
    await vi.waitFor(() =>
      expect(errorFor(client.frames, id)).toMatchObject({
        code: "BAD_REQUEST",
      }),
    );
    expect(f.received).toHaveLength(1);
  });
  it("Given provider 410，Then 按注册时间回收；旧时间响应保留新登记", async () => {
    const f = await fixture();
    await f.api();
    f.reply(410, 1);
    const client = await f.connect();
    const old = client.notify();
    await vi.waitFor(() =>
      expect(errorFor(client.frames, old)).toMatchObject({ code: "INTERNAL" }),
    );
    expect(
      new PushStore(f.directory, key).targets(f.tokens.get(f.desktop)!),
    ).toHaveLength(1);
    f.reply(410);
    const current = client.notify();
    await vi.waitFor(() =>
      expect(errorFor(client.frames, current)).toMatchObject({
        code: "INTERNAL",
      }),
    );
    expect(
      new PushStore(f.directory, key).targets(f.tokens.get(f.desktop)!),
    ).toHaveLength(0);
  });
  it("Given 在途 provider，When DELETE/停机，Then 取消且不遗留连接", async () => {
    const f = await fixture();
    await f.api();
    f.hold();
    const client = await f.connect();
    client.notify();
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    expect((await f.api("DELETE", null)).status).toBe(204);
    await vi.waitFor(() => expect(f.received[0]!.stream.closed).toBe(true));
    await f.close();
  });
  it("Given 正在发送的旧注册，When token轮换，Then 旧请求取消且新注册保留", async () => {
    const f = await fixture();
    await f.api();
    f.hold();
    const client = await f.connect();
    client.notify();
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    await f.api("PUT", f.registration({ token: "cd".repeat(32) }));
    await vi.waitFor(() => expect(f.received[0]!.stream.closed).toBe(true));
    expect(
      new PushStore(f.directory, key).targets(f.tokens.get(f.desktop)!)[0]
        ?.token,
    ).toBe("cd".repeat(32));
    f.hold(false);
    client.notify();
    await vi.waitFor(() => expect(f.received).toHaveLength(2));
    expect(f.received[1]!.token).toBe("cd".repeat(32));
  });
  it("Given 未支持FCM/未配置variant/非法body/跨区，Then 返回明确失败", async () => {
    const f = await fixture();
    expect(
      (
        await f.api(
          "PUT",
          f.registration({ platform: "android", provider: "fcm" }),
        )
      ).status,
    ).toBe(501);
    expect(
      (await f.api("PUT", f.registration({ appVariant: "cn" }))).status,
    ).toBe(501);
    expect(
      (await f.api("PUT", f.registration({ token: "not/hex" }))).status,
    ).toBe(400);
    expect(
      (await f.api("PUT", f.registration(), f.token("cn", "owner", "cn")))
        .status,
    ).toBe(401);
  });
  it("Given 非法深链/长度/头像/目的设备冒名，Then BAD_REQUEST 不触达 provider", async () => {
    const f = await fixture();
    await f.api();
    const client = await f.connect();
    for (const patch of [
      { deepLink: "https://evil.invalid" },
      { deepLink: "/sessions/x?deviceId=another" },
      { deepLink: "/sessions/%zz?deviceId=desktop" },
      { title: "x".repeat(121) },
      {
        sender: {
          id: "bot",
          avatar: { kind: "url", value: "https://evil.invalid" },
        },
      },
    ]) {
      const id = client.notify({ ...payload, ...patch });
      await vi.waitFor(() =>
        expect(errorFor(client.frames, id)).toMatchObject({
          code: "BAD_REQUEST",
        }),
      );
    }
    expect(f.received).toHaveLength(0);
  });
  it("Given 超过 owner 频率，Then RATE_LIMITED 有界", async () => {
    const f = await fixture();
    const client = await f.connect();
    let last = "";
    for (let i = 0; i < 21; i++) last = client.notify();
    await vi.waitFor(() =>
      expect(errorFor(client.frames, last)).toMatchObject({
        code: "RATE_LIMITED",
      }),
    );
    expect(f.received).toHaveLength(0);
  });
  it("Given 通信通知的头像，Then 原生扩展字段正确且总载荷保持4KiB", async () => {
    const f = await fixture();
    await f.api();
    const client = await f.connect();
    client.notify({
      ...payload,
      sender: { id: "bot", avatar: { kind: "symbol", value: "🐸" } },
    });
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    expect(f.received[0]!.body).toMatchObject({
      aps: { "mutable-content": 1 },
      sender: { id: "bot" },
    });
    expect(
      Buffer.byteLength(JSON.stringify(f.received[0]!.body)),
    ).toBeLessThanOrEqual(4096);
    const deepLink = (
      "/sessions/" +
      "s".repeat(200) +
      "?deviceId=desktop&resourceCollectionId=teammates&resourceKind=bot&resourceId="
    ).padEnd(512, "b");
    const id = client.notify({
      ...payload,
      title: "汉".repeat(120),
      body: "汉".repeat(240),
      deepLink,
      sender: {
        id: '"'.repeat(128),
        avatar: { kind: "jpeg", value: "A".repeat(2048) },
      },
    });
    await vi.waitFor(() =>
      expect(errorFor(client.frames, id)).toMatchObject({
        code: "BAD_REQUEST",
      }),
    );
    expect(f.received).toHaveLength(1);
  });
});
