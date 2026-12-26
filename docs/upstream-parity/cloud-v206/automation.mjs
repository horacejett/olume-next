// 从已导出的本地源码复验。临时目录与云端单测数据在结束时删除。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const client = process.env.OLUME_CLIENT_SOURCE,
  source = process.env.OLUME_V206_SOURCE;
assert(client && source, "请指定 OLUME_CLIENT_SOURCE 和 OLUME_V206_SOURCE");
const base = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";
const work = fileURLToPath(new URL("../../../.codex-audit/", import.meta.url));
mkdirSync(work, { recursive: true });
const dir = mkdtempSync(join(work, "automation-"));
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  TMPDIR: dir,
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  ELECTRON_OVERRIDE_DIST_PATH: join(dir, "no-electron"),
  ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
};
const tests = [
  "main/__tests__/serverApiClient",
  "main/scheduler-host/__tests__/pluginAutomationHostGuard",
  "main/cindy-brain/__tests__/deviceSyncSlot",
  "main/cindy-brain/__tests__/scheduleSlot",
  "shared/__tests__/pluginIdentity",
].map((name) => "src/" + name + ".test.ts");
const files = [
  "main/device-link/pluginAutomationHostCore",
  "main/device-link/pluginAutomationHost.desktop",
  "main/device-link/deviceLinkApi",
  "main/scheduler-host/pluginAutomationHostGuard",
  "main/serverApiClient",
  "main/cindy-brain/deviceSyncSlot",
  "main/cindy-brain/scheduleSlot",
  "main/cindy-brain/pluginAutomationHostAccessCore",
  "shared/pluginIdentity",
  "shared/ghost",
].map((name) => "src/" + name + ".ts");
function git(...args) {
  return execFileSync("git", ["-C", resolve(client), ...args], { env, encoding: "utf8" }).trim();
}
try {
  for (const file of [...files, ...tests]) {
    const local = resolve(source, "apps/desktop", file);
    assert.equal(git("hash-object", local), git("rev-parse", base + ":apps/desktop/" + file), file);
  }
  cpSync(source, join(dir, "up"), { recursive: true, verbatimSymlinks: true });
  symlinkSync(resolve(client, "node_modules"), join(dir, "node_modules"), "junction");
  const cwd = join(dir, "up/apps/desktop");
  const config = join(dir, "vitest.config.mjs");
  const loop = "automation-loopback.test.ts";
  copyFileSync(new URL("./automation-loopback.ts", import.meta.url), join(cwd, loop));
  writeFileSync(
    config,
    "export default " +
      JSON.stringify({
        resolve: {
          dedupe: ["vitest"],
          alias: {
            "@": join(cwd, "src/renderer"),
            electron: join(cwd, "src/test/vitest/electron-stub.ts"),
            "original-fs": "node:fs",
          },
        },
        test: {
          globals: true,
          environment: "node",
          setupFiles: ["./src/test/vitest/user-data-dir-setup.ts"],
          poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
          include: [...tests, loop],
        },
      }),
  );
  execFileSync(
    process.execPath,
    [
      resolve(client, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      config,
      "--no-cache",
      "--maxWorkers=1",
      "--minWorkers=1",
    ],
    { cwd, env, stdio: "inherit" },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
