import { describe, expect, it } from "vitest";
import { SignJWT, decodeJwt } from "jose";
import { createSessions } from "../sessions.ts";
import { createStateStore } from "../store.ts";
import { createCloudAuthenticate, createCloudRevokeDeviceSessions, createCloudReadAccountAuthorization } from "../cloud-authenticate.ts";
import { changeAccountStatus } from "../account-status.ts";
import type { ServiceState } from "../contracts.ts";

// unit：业务模块的新 DI 边界，真实签名/生产会话校验。既有 HTTP 测试不验证最小 principal
// 或 JWT/session 双到期；最小攻击输入为同 sid 但错误 claims、缺失 exp 或已撤销的签名令牌。
async function setup(persist?: (state: ServiceState) => void) {
  let now = 1_800_000_000_000;
  const key = new Uint8Array(32).fill(17);
  const store = createStateStore(undefined, persist);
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
  it("附加会员合同保持内部sub与旧会话兼容，刷新获得真实公开主体且不信错误标记", async () => {
    const app = await setup();
    const claims = decodeJwt(app.tokens.accessToken);
    expect(claims.sub).toBe(app.ownerId);
    expect(claims).toMatchObject({ olume_membership_v: 1, membership_id: app.tokens.membership.id, ctx: 'personal' });
    expect(claims.membership_id).not.toBe(app.ownerId);
    const legacy = await app.signed({ olume_membership_v: undefined, membership_id: undefined, ctx: undefined });
    expect(await app.authenticate(legacy)).toEqual(await app.authenticate(app.tokens.accessToken));
    const refreshed = await app.sessions.refresh(app.tokens.refreshToken, 'synthetic-device');
    expect(decodeJwt(refreshed.accessToken)).toMatchObject({ sub: app.ownerId, olume_membership_v: 1,
      membership_id: app.tokens.membership.id, ctx: 'personal' });
    expect((await app.authenticate(legacy)).ownerId).toBe(app.ownerId);
    for (const changed of [{ olume_membership_v: 2 }, { membership_id: app.ownerId }, { ctx: 'org' }])
      await expect(app.authenticate(await app.signed(changed))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await app.sessions.revoke(app.sessionId);
    for (const token of [legacy, app.tokens.accessToken, refreshed.accessToken])
      await expect(app.authenticate(token)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it("持久授权只读账户状态代次，不因会话退出失效，也不暴露账户或凭据", async () => {
    const app = await setup();
    const read = createCloudReadAccountAuthorization(app.sessions);
    const identity = { ownerId: app.ownerId, region: "global" as const };
    expect(read(identity)).toEqual({ active: true, generation: app.now });
    await app.sessions.revoke(app.sessionId);
    expect(read(identity)).toEqual({ active: true, generation: app.now });
    expect(read({ ...identity, region: "cn" })).toBeNull();
    for (const ownerId of ["unknown", "__proto__", "constructor"])
      expect(read({ ...identity, ownerId })).toBeNull();
    const result = read(identity)!;
    result.active = false;
    expect(read(identity)?.active).toBe(true);
    await app.store.transaction((state) => changeAccountStatus(state, app.ownerId, "disabled", app.now));
    expect(read(identity)).toEqual({ active: false, generation: app.now + 1 });
    await app.store.transaction((state) => changeAccountStatus(state, app.ownerId, "active", app.now - 100));
    expect(read(identity)).toEqual({ active: true, generation: app.now + 2 });
    const restarted = createSessions({ store: createStateStore(app.store.read()), signingKey: new Uint8Array(32),
      issuer: "https://account.example.invalid", region: "global" });
    expect(createCloudReadAccountAuthorization(restarted)(identity)).toEqual(read(identity));
  });

  it("账户代次溢出或非法时间拒绝整次事务，不部分停用或撤销会话", async () => {
    const app = await setup();
    for (const now of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const before = app.store.read();
      await expect(app.store.transaction((state) => changeAccountStatus(state, app.ownerId, "disabled", now)))
        .rejects.toMatchObject({ code: "INVALID_ACCOUNT_STATUS_GENERATION" });
      expect(app.store.read()).toEqual(before);
    }
    await app.store.transaction((state) => { state.accounts[app.ownerId].statusChangedAt = Number.MAX_SAFE_INTEGER; });
    const before = app.store.read();
    await expect(app.store.transaction((state) => changeAccountStatus(state, app.ownerId, "disabled", app.now)))
      .rejects.toMatchObject({ code: "INVALID_ACCOUNT_STATUS_GENERATION" });
    expect(app.store.read()).toEqual(before);
  });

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

// unit：设备删除必须在一个存储事务中重验 actor 并撤销整个设备，不能只撤销一个 sid。
// 通过真实签名/刷新路径验证旧令牌不能复活；存储排队与写入失败验证原子边界。
describe("云业务撤销设备会话", () => {
  it("撤销固定 owner/region/device 的全部会话，保留其他设备和其他 owner", async () => {
    const app = await setup();
    const actor = await app.authenticate(app.tokens.accessToken);
    const target = await app.sessions.issue(app.ownerId, "target-device");
    const targetPrincipal = await app.authenticate(target.accessToken);
    const otherOwner = await app.sessions.register({
      id: 2, username: "other", displayName: "Other",
      cookie: "SYNTHETIC_OTHER_COOKIE", apiKey: "SYNTHETIC_OTHER_KEY",
    });
    const other = await app.sessions.issue(otherOwner, "target-device");
    await app.store.transaction((state) => {
      // 迁移/不同 issuer 遗留的同设备会话也须撤销，模型绑定不参与身份判定。
      const previous = { ...state.sessions[targetPrincipal.sessionId], id: "previous-session",
        issuer: "https://previous.example.invalid", bindingId: null };
      state.sessions[previous.id] = previous;
    });
    const before = app.store.read();
    const revokeDeviceSessions = createCloudRevokeDeviceSessions(app.sessions);
    await revokeDeviceSessions(actor, "target-device");
    await expect(app.authenticate(target.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.sessions.refresh(target.refreshToken, "target-device"))
      .rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    expect(() => app.sessions.inference(before.sessions[targetPrincipal.sessionId].inferenceToken))
      .toThrow("UNAUTHORIZED");
    expect(app.store.read().sessions["previous-session"]).toBeUndefined();
    expect((await app.authenticate(app.tokens.accessToken)).ownerId).toBe(app.ownerId);
    expect((await app.authenticate(other.accessToken)).ownerId).toBe(otherOwner);
    expect(app.store.read().accounts).toEqual(before.accounts);
    expect(app.store.read().bindings).toEqual(before.bindings);
    await expect(revokeDeviceSessions(actor, "target-device")).resolves.toBeUndefined();
  });

  it("错误 owner/region/device、未知会话和过期 principal 均拒绝且不部分删除", async () => {
    const app = await setup();
    const actor = await app.authenticate(app.tokens.accessToken);
    await app.sessions.issue(app.ownerId, "target-device");
    const before = app.store.read();
    const revokeDeviceSessions = createCloudRevokeDeviceSessions(app.sessions);
    const invalidActors = [
      { ...actor, ownerId: "other-owner" },
      { ...actor, region: "cn" as const },
      { ...actor, deviceId: "other-device" },
      { ...actor, sessionId: "unknown-session" },
      { ...actor, expiresAt: app.now },
      { ...actor, expiresAt: Number.NaN },
      { ...actor, expiresAt: Number.POSITIVE_INFINITY },
    ];
    for (const invalid of invalidActors) {
      await expect(revokeDeviceSessions(invalid, "target-device"))
        .rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
      expect(app.store.read()).toEqual(before);
    }
  });

  it.each(["expired", "issuer", "region"] as const)("事务中拒绝存储已变化的 actor：%s", async (changed) => {
    const app = await setup();
    const actor = await app.authenticate(app.tokens.accessToken);
    await app.sessions.issue(app.ownerId, "target-device");
    await app.store.transaction((state) => {
      if (changed === "expired") state.sessions[actor.sessionId].expiresAt = app.now;
      if (changed === "issuer") state.sessions[actor.sessionId].issuer = "https://other.example.invalid";
      if (changed === "region") state.accounts[actor.ownerId].region = "cn";
    });
    const before = app.store.read();
    await expect(createCloudRevokeDeviceSessions(app.sessions)(actor, "target-device"))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(app.store.read()).toEqual(before);
  });

  it("actor 先排队退出时，后续设备撤销必须在事务执行时重新拒绝", async () => {
    const app = await setup();
    const actor = await app.authenticate(app.tokens.accessToken);
    const target = await app.sessions.issue(app.ownerId, "target-device");
    const revokeDeviceSessions = createCloudRevokeDeviceSessions(app.sessions);
    // 两个动作连续入队，第二个调用时退出尚未提交；预先 read 校验会产生 TOCTOU。
    const logout = app.sessions.revoke(actor.sessionId);
    const removal = revokeDeviceSessions(actor, "target-device");
    await expect(removal).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await logout;
    expect((await app.authenticate(target.accessToken)).deviceId).toBe("target-device");
  });

  it("刷新先提交也会被删除；删除之后刷新无法复活，重新登录得到新 sid", async () => {
    const app = await setup();
    const actor = await app.authenticate(app.tokens.accessToken);
    const target = await app.sessions.issue(app.ownerId, "target-device");
    const oldPrincipal = await app.authenticate(target.accessToken);
    const revokeDeviceSessions = createCloudRevokeDeviceSessions(app.sessions);
    const refreshing = app.sessions.refresh(target.refreshToken, "target-device");
    const removal = revokeDeviceSessions(actor, "target-device");
    const refreshed = await refreshing;
    await removal;
    for (const tokens of [target, refreshed]) {
      await expect(app.authenticate(tokens.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(app.sessions.refresh(tokens.refreshToken, "target-device"))
        .rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    }
    // 不推进时钟，iat 可能与旧 JWT 相同；凭真实新 sid 识别重新登录。
    const next = await app.sessions.issue(app.ownerId, "target-device");
    const principal = await app.authenticate(next.accessToken);
    expect(principal.sessionId).not.toBe(oldPrincipal.sessionId);
    expect(principal.ownerId).toBe(oldPrincipal.ownerId);
    const rotated = await app.sessions.refresh(next.refreshToken, "target-device");
    expect((await app.authenticate(rotated.accessToken)).sessionId).toBe(principal.sessionId);
    await expect(app.sessions.refresh(refreshed.refreshToken, "target-device"))
      .rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    expect((await app.authenticate(rotated.accessToken)).sessionId).toBe(principal.sessionId);
  });

  it("同设备新登录先入队时也被撤销，操作者可删除自身设备", async () => {
    const app = await setup();
    const actor = await app.authenticate(app.tokens.accessToken);
    const revokeDeviceSessions = createCloudRevokeDeviceSessions(app.sessions);
    const login = app.sessions.issue(app.ownerId, "target-device");
    const removal = revokeDeviceSessions(actor, "target-device");
    const next = await login;
    await removal;
    await expect(app.authenticate(next.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await revokeDeviceSessions(actor, actor.deviceId);
    await expect(app.authenticate(app.tokens.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(revokeDeviceSessions(actor, "target-device"))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("写入失败不报告成功也不部分撤销，成功提交的快照恢复后保持已删除", async () => {
    let failWrites = false;
    let persisted: ServiceState | undefined;
    const app = await setup((state) => {
      if (failWrites) throw new Error("SYNTHETIC_WRITE_FAILED");
      persisted = structuredClone(state);
    });
    const actor = await app.authenticate(app.tokens.accessToken);
    const target = await app.sessions.issue(app.ownerId, "target-device");
    const targetPrincipal = await app.authenticate(target.accessToken);
    const before = app.store.read();
    const revokeDeviceSessions = createCloudRevokeDeviceSessions(app.sessions);
    failWrites = true;
    await expect(revokeDeviceSessions(actor, "target-device")).rejects.toThrow("SYNTHETIC_WRITE_FAILED");
    expect(app.store.read()).toEqual(before);
    expect(persisted).toEqual(before);
    failWrites = false;
    await revokeDeviceSessions(actor, "target-device");
    expect(persisted).toEqual(app.store.read());
    const restored = createStateStore(persisted);
    expect(restored.read().sessions[targetPrincipal.sessionId]).toBeUndefined();
    expect(restored.read().sessions[actor.sessionId]).toEqual(before.sessions[actor.sessionId]);
  });
});
