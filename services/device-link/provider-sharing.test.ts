import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import WebSocket from "ws";
import { createDeviceLinkService } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { createProviderShareApi } from "../../packages/device-link/src/providerShareApi.ts";
import {
  DeviceLinkClient,
  type InvokePayload,
} from "../../packages/device-link/src/index.ts";
import { providerShareHostPeer } from "../../packages/device-link/src/providerSharePeer.ts";
import type { Envelope } from "../../packages/device-link-protocol/src/index.ts";
import type { State } from "./provider-share-state.ts";
import { ProviderSharing } from "./provider-sharing.ts";

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const scopeCapability = "provider-share-v1";

async function fixture() {
  let now = Date.now();
  const directory = await mkdtemp(path.join(tmpdir(), "olume-sharing-"));
  closes.push(() => rm(directory, { recursive: true, force: true }));
  const keys = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "synthetic" };
  const issuer = "https://synthetic.invalid";
  const sessions = new Map<string, CloudPrincipal>();
  const actor = (ownerId: string, deviceId: string) => {
    const value = {
      ownerId,
      deviceId,
      sessionId: ownerId + ":" + deviceId,
      region: "global" as const,
      expiresAt: Date.now() + 3600_000,
    };
    sessions.set(value.sessionId, value);
    return value;
  };
  const host = actor("owner", "desktop"),
    guest = actor("guest", "desktop"),
    sibling = actor("owner", "sibling"),
    outsider = actor("outsider", "desktop");
  const options = {
    dataDirectory: directory,
    region: "global" as const,
    authenticate: async (token: string) => {
      const result = sessions.get(token);
      if (!result) throw Error("UNAUTHORIZED");
      return { ...result };
    },
    revokeDeviceSessions: async (who: CloudPrincipal, deviceId: string) => {
      for (const [id, value] of sessions)
        if (value.ownerId === who.ownerId && value.deviceId === deviceId)
          sessions.delete(id);
    },
    providerSharing: {
      publicBaseUrl: "https://sharing.example.invalid",
      now: () => now,
      identity: {
        issuer,
        readKeys: () => ({ keys: [jwk] }),
        readSubject: async (who: CloudPrincipal) => {
          if (!sessions.has(who.sessionId)) throw Error("UNAUTHORIZED");
          return "membership:" + who.ownerId;
        },
      },
    },
  };
  let service = createDeviceLinkService(options);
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
  closes.push(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const raw = (
    who: CloudPrincipal,
    url: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch(base + url, {
      method,
      headers: {
        Authorization: `Bearer ${who.sessionId}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const api = (who: CloudPrincipal) =>
    createProviderShareApi({
      captureScope: () => ({ isCurrent: () => true }),
      request: async (url, input) => {
        const response = await raw(who, url, input.body, input.method);
        const result = await response.json();
        if (!response.ok) throw Error(JSON.stringify(result));
        return result;
      },
    });
  const card = async (
    who: CloudPrincipal,
    purpose: string,
    nonce: string,
    overrides: Record<string, unknown> = {},
  ) =>
    new SignJWT({
      typ: "identity-card",
      name: who.ownerId,
      picture: null,
      region: who.region,
      purpose,
      nonce,
      ...overrides,
    })
      .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
      .setIssuer(issuer)
      .setAudience("cindy-provider-share")
      .setSubject("membership:" + who.ownerId)
      .setIssuedAt(Math.floor(now / 1000))
      .setExpirationTime(Math.floor(now / 1000) + 300)
      .sign(keys.privateKey);
  const link = async () =>
    api(host).createLink({
      providerId: "provider",
      providerLabel: "Shared provider",
      deviceName: "Shared computer",
      identityCard: await card(
        host,
        "share-link",
        digest(host.deviceId + ":provider"),
      ),
    });
  const apply = async (invitation: string, who = guest) =>
    api(who).sendRequest(
      invitation,
      await card(who, "share-request", digest(invitation)),
    );
  const connect = async (
    who: CloudPrincipal,
    capabilities = [scopeCapability],
  ) => {
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: `Bearer ${who.sessionId}` } },
    );
    const messages: unknown[] = [];
    ws.on("message", (bytes) => messages.push(JSON.parse(bytes.toString())));
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: who.deviceId,
          platform: "darwin",
          appVersion: "test",
          remoteControlEnabled: true,
          busy: false,
          capabilities,
        },
      }),
    );
    await next(ws, messages, "hello-ack");
    return { ws, messages };
  };
  return {
    directory,
    base,
    host,
    guest,
    sibling,
    outsider,
    options,
    sessions,
    actor,
    api,
    raw,
    card,
    link,
    apply,
    connect,
    clock(milliseconds: number) {
      now += milliseconds;
    },
    async restart() {
      await service.close();
      service = createDeviceLinkService(options);
    },
  };
}
async function next(
  ws: WebSocket,
  messages: unknown[],
  kind: string,
): Promise<Record<string, unknown>> {
  const take = () => {
    const index = messages.findIndex(
      (value) => (value as { kind?: string }).kind === kind,
    );
    return index < 0
      ? undefined
      : (messages.splice(index, 1)[0] as Record<string, unknown>);
  };
  const ready = take();
  if (ready) return ready;
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      ws.off("message", receive);
    };
    const receive = () => {
      const value = take();
      if (value) {
        finish();
        resolve(value);
      }
    };
    const timer = setTimeout(() => {
      finish();
      reject(Error("未收到合成帧 " + kind));
    }, 2000);
    ws.on("message", receive);
  });
}

describe("供应商分享 / 原消费者真实 HTTP 与多账户 WS", () => {
  it("Given 未登录浏览器，Then 公开页面可达而分享数据仍需认证", async () => {
    const f = await fixture();
    const page = await fetch(f.base + "/provider-share/join");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(
      "connect-src 'none'",
    );
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).toContain("olume-next://provider-share/join");
    expect(
      (await fetch(f.base + "/api/device-link/provider-shares")).status,
    ).toBe(401);
    expect(
      (
        await fetch(f.base + "/api/device-link/provider-shares/x/preview", {
          method: "POST",
        })
      ).status,
    ).toBe(403);
    expect(
      (await fetch(f.base + "/provider-share/join", { method: "HEAD" })).status,
    ).toBe(200);
  });
  it("Given 独立账号，When 申请→O批准→受限连接→移除，Then 实际可达且撤销后拒绝", async () => {
    const f = await fixture();
    const link = await f.link();
    expect(link.linkId).toBe(digest(link.invitation));
    expect((await f.api(f.guest).preview(link.invitation)).state).toBe(
      "unused",
    );
    const request = await f.apply(link.invitation);
    expect(request.status).toBe("pending");
    expect(request.pairingCode).toMatch(/^\d{4}$/);
    expect(await f.api(f.guest).listReceived()).toEqual([]);
    const owned = await f.api(f.host).listOwned();
    expect(owned[0]?.requests[0]?.linkId).toBe(link.linkId);
    const admitted = await f.api(f.host).approve(request.requestId);
    expect((await f.api(f.guest).getRequest(request.requestId)).status).toBe(
      "approved",
    );
    expect((await f.api(f.guest).listReceived())[0]?.status).toBe("active");
    const host = await f.connect(f.host),
      guest = await f.connect(f.guest);
    const frame = {
      v: 1,
      kind: "link-open",
      id: "link",
      dst: f.host.deviceId,
      providerShare: {
        shareId: admitted.shareId,
        target: { role: "host" },
        source: { role: "host" },
      },
      payload: {},
    };
    guest.ws.send(JSON.stringify(frame));
    expect(
      (await next(host.ws, host.messages, "link-open")).providerShare,
    ).toEqual({
      shareId: admitted.shareId,
      target: { role: "host" },
      source: { role: "guest", memberId: admitted.memberId },
    });
    await f.api(f.host).setMember(admitted.memberId, "remove");
    guest.ws.send(JSON.stringify({ ...frame, id: "after-remove" }));
    expect(
      (await next(guest.ws, guest.messages, "relay-error")).payload,
    ).toMatchObject({ code: "DEVICE_OFFLINE" });
    const bytes = await readFile(
      path.join(f.directory, "provider-shares.json"),
      "utf8",
    );
    expect(bytes).not.toContain(link.invitation);
    expect(bytes).not.toContain("eyJ");
    await f.restart();
    expect(await f.api(f.guest).listReceived()).toEqual([]);
  });

  it("Given 名片使用真实会员ID，Then 拒绝其他账号、用途、nonce、区域及非法签名", async () => {
    const f = await fixture(),
      nonce = digest(f.host.deviceId + ":provider");
    const body = {
      providerId: "provider",
      providerLabel: "Shared",
      deviceName: "Computer",
    };
    const cards = [
      await f.card(f.outsider, "share-link", nonce),
      await f.card(f.host, "share-request", nonce),
      await f.card(f.host, "share-link", "wrong"),
      await f.card(f.host, "share-link", nonce, { region: "cn" }),
      await f.card(f.host, "share-link", nonce, { typ: "access" }),
      "broken.jwt.signature",
    ];
    for (const identityCard of cards) {
      const response = await f.raw(
        f.host,
        "/api/device-link/provider-shares/links",
        { ...body, identityCard },
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "PROVIDER_SHARE_IDENTITY_INVALID" },
      });
    }
    const expired = await f.card(f.host, "share-link", nonce);
    f.clock(301_000);
    expect(
      (
        await f.raw(f.host, "/api/device-link/provider-shares/links", {
          ...body,
          identityCard: expired,
        })
      ).status,
    ).toBe(400);
    expect(await f.api(f.host).listOwned()).toEqual([]);
  });

  it("Given 异步名片校验中会话被撤销，Then 不提交链接", async () => {
    const f = await fixture(),
      original = f.options.providerSharing.identity.readSubject;
    f.options.providerSharing.identity.readSubject = async (who) => {
      const sub = await original(who);
      f.sessions.delete(who.sessionId);
      return sub;
    };
    await expect(f.link()).rejects.toThrow("UNAUTHORIZED");
    f.sessions.set(f.host.sessionId, f.host);
    expect(await f.api(f.host).listOwned()).toEqual([]);
  });

  it("Given 同账号其他设备和第三方，Then 不能审批、查看申请或变更成员", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation);
    await expect(f.api(f.sibling).approve(request.requestId)).rejects.toThrow(
      "PROVIDER_SHARE_NOT_HOST_DEVICE",
    );
    await expect(f.api(f.outsider).approve(request.requestId)).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(f.api(f.host).getRequest(request.requestId)).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(
      f.api(f.outsider).getRequest(request.requestId),
    ).rejects.toThrow("NOT_FOUND");
    await expect(f.api(f.host).preview(link.invitation)).rejects.toThrow(
      "PROVIDER_SHARE_SELF",
    );
    expect(await f.api(f.sibling).listOwned()).toEqual([]);
    const admitted = await f.api(f.host).approve(request.requestId);
    await expect(
      f.api(f.sibling).setMember(admitted.memberId, "remove"),
    ).rejects.toThrow("PROVIDER_SHARE_NOT_HOST_DEVICE");
    await expect(f.api(f.outsider).leave(admitted.memberId)).rejects.toThrow(
      "NOT_FOUND",
    );
  });

  it.each(["reject", "withdraw"] as const)(
    "Given 待审批，When %s，Then 链接不可再用且不产生权限",
    async (action) => {
      const f = await fixture(),
        link = await f.link(),
        request = await f.apply(link.invitation);
      if (action === "reject") await f.api(f.host).reject(request.requestId);
      else await f.api(f.guest).withdraw(request.requestId);
      await expect(f.apply(link.invitation)).rejects.toThrow(
        "PROVIDER_SHARE_LINK_USED",
      );
      await expect(f.api(f.host).approve(request.requestId)).rejects.toThrow(
        "CONFLICT",
      );
      expect(await f.api(f.guest).listReceived()).toEqual([]);
      await f.restart();
      expect((await f.api(f.guest).getRequest(request.requestId)).status).toBe(
        action === "reject" ? "rejected" : "withdrawn",
      );
    },
  );

  it("Given 5分钟链接与24小时申请，Then 到期不可批准，待审批不被链接期限提前结束", async () => {
    const f = await fixture(),
      unused = await f.link(),
      pending = await f.link(),
      request = await f.apply(pending.invitation);
    f.clock(300_001);
    expect((await f.api(f.guest).preview(unused.invitation)).state).toBe(
      "expired",
    );
    await expect(f.apply(unused.invitation)).rejects.toThrow(
      "PROVIDER_SHARE_LINK_EXPIRED",
    );
    expect((await f.api(f.guest).getRequest(request.requestId)).status).toBe(
      "pending",
    );
    f.clock(86_400_000);
    await expect(f.api(f.host).approve(request.requestId)).rejects.toThrow(
      "PROVIDER_SHARE_LINK_EXPIRED",
    );
    expect((await f.api(f.guest).getRequest(request.requestId)).status).toBe(
      "expired",
    );
    f.clock(7 * 86_400_000 + 1);
    expect((await f.api(f.host).listOwned())[0]?.requests).toEqual([]);
    await expect(f.api(f.guest).getRequest(request.requestId)).rejects.toThrow(
      "NOT_FOUND",
    );
  });

  it("Given 同一一次性链接并发申请，Then 只提交一条申请", async () => {
    const f = await fixture(),
      link = await f.link();
    const results = await Promise.allSettled([
      f.apply(link.invitation),
      f.apply(link.invitation, f.outsider),
    ]);
    expect(
      results.filter((value) => value.status === "fulfilled"),
    ).toHaveLength(1);
    expect((await f.api(f.host).listOwned())[0]?.requests).toHaveLength(1);
  });

  it("Given 暂停/恢复与删除重加，Then 持久状态和 joinedAt 代次正确", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation),
      admitted = await f.api(f.host).approve(request.requestId);
    const original = (await f.api(f.host).listOwned())[0]!.members[0]!;
    await f.api(f.host).setMember(admitted.memberId, "pause");
    await f.restart();
    expect((await f.api(f.guest).listReceived())[0]?.status).toBe("paused");
    await f.api(f.host).setMember(admitted.memberId, "resume");
    expect((await f.api(f.host).listOwned())[0]?.members[0]?.joinedAt).toBe(
      original.joinedAt,
    );
    await f.api(f.guest).leave(admitted.memberId);
    await expect(
      f.api(f.host).setMember(admitted.memberId, "resume"),
    ).rejects.toThrow("CONFLICT");
    const nextLink = await f.link(),
      nextRequest = await f.apply(nextLink.invitation),
      nextMember = await f.api(f.host).approve(nextRequest.requestId);
    expect(nextMember.memberId).toBe(admitted.memberId);
    expect((await f.api(f.host).listOwned())[0]?.members[0]?.joinedAt).not.toBe(
      original.joinedAt,
    );
  });

  it("Given 磁盘提交失败，Then 不返回批准或在内存中放行", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation);
    const filename = path.join(f.directory, "provider-shares.json");
    await rename(filename, filename + ".previous");
    await mkdir(filename);
    await expect(f.api(f.host).approve(request.requestId)).rejects.toThrow(
      "INTERNAL",
    );
    expect(await f.api(f.guest).listReceived()).toEqual([]);
    expect((await f.api(f.guest).getRequest(request.requestId)).status).toBe(
      "pending",
    );
    await rm(filename, { recursive: true });
    await rename(filename + ".previous", filename);
    await f.api(f.host).approve(request.requestId);
    expect((await f.api(f.guest).listReceived())[0]?.status).toBe("active");
  });

  it("Given 删除分享所在设备，Then 重启及同设备重新登录不复活原分享", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation);
    await f.api(f.host).approve(request.requestId);
    await f.connect(f.host);
    expect(
      (
        await f.raw(
          f.sibling,
          "/api/device-link/devices/desktop",
          undefined,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    f.sessions.set(f.host.sessionId, f.host);
    await f.restart();
    expect(await f.api(f.host).listOwned()).toEqual([]);
    expect(await f.api(f.guest).listReceived()).toEqual([]);
    expect((await f.link()).shareId).not.toBe(link.shareId);
  });

  it("Given 不支持能力、错误方向、越权scope与普通帧，Then 不扩大到整机或其他账号", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation),
      admitted = await f.api(f.host).approve(request.requestId);
    const host = await f.connect(f.host, []),
      guest = await f.connect(f.guest),
      outsider = await f.connect(f.outsider);
    const frame = {
      v: 1,
      kind: "link-open",
      id: "request",
      dst: f.host.deviceId,
      providerShare: { shareId: admitted.shareId, target: { role: "host" } },
      payload: {},
    };
    guest.ws.send(JSON.stringify(frame));
    expect(
      (await next(guest.ws, guest.messages, "relay-error")).payload,
    ).toMatchObject({ code: "VERSION_MISMATCH" });
    outsider.ws.send(JSON.stringify(frame));
    expect(
      (await next(outsider.ws, outsider.messages, "relay-error")).payload,
    ).toMatchObject({ code: "DEVICE_OFFLINE" });
    for (const value of [
      { ...frame, kind: "link-accept" },
      { ...frame, kind: "push", payload: { channel: "arbitrary" } },
      {
        ...frame,
        sharedTask: { sharedTaskId: "other", target: { role: "host" } },
      },
    ]) {
      guest.ws.send(JSON.stringify(value));
      expect((await next(guest.ws, guest.messages, "relay-error")).kind).toBe(
        "relay-error",
      );
    }
    // 三个账号故意使用相同物理ID；普通帧只能回到自己，不能撞到分享主机。
    guest.ws.send(
      JSON.stringify({
        v: 1,
        kind: "link-open",
        id: "ordinary",
        dst: f.host.deviceId,
        payload: {},
      }),
    );
    expect((await next(guest.ws, guest.messages, "link-open")).id).toBe(
      "ordinary",
    );
    expect(
      host.messages.some((value) => (value as Envelope).kind === "link-open"),
    ).toBe(false);
  });

  it("Given 尚未审批或远控关闭，Then 拒绝连接；撤权后只放行主机收尾帧", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation);
    const host = await f.connect(f.host),
      guest = await f.connect(f.guest);
    const frame = {
      v: 1,
      kind: "link-open",
      id: "request",
      dst: f.host.deviceId,
      providerShare: { shareId: link.shareId, target: { role: "host" } },
      payload: {},
    };
    guest.ws.send(JSON.stringify(frame));
    expect(
      (await next(guest.ws, guest.messages, "relay-error")).payload,
    ).toMatchObject({ code: "DEVICE_OFFLINE" });
    const admitted = await f.api(f.host).approve(request.requestId);
    host.ws.send(
      JSON.stringify({
        v: 1,
        kind: "presence-set",
        payload: { remoteControlEnabled: false },
      }),
    );
    await next(host.ws, host.messages, "presence-changed");
    // 同一来源 FIFO 的 ping 确认 presence 已处理，避免把时序假设写成 sleep。
    host.ws.send(JSON.stringify({ v: 1, kind: "ping", id: "barrier" }));
    await next(host.ws, host.messages, "pong");
    guest.ws.send(JSON.stringify(frame));
    expect(
      (await next(guest.ws, guest.messages, "relay-error")).payload,
    ).toMatchObject({ code: "REMOTE_DISABLED" });
    host.ws.send(
      JSON.stringify({
        v: 1,
        kind: "presence-set",
        payload: { remoteControlEnabled: true },
      }),
    );
    host.ws.send(JSON.stringify({ v: 1, kind: "ping", id: "barrier2" }));
    await next(host.ws, host.messages, "pong");
    guest.ws.send(JSON.stringify(frame));
    await next(host.ws, host.messages, "link-open");
    await f.api(f.host).setMember(admitted.memberId, "pause");
    for (const kind of ["link-close", "invoke-result"]) {
      host.ws.send(
        JSON.stringify({
          ...frame,
          kind,
          dst: f.guest.deviceId,
          providerShare: {
            shareId: link.shareId,
            target: { role: "guest", memberId: admitted.memberId },
          },
        }),
      );
      expect(
        (await next(guest.ws, guest.messages, kind)).providerShare,
      ).toMatchObject({ source: { role: "host" } });
    }
  });

  it("Given 目标会话回查挂起，When 成员暂停再恢复，Then 迟到帧不能跨授权代次", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation),
      admitted = await f.api(f.host).approve(request.requestId);
    const host = await f.connect(f.host),
      guest = await f.connect(f.guest),
      original = f.options.authenticate;
    let release!: () => void, reached!: () => void;
    const blocked = new Promise<void>((resolve) => {
        release = resolve;
      }),
      entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
    let blockOnce = true;
    f.options.authenticate = async (token) => {
      const actor = await original(token);
      if (blockOnce && token === f.host.sessionId) {
        blockOnce = false;
        reached();
        await blocked;
      }
      return actor;
    };
    guest.ws.send(
      JSON.stringify({
        v: 1,
        kind: "link-open",
        id: "late",
        dst: f.host.deviceId,
        providerShare: { shareId: link.shareId, target: { role: "host" } },
        payload: {},
      }),
    );
    await entered;
    await f.api(f.host).setMember(admitted.memberId, "pause");
    await f.api(f.host).setMember(admitted.memberId, "resume");
    release();
    expect(
      (await next(guest.ws, guest.messages, "relay-error")).payload,
    ).toMatchObject({ code: "DEVICE_OFFLINE" });
    expect(
      host.messages.some((value) => (value as Envelope).kind === "link-open"),
    ).toBe(false);
  });

  it("Given 成员已有64台登记设备，Then 第65台不能建立scope连接且重启保留限额", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation);
    await f.api(f.host).approve(request.requestId);
    const host = await f.connect(f.host);
    for (let i = 0; i < 65; i++) {
      const guest = await f.connect(f.actor("guest", "device-" + i));
      guest.ws.send(
        JSON.stringify({
          v: 1,
          kind: "link-open",
          id: "request-" + i,
          dst: f.host.deviceId,
          providerShare: { shareId: link.shareId, target: { role: "host" } },
          payload: {},
        }),
      );
      if (i < 64) await next(host.ws, host.messages, "link-open");
      else
        expect(
          (await next(guest.ws, guest.messages, "relay-error")).payload,
        ).toMatchObject({ code: "DEVICE_OFFLINE" });
      guest.ws.close();
    }
    await f.restart();
    const persisted: State = JSON.parse(
      await readFile(path.join(f.directory, "provider-shares.json"), "utf8"),
    );
    expect(persisted.members[0]?.devices).toHaveLength(64);
  });

  it.each(["owner", "link", "devices"] as const)(
    "Given 持久关系损坏 %s，Then 重启拒绝而不重置权限",
    async (kind) => {
      const f = await fixture(),
        link = await f.link(),
        request = await f.apply(link.invitation);
      await f.api(f.host).approve(request.requestId);
      const filename = path.join(f.directory, "provider-shares.json");
      const state: State = JSON.parse(await readFile(filename, "utf8"));
      if (kind === "owner") state.requests[0]!.ownerId = "another";
      if (kind === "link") state.links[0]!.shareId = "missing";
      if (kind === "devices")
        state.members[0]!.devices = ["duplicate", "duplicate"];
      await writeFile(filename, JSON.stringify(state));
      await expect(f.restart()).rejects.toThrow("分享配置损坏");
    },
  );

  it("Given 账户名片来源挂起，Then 有界超时且不产生链接", async () => {
    const f = await fixture();
    const card = await f.card(
      f.host,
      "share-link",
      digest(f.host.deviceId + ":provider"),
    );
    const service = new ProviderSharing(f.directory, {
      ...f.options.providerSharing,
      identity: {
        ...f.options.providerSharing.identity,
        readSubject: () => new Promise<string>(() => {}),
      },
    });
    vi.useFakeTimers();
    try {
      const outcome = service.prepare(
        "POST",
        "/api/device-link/provider-shares/links",
        {
          providerId: "provider",
          providerLabel: "Shared",
          deviceName: "Computer",
          identityCard: card,
        },
        f.host,
        () => ({ online: false, capable: false }),
      );
      const rejected = expect(outcome).rejects.toThrow(
        "PROVIDER_SHARE_IDENTITY_INVALID",
      );
      await vi.advanceTimersByTimeAsync(5001);
      await rejected;
    } finally {
      vi.useRealTimers();
      service.close();
    }
    expect(await f.api(f.host).listOwned()).toEqual([]);
  });

  it("Given 固定原客户端，Then scope编码、握手、可靠分片与ACK实际互通", async () => {
    const f = await fixture(),
      link = await f.link(),
      request = await f.apply(link.invitation),
      admitted = await f.api(f.host).approve(request.requestId);
    function client(who: CloudPrincipal) {
      const sockets: WebSocket[] = [],
        frames: Envelope[] = [];
      const value = new DeviceLinkClient({
        getWsUrl: () => f.base.replace("http:", "ws:") + "/api/device-link/ws",
        getToken: async () => who.sessionId,
        getHello: () => ({
          deviceName: who.deviceId,
          platform: "darwin",
          appVersion: "test",
          busy: false,
          remoteControlEnabled: true,
          capabilities: [scopeCapability],
        }),
        createWebSocket: (url, headers) => {
          const socket = new WebSocket(url, { headers });
          sockets.push(socket);
          return socket;
        },
        timing: { requestTimeoutMs: 4000, transportRetryIntervalMs: 100 },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      });
      value.onFrame((frame) => {
        frames.push(frame);
        if (!frame.src || !frame.id) return;
        if (frame.kind === "link-open")
          value.sendLinkAccept(frame.src, frame.id, {
            appVersion: "test",
            allowlistHash: "synthetic-provider",
          });
        if (frame.kind === "invoke")
          value.sendInvokeResult(frame.src, frame.id, {
            ok: true,
            result: (frame.payload as InvokePayload).args,
          });
      });
      closes.push(async () => {
        value.stop();
        for (const socket of sockets) socket.terminate();
      });
      value.start();
      return { value, frames };
    }
    const host = client(f.host),
      guest = client(f.guest);
    await vi.waitFor(() =>
      expect([host.value.getStatus(), guest.value.getStatus()]).toEqual([
        "online",
        "online",
      ]),
    );
    const peer = providerShareHostPeer(admitted.shareId, f.host.deviceId);
    await guest.value.openLink(peer, {
      controllerName: "合成访客",
      protocolVersion: 1,
      appVersion: "test",
    });
    const large = "汉".repeat(800_000);
    expect(
      await guest.value.invoke(peer, {
        channel: "maker:remote-agent:v1",
        args: [large],
      }),
    ).toEqual({ ok: true, result: [large] });
    await f.api(f.host).setMember(admitted.memberId, "pause");
    await expect(
      guest.value.invoke(peer, { channel: "maker:remote-agent:v1", args: [] }),
    ).rejects.toThrow();
  });
});
