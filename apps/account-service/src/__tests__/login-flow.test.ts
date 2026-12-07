import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { LOGIN_FLOW_FILE, createLoginFlow, openFileLoginFlow } from "../login-flow.ts";
import { digest } from "../sessions.ts";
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
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-login-flow-"));
  work.push(directory);
  const file = path.join(directory, LOGIN_FLOW_FILE);
  const first = openFileStore(directory, key, { region });
  try { first.store.openLoginFlow!(origin).putBrowser(pendingKey, pending); }
  finally { first.close(); }
  const bytes = readFileSync(file);
  expect(bytes.includes(Buffer.from(pending.csrf))).toBe(false);
  expect(bytes.includes(Buffer.from(pending.cookie))).toBe(false);
  const options = { file, key, region, origin, write: () => { throw new Error("read-only test"); } };
  expect(openFileLoginFlow(options).browser(pendingKey)).toEqual(pending);
  expect(openFileLoginFlow({ ...options, origin: "https://other.example" }).browser(pendingKey)).toBeUndefined();
  expect(openFileLoginFlow({ ...options, region: "global" }).browser(pendingKey)).toBeUndefined();
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(file, bytes);
  expect(openFileLoginFlow(options).browser(pendingKey)).toBeUndefined();
});

it("写入失败保留前一阶段，期限内只消费一次", () => {
  let reject = false;
  const flow = createLoginFlow(undefined, () => {
    if (reject) throw new Error("synthetic write failure");
  });
  flow.putBrowser(pendingKey, pending);
  reject = true;
  expect(() => flow.issueCode(codeKey, code, pendingKey)).toThrow("synthetic write failure");
  expect(flow.browser(pendingKey)).toEqual(pending);
  expect(flow.code(codeKey)).toBeUndefined();
  reject = false;
  flow.issueCode(codeKey, code, pendingKey);
  expect(flow.browser(pendingKey)).toBeUndefined();
  reject = true;
  expect(() => flow.consumeCode(codeKey)).toThrow("synthetic write failure");
  expect(flow.code(codeKey)).toEqual(code);
  reject = false;
  flow.consumeCode(codeKey);
  expect(flow.code(codeKey)).toBeUndefined();
  flow.issueCode(codeKey, code);
  flow.prune(code.expiresAt);
  expect(flow.code(codeKey)).toBeUndefined();
});
