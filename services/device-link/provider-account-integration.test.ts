import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import WebSocket from "ws";
import {
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  createLocalJWKSet,
  SignJWT,
} from "jose";
import { CindyAuthClient } from "../../packages/auth-client/src/index.ts";
import { createProviderShareApi } from "../../packages/device-link/src/providerShareApi.ts";
import { readConfig } from "../../apps/account-service/src/config.ts";
import { digest } from "../../apps/account-service/src/sessions.ts";
import { runAccountLifecycleOperation } from "../../apps/account-service/src/account-lifecycle.ts";
import type { GatewayAdapter } from "../../apps/account-service/src/contracts.ts";
import { createCloudRuntime } from "../runtime.ts";

import { openFileStore } from "../../apps/account-service/src/store.ts";
import { runIdentityKeyOperation } from "./identity-keys/operations.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
async function fixture(enabled: boolean | "persistent" = true) {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "olume-account-share-"),
  );
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: "http://127.0.0.1:8787",
    OLUME_ACCOUNT_DATA_DIR: directory,
    OLUME_ACCOUNT_REGION: "cn",
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
    OLUME_GATEWAY_URL: "https://synthetic.invalid",
    OLUME_GATEWAY_DEPLOYMENT_ID: "synthetic",
  };
  const config = readConfig(env);
  const keyConfig = path.join(directory, "synthetic-keys.env");
  if (enabled === "persistent") {
    await writeFile(keyConfig, Object.entries(env).map(([key, value]) => key + "=" + JSON.stringify(value)).join("\n"), { mode: 0o600 });
    openFileStore(config.dataDirectory, config.storageKey, config).close();
    await runIdentityKeyOperation(["init", keyConfig]);
  }
  const keys = await generateKeyPair("RS256");
  const identityCards = {
    privateKey: keys.privateKey,
    publicJwk: {
      ...(await exportJWK(keys.publicKey)),
      kid: "synthetic-card-key",
    },
  };
  const unexpected = async (): Promise<never> => {
    throw Error("不得访问真实模型或网关");
  };
  const gateway: GatewayAdapter = {
    async authenticateIdentity(username, password) {
      if (
        !["owner", "guest"].includes(username) ||
        password !== "SYNTHETIC_PASSWORD"
      )
        throw Error("拒绝");
      return {
        id: username === "owner" ? 1 : 2,
        username,
        displayName: username,
        cookie: "SYNTHETIC_COOKIE",
        apiKey: "SYNTHETIC_GATEWAY_KEY",
      };
    },
    login: unexpected,
    models: unexpected,
    usage: unexpected,
    infer: unexpected,
  };
  const start = () =>
    createCloudRuntime({
      config,
      gateway,
      ...(enabled === true ? { identityCards } : {}),
      drainTimeoutMs: 50,
    });
  let runtime = await start(),
    base = "";
  const listen = async () => {
    runtime.server.listen(0, "127.0.0.1");
    await once(runtime.server, "listening");
    const address = runtime.server.address();
    if (!address || typeof address === "string") throw Error("端口无效");
    base = "http://127.0.0.1:" + address.port;
  };
  await listen();
  cleanup.push(() => runtime.close());
  const http = (route: string, init?: RequestInit) =>
    fetch(base + route, { ...init, signal: AbortSignal.timeout(5000) });
  const request = (route: string, token: string, body?: unknown) =>
    http(route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  async function login(username: string, deviceId: string) {
    const client = new CindyAuthClient({
      baseUrl: config.publicUrl,
      region: "cn",
      deviceId,
      clientType: "desktop",
      fetch(target, init) {
        const url = new URL(target);
        return http(url.pathname + url.search, init);
      },
    });
    const verifier = "v".repeat(64),
      url = new URL(
        client.buildAuthorizeUrl({
          kind: "account",
          providerOrConnectionId: "olume",
          redirectUri: "http://127.0.0.1:49152/auth/callback",
          codeChallenge: digest(verifier),
          state: "synthetic",
        }),
      );
    const page = await http(url.pathname + url.search),
      html = await page.text();
    const authorization = /name="authorization" value="([^"]+)"/.exec(
        html,
      )![1]!,
      csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const submit = await http("/api/auth/account/submit", {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: config.publicUrl,
        Cookie: page.headers.get("set-cookie")!.split(";")[0]!,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        authorization,
        csrf,
        username,
        password: "SYNTHETIC_PASSWORD",
      }),
    });
    expect(submit.status).toBe(303);
    await submit.body?.cancel();
    const pair = await client.exchangeAuthorizationCode(
      new URL(submit.headers.get("location")!).searchParams.get("code")!,
      verifier,
    );
    if (!("accessToken" in pair)) throw Error("合成个人账户不应进入组织选择");
    return { ...pair, deviceId, client };
  }
  const api = (token: string) =>
    createProviderShareApi({
      captureScope: () => ({ isCurrent: () => true }),
      request: async (route, input) => {
        const response = await request(route, token, input.body);
        const result = await response.json();
        if (!response.ok) throw Error(JSON.stringify(result));
        return result;
      },
    });
  const card = async (token: string, purpose: string, nonce: string) => {
    const response = await request("/api/me/identity-card", token, {
      audience: "cindy-provider-share",
      purpose,
      nonce,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { card: string; expiresAt: string };
  };
  const connect = async (token: string, deviceId: string) => {
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: "Bearer " + token } },
    );
    const frames: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => frames.push(JSON.parse(data.toString())));
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: deviceId,
          platform: "darwin",
          appVersion: "test",
          remoteControlEnabled: true,
          busy: false,
          capabilities: ["provider-share-v1"],
        },
      }),
    );
    const hello = await next(frames, "hello-ack");
    return { ws, frames, hello };
  };
  return {
    directory,
    config,
    identityCards,
    request,
    http,
    login,
    api,
    card,
    connect,
    async rotate() {
      await runtime.close();
      const result = await runIdentityKeyOperation(["rotate", keyConfig]);
      runtime = await start(); await listen(); return result;
    },
    async restart() {
      await runtime.close();
      runtime = await start();
      await listen();
    },
    async status(accountId: string, active: boolean) {
      await runtime.close();
      const filename = path.join(directory, "synthetic-maintenance.env");
      await writeFile(
        filename,
        Object.entries(env)
          .map(([key, value]) => key + "=" + JSON.stringify(value))
          .join("\n"),
        { mode: 0o600 },
      );
      await runAccountLifecycleOperation(
        [active ? "account-enable" : "account-disable", filename],
        Readable.from([JSON.stringify({ accountId })]),
      );
      runtime = await start();
      await listen();
    },
  };
}
async function next(frames: Array<Record<string, unknown>>, kind: string) {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    const i = frames.findIndex((frame) => frame.kind === kind);
    if (i >= 0) return frames.splice(i, 1)[0]!;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("未收到合成帧：" + kind);
}
async function admitted() {
  const f = await fixture(),
    owner = await f.login("owner", "owner-desktop"),
    guest = await f.login("guest", "guest-desktop"),
    executor = await f.login("owner", "executor-desktop");
  const identity = await f.card(
    owner.accessToken,
    "share-link",
    hash(owner.deviceId + ":provider"),
  );
  const link = await f
    .api(owner.accessToken)
    .createLink({
      providerId: "provider",
      providerLabel: "合成",
      deviceName: "合成O",
      identityCard: identity.card,
    });
  const guestCard = await f.card(
    guest.accessToken,
    "share-request",
    hash(link.invitation),
  );
  const request = await f
    .api(guest.accessToken)
    .sendRequest(link.invitation, guestCard.card);
  const member = await f.api(owner.accessToken).approve(request.requestId);
  return { ...f, owner, guest, executor, link, member };
}
describe("真实账户/JWKS可选接线 / HTTP与WS BDD", () => {
  it("Given 真实PKCE登录，Then 保持HS256 access且名片只签会员公开字段、五分钟RS256", async () => {
    const f = await fixture(),
      user = await f.login("owner", "desktop");
    expect(decodeProtectedHeader(user.accessToken).alg).toBe("HS256");
    const result = await f.card(
      user.accessToken,
      "share-link",
      "synthetic-nonce",
    );
    const jwks = await f.http("/.well-known/jwks.json");
    expect(jwks.status).toBe(200);
    const publicKeys = await jwks.json();
    expect(JSON.stringify(publicKeys)).not.toContain('"d":');
    const { payload, protectedHeader } = await jwtVerify(
      result.card,
      createLocalJWKSet(publicKeys),
      {
        algorithms: ["RS256"],
        issuer: f.config.publicUrl,
        audience: "cindy-provider-share",
      },
    );
    expect(protectedHeader.kid).toBe("synthetic-card-key");
    expect(payload).toMatchObject({
      typ: "identity-card",
      sub: user.membership.id,
      name: "owner",
      picture: null,
      region: "cn",
      purpose: "share-link",
      nonce: "synthetic-nonce",
    });
    expect(payload.sub).not.toBe(decodeJwt(user.accessToken).sub);
    expect(Object.keys(payload).sort()).toEqual(
      [
        "typ",
        "sub",
        "name",
        "picture",
        "region",
        "purpose",
        "nonce",
        "iss",
        "aud",
        "iat",
        "exp",
      ].sort(),
    );
    expect(payload.exp! - payload.iat!).toBe(300);
    expect(Date.parse(result.expiresAt)).toBe(payload.exp! * 1000);
    expect((await f.request("/api/me", user.accessToken)).status).toBe(200);
  });
  it("Given 名片审批与真实三端会话，Then O签发/M核权和G-M转发使用同一账户库", async () => {
    const f = await admitted();
    const o = await f.connect(f.owner.accessToken, f.owner.deviceId),
      g = await f.connect(f.guest.accessToken, f.guest.deviceId),
      m = await f.connect(f.executor.accessToken, f.executor.deviceId);
    const frame = {
      v: 1,
      kind: "link-open",
      id: "enrol",
      dst: f.owner.deviceId,
      providerShare: { shareId: f.member.shareId, target: { role: "host" } },
      payload: {},
    };
    g.ws.send(JSON.stringify(frame));
    await next(o.frames, "link-open");
    const input = {
        ...f.member,
        guestDeviceId: f.guest.deviceId,
        executorDeviceId: f.executor.deviceId,
      },
      endpoint = "/api/device-link/provider-shares/delegations";
    const grant = await f.request(endpoint, f.owner.accessToken, input);
    expect(grant.status).toBe(200);
    const lease = await grant.json();
    expect(
      await (
        await f.request(endpoint + "/check", f.executor.accessToken, input)
      ).json(),
    ).toMatchObject({ active: true, generation: lease.generation });
    g.ws.send(
      JSON.stringify({ ...frame, dst: f.executor.deviceId, id: "direct" }),
    );
    expect((await next(m.frames, "link-open")).providerShare).toMatchObject({
      source: { role: "guest", memberId: f.member.memberId },
    });
    expect(o.frames.some((frame) => frame.id === "direct")).toBe(false);
    await f.request("/api/auth/logout", f.owner.accessToken, {});
    expect(
      await (
        await f.request(endpoint + "/check", f.executor.accessToken, input)
      ).json(),
    ).toEqual({ active: false });
    expect(await f.api(f.guest.accessToken).listReceived()).toHaveLength(1);
  });
  it("Given 账户停用恢复与重启，Then 旧名片身份/邀请不复活，新登录需重新审批", async () => {
    const f = await admitted(),
      ownerId = decodeJwt(f.owner.accessToken).sub!;
    await f.status(ownerId, false);
    expect(
      (
        await f.request("/api/me/identity-card", f.owner.accessToken, {
          audience: "cindy-provider-share",
          purpose: "share-link",
          nonce: "new",
        })
      ).status,
    ).toBe(401);
    expect(await f.api(f.guest.accessToken).listReceived()).toEqual([]);
    await expect(
      f.api(f.guest.accessToken).preview(f.link.invitation),
    ).rejects.toThrow("NOT_FOUND");
    await f.status(ownerId, true);
    await f.restart();
    const renewed = await f.login("owner", f.owner.deviceId);
    expect((await f.request("/api/me", f.owner.accessToken)).status).toBe(401);
    await expect(
      f.api(f.guest.accessToken).preview(f.link.invitation),
    ).rejects.toThrow("NOT_FOUND");
    const fresh = await f.card(
      renewed.accessToken,
      "share-link",
      hash(renewed.deviceId + ":provider"),
    );
    const link = await f
      .api(renewed.accessToken)
      .createLink({
        providerId: "provider",
        providerLabel: "合成",
        deviceName: "合成O",
        identityCard: fresh.card,
      });
    const request = await f
      .api(f.guest.accessToken)
      .sendRequest(
        link.invitation,
        (
          await f.card(
            f.guest.accessToken,
            "share-request",
            hash(link.invitation),
          )
        ).card,
      );
    await f.api(renewed.accessToken).approve(request.requestId);
    expect(await f.api(f.guest.accessToken).listReceived()).toHaveLength(1);
  });
  it("Given 未配置名片签名材料，Then 普通登录保持可用且不广告分享能力", async () => {
    const f = await fixture(false),
      user = await f.login("owner", "desktop");
    expect((await f.request("/api/me", user.accessToken)).status).toBe(200);
    expect(
      (await f.request("/api/me/identity-card", user.accessToken, {})).status,
    ).toBe(404);
    expect((await f.http("/.well-known/jwks.json")).status).not.toBe(200);
    expect((await f.http("/provider-share/join")).status).not.toBe(200);
  });
  it.each([
    { audience: "other" },
    { purpose: "invalid" },
    { nonce: "" },
    { nonce: "a".repeat(129) },
    { subject: "spoof" },
  ])("Given 非法名片输入 %j，Then 不信任自报身份或扩展用途", async (patch) => {
    const f = await fixture(),
      user = await f.login("owner", "desktop");
    const response = await f.request(
      "/api/me/identity-card",
      user.accessToken,
      {
        audience: "cindy-provider-share",
        purpose: "share-link",
        nonce: "n",
        ...patch,
      },
    );
    expect(response.status).toBe(400);
  });
  it("Given 名片被当access、异账号名片或伪HS256名片，Then 不混用签名和subject", async () => {
    const f = await fixture(),
      owner = await f.login("owner", "desktop"),
      guest = await f.login("guest", "guest");
    const card = await f.card(
      guest.accessToken,
      "share-link",
      hash("desktop:provider"),
    );
    expect((await f.request("/api/me", card.card)).status).toBe(401);
    const body = {
      providerId: "provider",
      providerLabel: "test",
      deviceName: "desktop",
      identityCard: card.card,
    };
    expect(
      (
        await f.request(
          "/api/device-link/provider-shares/links",
          owner.accessToken,
          body,
        )
      ).status,
    ).toBe(400);
    const forged = await new SignJWT(decodeJwt(card.card))
      .setProtectedHeader({ alg: "HS256", kid: "synthetic-card-key" })
      .sign(f.config.signingKey);
    expect(
      (
        await f.request(
          "/api/device-link/provider-shares/links",
          guest.accessToken,
          { ...body, identityCard: forged },
        )
      ).status,
    ).toBe(400);
  });
});


describe("持久名片keyring真实HTTP/WS接线", () => {
  it("Given 持久材料与真实HS256登录，Then 重启kid相同，轮换新kid且旧卡仍可验签", async () => {
    const f = await fixture("persistent"), owner = await f.login("owner", "key-owner");
    const first = await f.card(owner.accessToken, "share-link", "before"), kid = decodeProtectedHeader(first.card).kid;
    expect(decodeProtectedHeader(owner.accessToken).alg).toBe("HS256");
    const keys = await (await f.http("/.well-known/jwks.json")).json();
    await f.restart(); expect(await (await f.http("/.well-known/jwks.json")).json()).toEqual(keys);
    expect(decodeProtectedHeader((await f.card(owner.accessToken, "share-link", "restart")).card).kid).toBe(kid);
    const rotated = await f.rotate(); expect(rotated).toMatchObject({ status: "ready", previousKeys: 1 });
    const current = await f.card(owner.accessToken, "share-link", "after"), afterKeys = await (await f.http("/.well-known/jwks.json")).json();
    expect(decodeProtectedHeader(current.card).kid).not.toBe(kid);
    await expect(jwtVerify(first.card, createLocalJWKSet(afterKeys))).resolves.toBeDefined();
    await expect(jwtVerify(current.card, createLocalJWKSet(afterKeys))).resolves.toBeDefined();
    expect((await f.request("/api/me", owner.accessToken)).status).toBe(200);
  });
  it("Given 在线签名异常，Then HTTP/JWKS/分享拒绝且新WS不宣称分享能力，HS256仍有效", async () => {
    const f = await fixture("persistent"), owner = await f.login("owner", "fault-owner");
    vi.spyOn(crypto.subtle, "sign").mockRejectedValueOnce(Error("合成签名失败"));
    const response = await f.request("/api/me/identity-card", owner.accessToken, { audience: "cindy-provider-share", purpose: "share-link", nonce: "fault" });
    expect(response.status).toBe(503);
    expect((await f.http("/.well-known/jwks.json")).status).toBe(503);
    expect((await f.request("/api/device-link/provider-shares/links", owner.accessToken)).status).toBe(503);
    const peer = await f.connect(owner.accessToken, owner.deviceId);
    expect(peer.hello.payload).toMatchObject({ capabilities: [] }); peer.ws.close();
    expect((await f.request("/api/me", owner.accessToken)).status).toBe(200);
  });
});
