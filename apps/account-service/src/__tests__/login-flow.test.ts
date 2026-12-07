import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { LOGIN_FLOW_DIRECTORY, LOGIN_FLOW_FILE, openFileLoginFlow } from "../login-flow.ts";
import { createAccountService } from "../service.ts";
import { createSessions, digest } from "../sessions.ts";
import { openFileStore } from "../store.ts";

const work: string[] = [];
afterEach(() => work.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true })));

const key = Buffer.alloc(32, 12);
const origin = "https://synthetic-account.example";
const region = "cn" as const;
const pendingKey = digest("synthetic browser identifier");
const codeKey = digest("synthetic code");
const code = { accountId: "synthetic-account", deviceId: "synthetic-device", challenge: digest("verifier"), expiresAt: 120_000 };
const pending = {
  deviceId: code.deviceId, clientType: "desktop" as const, redirectUri: "http://127.0.0.1:10203/auth/callback",
  challenge: code.challenge, state: "synthetic state", csrf: "synthetic csrf", cookie: "synthetic cookie", expiresAt: 360_000,
};

it("加密交接绑定发行源和区域，坏快照不接受旧授权", () => {
  const accountDirectory = mkdtempSync(path.join(os.tmpdir(), "olume-login-flow-"));
  work.push(accountDirectory);
  const directory = path.join(accountDirectory, LOGIN_FLOW_DIRECTORY);
  const file = path.join(directory, LOGIN_FLOW_FILE);
  const first = openFileStore(accountDirectory, key, { region });
  try { first.store.openLoginFlow!(origin).putBrowser(pendingKey, pending); }
  finally { first.close(); }
  const bytes = readFileSync(file);
  expect(bytes.includes(Buffer.from(pending.csrf))).toBe(false);
  expect(bytes.includes(Buffer.from(pending.cookie))).toBe(false);
  const options = { directory, key, region, origin };
  function load(specific = options) {
    const opened = openFileLoginFlow(specific);
    try { return opened.browser(pendingKey); }
    finally { opened.close(); }
  }
  expect(load()).toEqual(pending);
  expect(load({ ...options, origin: "https://other.example" })).toBeUndefined();
  const otherRegion = openFileLoginFlow({ ...options, region: "global" });
  try { expect(otherRegion.browser(pendingKey)).toBeUndefined(); }
  finally { otherRegion.close(); }
  const tamper = new DatabaseSync(file);
  try { tamper.exec("UPDATE flows SET expires_at = expires_at + 1"); }
  finally { tamper.close(); }
  expect(load()).toBeUndefined();
});

it("写入失败保留前一阶段，单行事务只消费一次", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-login-flow-"));
  work.push(directory);
  const flow = openFileLoginFlow({ directory, key, region, origin });
  const failure = new DatabaseSync(path.join(directory, LOGIN_FLOW_FILE));
  try {
    flow.putBrowser(pendingKey, pending);
    failure.exec(`CREATE TRIGGER abort_issue BEFORE INSERT ON flows
      WHEN NEW.kind = 1 BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;`);
    expect(() => flow.issueCode(codeKey, code, pendingKey)).toThrow("synthetic write failure");
    expect(flow.browser(pendingKey)).toEqual(pending);
    expect(flow.code(codeKey)).toBeUndefined();
    failure.exec("DROP TRIGGER abort_issue");
    flow.issueCode(codeKey, code, pendingKey);
    expect(flow.browser(pendingKey)).toBeUndefined();
    failure.exec(`CREATE TRIGGER abort_consume BEFORE DELETE ON flows
      WHEN OLD.kind = 1 BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;`);
    expect(() => flow.consumeCode(codeKey)).toThrow("synthetic write failure");
    expect(flow.code(codeKey)).toEqual(code);
    failure.exec("DROP TRIGGER abort_consume");
    flow.consumeCode(codeKey);
    expect(() => flow.consumeCode(codeKey)).toThrow("INVALID_AUTH_CODE");
    flow.issueCode(codeKey, code);
    flow.prune(code.expiresAt);
    expect(flow.code(codeKey)).toBeUndefined();
  } finally { failure.close(); flow.close(); }
});

it("匿名表单有独立容量，满载写入只变更新增行", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-login-flow-"));
  work.push(directory);
  const flow = openFileLoginFlow({ directory, key, region, origin });
  const inspection = new DatabaseSync(path.join(directory, LOGIN_FLOW_FILE));
  try {
    flow.putBrowser(pendingKey, pending);
    const before = inspection.prepare("SELECT sealed FROM flows WHERE digest = ?").get(pendingKey);
    for (let i = 1; i < 1000; i++) flow.putBrowser(digest(`synthetic form ${i}`), pending);
    expect(() => flow.putBrowser(digest("extra full form"), pending)).toThrow("SERVICE_CAPACITY");
    expect(inspection.prepare("SELECT sealed FROM flows WHERE digest = ?").get(pendingKey)).toEqual(before);
    flow.issueCode(codeKey, code, pendingKey);
    flow.putBrowser(digest("new free slot"), pending);
    expect(flow.code(codeKey)).toEqual(code);
  } finally { inspection.close(); flow.close(); }
});

it("交接目录不可读时仅关闭新登录，健康和原会话仍可用", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-login-flow-"));
  work.push(directory);
  const config = { region, deployment: { id: "synthetic", url: "https://synthetic-gateway.example" } };
  const opened = openFileStore(directory, key, config);
  try {
    const accountOptions = { ...config, store: opened.store, signingKey: Buffer.alloc(32, 19) };
    const sessions = createSessions({ ...accountOptions, issuer: origin });
    const account = { id: 1, username: "synthetic", displayName: "synthetic", cookie: "", apiKey: "" };
    const pair = await sessions.issue(await sessions.register(account), "synthetic-device");
    writeFileSync(path.join(directory, LOGIN_FLOW_DIRECTORY), "synthetic incompatible directory", { mode: 0o600 });
    const unavailable = async () => { throw new Error("synthetic gateway not called"); };
    const handle = createAccountService({
      ...accountOptions, publicUrl: origin,
      gateway: { login: unavailable, models: unavailable, usage: unavailable, infer: unavailable },
    });
    const url = new URL("/api/auth/account/authorize", origin);
    url.search = new URLSearchParams({ device_id: "synthetic-new", client_type: "desktop", client_state: "state",
      code_challenge: digest("v".repeat(64)), code_challenge_method: "S256", redirect_uri: pending.redirectUri }).toString();
    expect((await handle(new Request(url))).status).toBe(503);
    expect((await handle(new Request(origin + "/healthz"))).status).toBe(200);
    expect((await handle(new Request(origin + "/api/auth/refresh", { method: "POST",
      body: JSON.stringify({ refreshToken: pair.refreshToken, deviceId: "synthetic-device" }),
    }))).status).toBe(200);
  } finally { opened.close(); }
});
