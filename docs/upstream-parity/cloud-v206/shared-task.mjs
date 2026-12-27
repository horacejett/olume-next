// 只使用本机已核对的 v206 Git 和源码导出。保留旧云严格参数校验及桌面原测的任务日志。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const revision = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";
const old = "031462f6ff387bf68e47084c531540efe9f272e6";
const repo = resolve(process.env.OLUME_CLIENT_SOURCE);
const upstream = resolve(process.env.OLUME_V206_SOURCE);
const hostTest = "apps/desktop/src/main/device-link/__tests__/sharedTaskHost.test.ts";
const env = { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
function git(...args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env }).trim();
}
for (const file of [
  "LICENSE", "NOTICE", hostTest, "apps/desktop/src/main/device-link/sharedTaskHost.ts",
  "apps/desktop/src/main/device-link/sharedTaskAccess.ts", "packages/maker-shared/src/cindyMakeFeature.ts",
  "packages/device-link/src/sharedTaskApi.ts", "packages/device-link/src/sharedTask.ts",
  "packages/device-link/src/protocol.ts", "packages/device-link-protocol/src/sharedTask.ts",
]) {
  assert.equal(git("rev-parse", revision + ":" + file), git("hash-object", join(upstream, file)), file);
}
const source = readFileSync(join(upstream, hostTest), "utf8");
const start = source.indexOf("journal: {");
const end = source.indexOf("\n  };\n  host = new SharedTaskHost", start);
assert(start >= 0 && end > start);
const audit = join(root, ".codex-audit");
mkdirSync(audit, { recursive: true });
const work = mkdtempSync(join(audit, "shared-source-"));
try {
  const legacy = join(work, "legacy");
  mkdirSync(legacy);
  const archive = join(work, "legacy.tar");
  execFileSync("git", [
    "-C", root, "archive", "--output=" + archive, old,
    "services", "packages", "apps/account-service/src", "LICENSE", "NOTICE",
  ], { env });
  execFileSync("tar", ["-xf", archive], { cwd: legacy, env });
  for (const name of ["device-link-protocol", "auth-client"]) {
    const links = join(legacy, "node_modules/@cindy");
    mkdirSync(links, { recursive: true });
    symlinkSync(join(legacy, "packages", name), join(links, name), "junction");
  }
  symlinkSync(upstream, join(work, "upstream"), "junction");
  const loop = readFileSync(new URL("./shared-task-loopback.ts", import.meta.url), "utf8");
  writeFileSync(join(work, "shared.test.ts"), loop.replace("// @journal", () => source.slice(start, end)));
  writeFileSync(join(work, "vitest.config.mjs"), "export default " + JSON.stringify({
    resolve: { dedupe: ["vitest"] },
    test: { include: ["shared.test.ts"], testTimeout: 10000 },
  }));
  execFileSync(process.execPath, [
    join(root, "node_modules/vitest/vitest.mjs"), "run", "--no-cache", "--minWorkers=1", "--maxWorkers=1",
  ], { cwd: work, env: { ...env, HOME: work, TMPDIR: work }, stdio: "inherit" });
} finally {
  rmSync(work, { recursive: true, force: true });
}
