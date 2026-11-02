import { describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair } from "jose";
import { createSessions } from "../sessions.ts";
import { createStateStore } from "../store.ts";
import { createCloudAuthenticate } from "../cloud-authenticate.ts";
import { createIdentityCardIssuer } from "../identity-cards.ts";
import { createAccountService } from "../service.ts";
import { changeAccountStatus } from "../account-status.ts";
import type { GatewayAdapter } from "../contracts.ts";

async function fixture() {
  let now = Date.now();
  const store = createStateStore(),
    options = {
      store,
      region: "cn" as const,
      signingKey: Buffer.alloc(32, 17),
      issuer: "https://account.example.invalid",
      deployment: { id: "synthetic", url: "https://gateway.example.invalid" },
      now: () => now,
    };
  const sessions = createSessions(options);
  const accountId = await sessions.register({
    id: 1,
    username: "owner",
    displayName: "公开昵称",
    cookie: "SYNTHETIC_COOKIE",
    apiKey: "SYNTHETIC_API_KEY",
  });
  const pair = await sessions.issue(accountId, "device"),
    principal = await createCloudAuthenticate(sessions)(pair.accessToken);
  const keys = await generateKeyPair("RS256"),
    material = {
      privateKey: keys.privateKey,
      publicJwk: { ...(await exportJWK(keys.publicKey)), kid: "synthetic" },
    };
  const cards = await createIdentityCardIssuer(
    material,
    options.issuer,
    options.now,
  );
  const unexpected = async (): Promise<never> => {
    throw Error("禁止外部服务");
  };
  const gateway: GatewayAdapter = {
    login: unexpected,
    models: unexpected,
    usage: unexpected,
    infer: unexpected,
  };
  return {
    options,
    gateway,
    cards,
    material,
    sessions,
    store,
    accountId,
    principal,
    pair,
    advance(ms: number) {
      now += ms;
    },
    request(
      body: unknown = {
        audience: "cindy-provider-share",
        purpose: "share-link",
        nonce: "nonce",
      },
    ) {
      return new Request(options.issuer + "/api/me/identity-card", {
        method: "POST",
        headers: { Authorization: "Bearer " + pair.accessToken },
        body: JSON.stringify(body),
      });
    },
  };
}
describe("账户名片与只读接线边界", () => {
  it("Given 实际账户和会员，Then 同步视图只给四个公开字段且回查完整session归属", async () => {
    const f = await fixture(),
      current = f.sessions.readIdentityCardProfile(f.principal);
    expect(current).toEqual({
      subject: f.pair.membership.id,
      displayName: "公开昵称",
      avatarUrl: null,
      region: "cn",
    });
    current.subject = "changed";
    expect(f.sessions.readIdentityCardProfile(f.principal).subject).toBe(
      f.pair.membership.id,
    );
    expect(f.sessions.isSessionActiveSync(f.principal)).toBe(true);
    expect(f.sessions.isSessionActiveSync(f.principal)).not.toBeInstanceOf(
      Promise,
    );
    for (const patch of [
      { deviceId: "other" },
      { ownerId: "other" },
      { region: "global" as const },
      { sessionId: "other" },
    ]) {
      expect(f.sessions.isSessionActiveSync({ ...f.principal, ...patch })).toBe(
        false,
      );
      expect(() =>
        f.sessions.readIdentityCardProfile({ ...f.principal, ...patch }),
      ).toThrow("UNAUTHORIZED");
    }
    f.advance(3600_001);
    expect(() => f.sessions.readIdentityCardProfile(f.principal)).toThrow(
      "UNAUTHORIZED",
    );
    // 长期session仍活跃，不把旧JWT到期当推送/短期许可的会话撤销。
    expect(f.sessions.isSessionActiveSync(f.principal)).toBe(true);
    f.advance(30 * 24 * 3600_000);
    expect(f.sessions.isSessionActiveSync(f.principal)).toBe(false);
  });
  it.each(["logout", "disabled"] as const)(
    "Given 签名等待时发生%s，Then 迟到成功不能把名片返回给已失效会话",
    async (action) => {
      const f = await fixture();
      let release!: () => void, reached!: () => void;
      const blocked = new Promise<void>((resolve) => {
          release = resolve;
        }),
        entered = new Promise<void>((resolve) => {
          reached = resolve;
        });
      const handle = createAccountService({
        ...f.options,
        publicUrl: f.options.issuer,
        gateway: f.gateway,
        identityCards: {
          ready: f.cards.ready,
          readKeys: f.cards.readKeys,
          async issue(profile, input) {
            const card = await f.cards.issue(profile, input);
            reached();
            await blocked;
            return card;
          },
        },
      });
      const pending = handle(f.request());
      await entered;
      if (action === "logout") await f.sessions.revoke(f.principal.sessionId);
      else
        await f.store.transaction((state) =>
          changeAccountStatus(state, f.accountId, "disabled", Date.now()),
        );
      release();
      expect((await pending).status).toBe(401);
    },
  );
  it("Given 错配公私钥/私密JWK，Then 启动即拒绝；公钥响应按白名单复制", async () => {
    const f = await fixture(),
      other = await generateKeyPair("RS256");
    await expect(
      createIdentityCardIssuer(
        { ...f.material, privateKey: other.privateKey },
        f.options.issuer,
      ),
    ).rejects.toThrow();
    await expect(
      createIdentityCardIssuer(
        { ...f.material, publicJwk: { ...f.material.publicJwk, d: "private" } },
        f.options.issuer,
      ),
    ).rejects.toThrow("名片签名材料无效");
    const publicJwk = { ...f.material.publicJwk, unrelatedSecret: "must-not-publish" };
    const cards = await createIdentityCardIssuer(
      { ...f.material, publicJwk }, f.options.issuer,
    );
    expect(JSON.stringify(cards.readKeys())).not.toContain("must-not-publish");
    const keys = cards.readKeys();
    keys.keys[0]!.kid = "mutated";
    expect(cards.readKeys().keys[0]!.kid).toBe("synthetic");
  });
  it("Given 同账号名片过量、非法或超大正文，Then 使用既有限流与有界body", async () => {
    const f = await fixture(),
      handle = createAccountService({
        ...f.options,
        publicUrl: f.options.issuer,
        gateway: f.gateway,
        identityCards: f.cards,
      });
    expect((await handle(f.request({ data: "x".repeat(2049) }))).status).toBe(
      413,
    );
    for (let i = 0; i < 59; i++)
      expect((await handle(f.request())).status).toBe(200);
    const denied = await handle(f.request());
    expect(denied.status).toBe(429);
    expect(denied.headers.get("retry-after")).toBe("600");
  });
});
