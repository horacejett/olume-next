import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { membershipSchema, tokenPairSchema } from "@cindy/auth-client";
import type { GatewayAdapter, StateStore } from "../contracts.ts";
import { createAccountService } from "../service.ts";
import { createSessions } from "../sessions.ts";
import { createStateStore, openFileStore } from "../store.ts";
import manifest from "../../resources/avatars/manifest.json";
import desktopAvatarDigests from "./fixtures/desktop-avatar-digests.json";

const origin = "https://account.example.invalid";
const deployment = { id: "synthetic", url: "https://gateway.example.invalid" };
const signingKey = Buffer.alloc(32, 7);
const preset = (id = "notionists-aria") => `${origin}/assets/avatars/${id}.png`;
const folders: string[] = [];
afterEach(() => {
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }));
});

function setup(store: StateStore = createStateStore()) {
  const unexpected = vi.fn(async (): Promise<never> => { throw new Error("不应请求网关或上传"); });
  const gateway: GatewayAdapter = {
    login: unexpected, models: unexpected, usage: unexpected, infer: unexpected,
  };
  const options = { store, gateway, publicUrl: origin, region: "cn" as const, deployment, signingKey };
  const sessions = createSessions({ ...options, issuer: origin });
  const handle = createAccountService(options);
  const request = (path: string, method = "GET", token?: string, body?: unknown, signal?: AbortSignal) =>
    handle(new Request(origin + path, {
      method, signal,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
  const patch = (token: string, body: unknown, signal?: AbortSignal) =>
    request("/api/me/profile", "PATCH", token, body, signal);
  const login = async (id = 1, device = "test-device") => sessions.issue(await sessions.register({
    id, username: `synthetic-${id}`, displayName: "网关名称",
    cookie: "synthetic-cookie", apiKey: "synthetic-key",
  }), device);
  return { store, sessions, handle, request, patch, login, unexpected };
}

describe("个人内置头像合同", () => {
  it("既有 30 张 PNG 公开可读，响应/摘要/尺寸与发布及桌面源一致，HEAD 无正文", async () => {
    const app = setup();
    expect(manifest).toHaveLength(30);
    expect(new Set(manifest.map(({ id }) => id)).size).toBe(30);
    const resources = new URL("../../resources/avatars/", import.meta.url);
    expect(readdirSync(resources).filter((name) => name.endsWith(".png")).sort())
      .toEqual(manifest.map(({ id }) => `${id}.png`).sort());
    for (const { id, sha256 } of manifest) {
      const path = `/assets/avatars/${id}.png`;
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.has("set-cookie")).toBe(false);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha256);
      expect(bytes.readUInt32BE(16)).toBe(256);
      expect(bytes.readUInt32BE(20)).toBe(256);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(desktopAvatarDigests.sha256[id as keyof typeof desktopAvatarDigests.sha256]);
      const head = await app.request(path, "HEAD");
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(bytes.length));
      expect(await head.text()).toBe("");
    }
    expect(app.unexpected).not.toHaveBeenCalled();
  });

  it("显式选择所有预设只更新 avatarUrl，不变更身份、绑定、名称或 displayNameSet", async () => {
    const app = setup();
    const tokens = await app.login();
    const before = app.store.read();
    for (const { id } of manifest) {
      const response = await app.patch(tokens.accessToken, { avatarUrl: preset(id) });
      expect(response.status).toBe(200);
      const membership = membershipSchema.parse((await response.json()).membership);
      expect(membership).toEqual({ ...tokens.membership, avatarUrl: preset(id) });
      expect((await (await app.request("/api/me", "GET", tokens.accessToken)).json()).membership).toEqual(membership);
    }
    expect(app.store.read().bindings).toEqual(before.bindings);
    expect(app.store.read().sessions).toEqual(before.sessions);
    expect(Object.values(app.store.read().accounts)[0].displayNameSet).toBeUndefined();
    expect(app.unexpected).not.toHaveBeenCalled();
  });

  it.each([null, "https://external.invalid/a.png", "data:image/png;base64,eA==", "blob:x", "file:///tmp/a.png",
    preset("unknown"), preset("olume"), `${preset()}?x=1`, `${preset()}#x`,
    preset().replace("notionists-aria", "%6eotionists-aria"),
    preset().replace("/assets/", "/other/../assets/"),
    preset().replace("https:", "http:"), preset().replace("account.", "other."),
  ])("非法头像 %s 与显示名一起提交时整次拒绝", async (avatarUrl) => {
    const app = setup();
    const tokens = await app.login();
    const before = app.store.read();
    const response = await app.patch(tokens.accessToken, { displayName: "不能部分写入", avatarUrl });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_REQUEST");
    expect(app.store.read()).toEqual(before);
    expect(app.unexpected).not.toHaveBeenCalled();
  });

  it.each([{}, { avatarPresetId: "notionists-aria" }, { avatarUrl: preset(), upload: true },
    { avatarUrl: preset(), displayName: "" }, { avatarUrl: preset(), displayName: "a\u0000b" },
  ])("拒绝空补丁、未声明字段和无效显示名 %j", async (body) => {
    const app = setup();
    const tokens = await app.login();
    const before = app.store.read();
    expect((await app.patch(tokens.accessToken, body)).status).toBe(400);
    expect(app.store.read()).toEqual(before);
  });

  it.each(["https://custom.invalid/old.png", "future-avatar:unknown", null, undefined])(
    "改名、刷新及重新登录保留原头像 %s；明确选预设才替换", async (avatarUrl) => {
      const app = setup();
      const tokens = await app.login();
      await app.store.transaction((state) => {
        Object.values(state.accounts)[0].membership.avatarUrl = avatarUrl;
      });
      const renamed = await app.patch(tokens.accessToken, { displayName: "独立名称" });
      expect((await renamed.json()).membership.avatarUrl).toBe(avatarUrl);
      expect((await app.sessions.refresh(tokens.refreshToken, "test-device")).membership.avatarUrl).toBe(avatarUrl);
      const next = await app.login();
      expect(next.membership.avatarUrl).toBe(avatarUrl);
      expect(next.membership.displayName).toBe("独立名称");
      const changed = await app.patch(next.accessToken, { avatarUrl: preset() });
      expect((await changed.json()).membership.avatarUrl).toBe(preset());
    },
  );

  it("不同账户隔离；退出后的旧请求不能写入新账户；组织资料拒绝", async () => {
    const app = setup();
    const a = await app.login(1);
    const b = await app.login(2);
    expect((await app.patch(a.accessToken, { avatarUrl: preset() })).status).toBe(200);
    expect((await (await app.request("/api/me", "GET", b.accessToken)).json()).membership.avatarUrl).toBeUndefined();
    await app.request("/api/auth/logout", "POST", a.accessToken, {});
    expect((await app.patch(a.accessToken, { avatarUrl: preset("notionists-milo") })).status).toBe(401);
    await app.store.transaction((state) => {
      Object.values(state.accounts).find(({ membership }) => membership.id === b.membership.id)!.membership.kind = "org";
    });
    expect((await app.patch(b.accessToken, { avatarUrl: preset() })).status).toBe(401);
    const organization = await app.login(2);
    expect((await app.patch(organization.accessToken, { avatarUrl: preset() })).status).toBe(403);
  });

  it("持久化失败不发布部分资料；重试同值和合并改名可恢复", async () => {
    let fail = false;
    const app = setup(createStateStore(undefined, () => { if (fail) throw new Error("合成磁盘故障"); }));
    const tokens = await app.login();
    const before = app.store.read();
    const body = { displayName: "独立名称", avatarUrl: preset() };
    fail = true;
    expect((await app.patch(tokens.accessToken, body)).status).toBe(503);
    expect(app.store.read()).toEqual(before);
    fail = false;
    expect((await app.patch(tokens.accessToken, body)).status).toBe(200);
    const saved = app.store.read();
    expect((await app.patch(tokens.accessToken, body)).status).toBe(200);
    expect(app.store.read()).toEqual(saved);
    expect((await app.login()).membership).toMatchObject(body);
  });

  it("中断 HTTP 请求不提交头像", async () => {
    const app = setup();
    const tokens = await app.login();
    const controller = new AbortController();
    const pending = app.patch(tokens.accessToken, { avatarUrl: preset() }, controller.signal);
    controller.abort();
    expect((await pending).status).toBe(409);
    expect(Object.values(app.store.read().accounts)[0].membership.avatarUrl).toBeUndefined();
  });

  it.each(["cancel", "logout"])("事务真正排队期间 %s，提交前重新检查会话和取消状态", async (action) => {
    const app = setup();
    const tokens = await app.login();
    const { session } = await app.sessions.authenticate(tokens.accessToken);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const blocker = app.store.transaction(async () => { await gate; });
    const revoke = action === "logout" ? app.sessions.revoke(session.id) : undefined;
    const controller = new AbortController();
    const pending = app.sessions.updateProfile(session.id, { avatarUrl: preset() }, controller.signal);
    // 两个操作已同步入串行队列，只有 release 后才允许执行。
    if (action === "cancel") controller.abort();
    const checked = expect(pending).rejects.toMatchObject({
      code: action === "cancel" ? "USER_CANCELLED" : "UNAUTHORIZED",
    });
    release();
    await blocker;
    await revoke;
    await checked;
    expect(Object.values(app.store.read().accounts)[0].membership.avatarUrl).toBeUndefined();
  });

  it("无会话和外部 Origin 不可写入预设", async () => {
    const app = setup();
    expect((await app.request("/api/me/profile", "PATCH", undefined, { avatarUrl: preset() })).status).toBe(401);
    const tokens = await app.login();
    const before = app.store.read();
    const response = await app.handle(new Request(origin + "/api/me/profile", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.accessToken}`, Origin: "https://other.invalid" },
      body: JSON.stringify({ avatarUrl: preset() }),
    }));
    expect(response.status).toBe(403);
    expect(app.store.read()).toEqual(before);
  });

  it("加密文件重开、刷新、另一设备重登均恢复头像且保留 membership 身份", async () => {
    const folder = mkdtempSync(join(tmpdir(), "olume-avatar-contract-"));
    folders.push(folder);
    const options = { deployment, region: "cn" as const };
    const first = openFileStore(folder, signingKey, options);
    const app = setup(first.store);
    let refreshToken: string;
    let membershipId: string;
    try {
      const tokens = await app.login();
      refreshToken = tokens.refreshToken;
      membershipId = tokens.membership.id;
      expect((await app.patch(tokens.accessToken, { avatarUrl: preset() })).status).toBe(200);
      expect(readFileSync(join(folder, "state.enc")).toString()).not.toContain(preset());
    } finally { first.close(); }
    const second = openFileStore(folder, signingKey, options);
    try {
      const restored = setup(second.store);
      const response = await restored.request("/api/auth/refresh", "POST", undefined, {
        refreshToken: refreshToken!, deviceId: "test-device",
      });
      expect(response.status).toBe(200);
      const refreshed = tokenPairSchema.parse(await response.json());
      expect(refreshed.membership).toMatchObject({ id: membershipId!, avatarUrl: preset() });
      expect((await restored.login(1, "other-device")).membership).toEqual(refreshed.membership);
      const me = await restored.request("/api/me", "GET", refreshed.accessToken);
      expect((await me.json()).membership).toEqual(refreshed.membership);
    } finally { second.close(); }
  });

  it("资源白名单不暴露任意文件、未知资源或上传入口", async () => {
    const app = setup();
    for (const path of ["unknown.png", "manifest.json", "README.md", "%2e%2e%2fmanifest.json", "notionists-aria.svg"]) {
      const response = await app.request(`/assets/avatars/${path}`);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await app.request("/assets/avatars/notionists-aria.png", "PUT", undefined, "data")).status).toBe(404);
    expect(app.unexpected).not.toHaveBeenCalled();
  });
});
