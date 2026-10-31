import { describe, expect, it } from "vitest";
import { SignJWT, decodeJwt } from "jose";
import { createSessions } from "../sessions.ts";
import { createStateStore } from "../store.ts";
import { createCloudAuthenticate } from "../cloud-authenticate.ts";

// unit：业务模块的新 DI 边界，真实签名/生产会话校验。既有 HTTP 测试不验证最小 principal
// 或 JWT/session 双到期；最小攻击输入为同 sid 但错误 claims、缺失 exp 或已撤销的签名令牌。
async function setup() {
  let now = 1_800_000_000_000;
  const key = new Uint8Array(32).fill(17);
  const store = createStateStore();
  const sessions = createSessions({
    store, signingKey: key, issuer: "https://account.example.invalid", region: "global",
    deployment: { id: "synthetic", url: "https://gateway.example.invalid" }, now: () => now,
  });
  const ownerId = await sessions.register({ id: 1, username: "synthetic", displayName: "Synthetic", cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_KEY" });
  const tokens = await sessions.issue(ownerId, "synthetic-device");
  const authenticate = createCloudAuthenticate(sessions);
  const sessionId = Object.keys(store.read().sessions)[0];
  const claims = decodeJwt(tokens.accessToken); // 仅测试构造签名错误合同，生产适配不 decode。
  const signed = (overrides: Record<string, unknown>, signingKey = key) =>
    new SignJWT({ ...claims, ...overrides }).setProtectedHeader({ alg: "HS256" }).sign(signingKey);
  return { store, sessions, ownerId, tokens, sessionId, authenticate, signed, now, advance: (milliseconds: number) => { now += milliseconds; } };
}

describe("云业务统一身份验证", () => {
  it("只返回固定 owner/region/session/device 与较早到期时间，模型连接不作为身份", async () => {
    const app = await setup();
    const principal = await app.authenticate(app.tokens.accessToken);
    expect(principal).toEqual({ ownerId: app.ownerId, region: "global", sessionId: app.sessionId, deviceId: "synthetic-device", expiresAt: app.now + 3600_000 });
    await app.store.transaction((state) => { state.bindings = {}; state.sessions[app.sessionId].bindingId = null; state.sessions[app.sessionId].expiresAt = app.now + 30_000; });
    expect(await app.authenticate(app.tokens.accessToken)).toEqual({ ...principal, expiresAt: app.now + 30_000 });
    app.advance(30_001);
    await expect(app.authenticate(app.tokens.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("签名、issuer/audience/region/subject/sid 与 exp 均核验，不能仅解码", async () => {
    const app = await setup();
    const invalid = [
      "invalid.token",
      await app.signed({}, new Uint8Array(32).fill(18)),
      ...await Promise.all([
        { iss: "https://other.example.invalid" }, { aud: "other" }, { region: "cn" },
        { sub: "other-owner" }, { sid: "other-session" }, { exp: undefined },
        { exp: app.now / 1000 - 1 },
      ].map((claims) => app.signed(claims))),
    ];
    for (const token of invalid) await expect(app.authenticate(token)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    app.advance(3600_001);
    await expect(app.authenticate(app.tokens.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("退出或同设备新登录即时撤销旧身份，refresh 不更换 session", async () => {
    const app = await setup();
    const refreshed = await app.sessions.refresh(app.tokens.refreshToken, "synthetic-device");
    expect((await app.authenticate(refreshed.accessToken)).sessionId).toBe(app.sessionId);
    const next = await app.sessions.issue(app.ownerId, "synthetic-device");
    await expect(app.authenticate(refreshed.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const current = await app.authenticate(next.accessToken);
    await app.sessions.revoke(current.sessionId);
    await expect(app.authenticate(next.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("迁移期旧 sub 只映射到已验证的固定 owner，宽限到期立即拒绝", async () => {
    const app = await setup();
    await app.store.transaction((state) => {
      state.sessions[app.sessionId].legacySubject = "global:1";
      state.sessions[app.sessionId].legacyAccessUntil = app.now + 10_000;
    });
    const legacy = await app.signed({ sub: "global:1" });
    expect((await app.authenticate(legacy)).ownerId).toBe(app.ownerId);
    app.advance(10_001);
    await expect(app.authenticate(legacy)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
