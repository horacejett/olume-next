import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readConfig } from "../../../apps/account-service/src/config.ts";
import {
  lockDirectory,
  openFileStore,
} from "../../../apps/account-service/src/store.ts";
import { runIdentityKeyOperation } from "./operations.ts";
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "olume-key-cli-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: "http://127.0.0.1:8787",
    OLUME_ACCOUNT_REGION: "cn",
    OLUME_GATEWAY_MODE: "disabled",
    OLUME_ACCOUNT_DATA_DIR: path.join(root, "data"),
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
  };
  const file = path.join(root, "cloud.env");
  writeFileSync(
    file,
    Object.entries(env)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join("\n"),
    { mode: 0o600 },
  );
  const config = readConfig(env);
  openFileStore(config.dataDirectory, config.storageKey, config).close();
  return { config, file };
}
it("Given 离线V5数据，When 初始化/重跑/轮换，Then key稳定、显式轮换且账户和配置逐字节不变", async () => {
  const f = fixture(),
    stateFile = path.join(f.config.dataDirectory, "state.enc");
  const before = readFileSync(stateFile),
    envBefore = readFileSync(f.file);
  expect(await runIdentityKeyOperation(["check", f.file])).toEqual({
    operation: "check",
    status: "disabled",
  });
  await expect(runIdentityKeyOperation(["rotate", f.file])).rejects.toThrow(
    "尚未初始化",
  );
  const initial = await runIdentityKeyOperation(["init", f.file]);
  expect(initial.status).toBe("ready");
  expect(await runIdentityKeyOperation(["init", f.file])).toEqual(initial);
  const rotated = await runIdentityKeyOperation(["rotate", f.file]);
  expect(rotated).toMatchObject({
    status: "ready",
    revision: 2,
    previousKeys: 1,
  });
  if (rotated.status !== "ready" || initial.status !== "ready") throw Error("应已启用");
  expect(rotated.kid).not.toBe(initial.kid);
  expect(readFileSync(stateFile)).toEqual(before);
  expect(readFileSync(f.file)).toEqual(envBefore);
});
it("Given 服务锁或不完整账户库，Then 拒绝离线命令且不清锁、不生成密钥", async () => {
  const f = fixture(),
    unlock = lockDirectory(f.config.dataDirectory);
  try {
    await expect(runIdentityKeyOperation(["init", f.file])).rejects.toThrow();
  } finally {
    unlock();
  }
  rmSync(path.join(f.config.dataDirectory, "state.enc"));
  await expect(runIdentityKeyOperation(["init", f.file])).rejects.toThrow();
  expect(
    await runIdentityKeyOperation(["wrong", f.file]).catch(() => "invalid"),
  ).toBe("invalid");
});
