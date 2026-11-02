import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createSessions } from "../sessions.ts";
import { openFileStore } from "../store.ts";
import { createCloudIsSessionActive } from "../cloud-authenticate.ts";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });

async function setup() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-session-active-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  let now = 1_800_000_000_000;
  const storageKey = Buffer.alloc(32, 21);
  const options = { signingKey: Buffer.alloc(32, 17), issuer: "https://account.test.invalid", region: "cn" as const,
    deployment: { id: "synthetic", url: "https://gateway.test.invalid" }, now: () => now };
  function open() {
    const disk = openFileStore(directory, storageKey, options);
    cleanups.push(disk.close);
    const sessions = createSessions({ ...options, store: disk.store });
    return { disk, sessions, check: createCloudIsSessionActive(sessions) };
  }
  const app = open();
  const ownerId = await app.sessions.register({ id: 1, username: "synthetic", displayName: "合成用户",
    cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_KEY" });
  const tokens = await app.sessions.issue(ownerId, "synthetic-device");
  const { session, expiresAt } = await app.sessions.authenticate(tokens.accessToken);
  const identity = { ownerId, region: "cn" as const, sessionId: session.id, deviceId: session.deviceId };
  return { ...app, tokens, identity, actor: { ...identity, expiresAt }, open, now,
    stateFile: path.join(directory, "state.enc"), advance: (milliseconds: number) => { now += milliseconds; } };
}

describe("推送发送前的只读持久会话复核", () => {
  it("固定四字段归属均匹配才为真，错误输入和未知会话为假且不写盘", async () => {
    const app = await setup();
    const before = readFileSync(app.stateFile);
    await expect(app.check(app.identity)).resolves.toBe(true);
    for (const identity of [
      { ...app.identity, ownerId: "another-owner" }, { ...app.identity, deviceId: "another-device" },
      { ...app.identity, region: "global" as const }, { ...app.identity, sessionId: "unknown" },
      { ...app.identity, sessionId: "__proto__" },
    ]) await expect(app.check(identity)).resolves.toBe(false);
    expect(readFileSync(app.stateFile)).toEqual(before);
  });

  it.each(["issuer", "region"] as const)("每次调用重读当前状态并拒绝变化后的 %s", async (changed) => {
    const app = await setup();
    await expect(app.check(app.identity)).resolves.toBe(true);
    await app.disk.store.transaction((state) => {
      if (changed === "issuer") state.sessions[app.identity.sessionId].issuer = "https://other.test.invalid";
      if (changed === "region") state.accounts[app.identity.ownerId].region = "global";
    });
    await expect(app.check(app.identity)).resolves.toBe(false);
  });

  it("access JWT 过期不终止有效 refresh 会话，但持久会话到期边界立即为假", async () => {
    const app = await setup();
    app.advance(3_600_001);
    await expect(app.sessions.authenticate(app.tokens.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.check(app.identity)).resolves.toBe(true);
    await expect(app.sessions.refresh(app.tokens.refreshToken, app.identity.deviceId)).resolves.toHaveProperty("accessToken");
    const expiresAt = app.disk.store.read().sessions[app.identity.sessionId].expiresAt;
    app.advance(expiresAt - app.now - 3_600_001);
    await expect(app.check(app.identity)).resolves.toBe(false);
    await expect(app.sessions.refresh(app.tokens.refreshToken, app.identity.deviceId)).rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
  });

  it("注销和同设备重新登录使旧注册会话失效，新会话必须重新登记", async () => {
    const app = await setup();
    await app.sessions.revoke(app.identity.sessionId);
    await expect(app.check(app.identity)).resolves.toBe(false);
    const tokens = await app.sessions.issue(app.identity.ownerId, app.identity.deviceId);
    const session = (await app.sessions.authenticate(tokens.accessToken)).session;
    const replacement = { ...app.identity, sessionId: session.id };
    await expect(app.check(replacement)).resolves.toBe(true);
    await app.sessions.issue(app.identity.ownerId, app.identity.deviceId);
    await expect(app.check(replacement)).resolves.toBe(false);
    await expect(app.check(app.identity)).resolves.toBe(false);
  });

  it("设备撤销后重启仍为假，其他设备在同一加密库重启后保持有效", async () => {
    const app = await setup();
    const tokens = await app.sessions.issue(app.identity.ownerId, "target-device");
    const session = (await app.sessions.authenticate(tokens.accessToken)).session;
    const target = { ...app.identity, sessionId: session.id, deviceId: "target-device" };
    await expect(app.check(target)).resolves.toBe(true);
    app.disk.close();
    const restarted = app.open();
    await expect(restarted.check(target)).resolves.toBe(true);
    await restarted.sessions.revokeDeviceSessions(app.actor, "target-device");
    await expect(restarted.check(target)).resolves.toBe(false);
    restarted.disk.close();
    const afterRevoke = app.open();
    await expect(afterRevoke.check(target)).resolves.toBe(false);
    await expect(afterRevoke.check(app.identity)).resolves.toBe(true);
    await afterRevoke.sessions.revoke(app.identity.sessionId);
    afterRevoke.disk.close();
    await expect(app.open().check(app.identity)).resolves.toBe(false);
  });
});
