// 沿用 automation.mjs 的源码隔离方式，运行独立 Host 的 node:test 原测与三台设备的回环。
// 不启动应用，不使用已登录的配置。仅从现有 Git 对象取回副本缺少的静态导入。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const base = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";
const hostRevision = "4fa2aba8b4dc936a925fc0812a52ebf41eb886b1";
const desktopMain = "92758c795e0db252f4b9ddbae94e6af3581a365d";
const desktopCandidate = "378ab54673f573e26bcc5df30349efd6f45787bc";
const options = process.argv.slice(2);
assert(
  options.every((flag) => ["--host", "--integrated", "--loop-only"].includes(flag)) &&
    !(options.includes("--host") && options.includes("--integrated")),
  "可选 --loop-only，版本参数 --host 与 --integrated 只能选一个",
);
const { OLUME_CLIENT_SOURCE: client, OLUME_V206_SOURCE: source } = process.env;
assert(client && source, "请指定 OLUME_CLIENT_SOURCE 和 OLUME_V206_SOURCE");
const work = fileURLToPath(new URL("../../../.codex-audit/", import.meta.url));
mkdirSync(work, { recursive: true });
const temp = mkdtempSync(join(work, "provider-execution-"));
const root = join(temp, "up");
const cwd = join(root, "apps/host");
const env = {
  PATH: process.env.PATH,
  HOME: temp,
  TMPDIR: temp,
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  ELECTRON_OVERRIDE_DIST_PATH: join(temp, "no-electron"),
  ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
};
const wave = "src/agent/wave4/providerShare";
const assembly = "src/assembly/provider-share-";
const modules = ["task-executor", "guest-outbound", "direct-allocation", "direct-journal", "delegation"];
const tests = [
  "src/agent/provider-share-owned.test.ts",
  "src/agent/provider-share-directory.test.ts",
  wave + "TaskExecutorCore.test.ts",
  wave + "ReconnectGateCore.test.ts",
  ...modules.map((name) => assembly + name + ".test.ts"),
];
const files = [
  "LICENSE",
  "NOTICE",
  "pnpm-lock.yaml",
  "apps/host/package.json",
  ...tests.map((file) => "apps/host/" + file),
  ...modules.map((name) => "apps/host/" + assembly + name + ".ts"),
  ...[
    "ExecutorLinkContract",
    "TaskExecutorCore",
    "ReconnectGateCore",
    "DirectAllocationCore",
    "DirectJournalCore",
    "DirectQueueCore",
    "DelegationCore",
  ].map((name) => "apps/host/" + wave + name + ".ts"),
  "apps/host/src/agent/provider-share-directory.ts",
  "apps/host/src/agent/provider-share-owned.ts",
  "apps/host/src/loaders/test-region.mjs",
  "apps/host/src/loaders/register-raw.mjs",
  "apps/host/src/loaders/raw-hook.mjs",
  "apps/desktop/src/main/device-link/providerShareOwnedSnapshotCore.ts",
  "apps/desktop/src/main/device-link/providerShareListContinuity.ts",
  "apps/desktop/src/main/device-link/providerShareListAuthority.ts",
  "apps/desktop/src/main/device-link/providerShareGuestCore.ts",
  "apps/host/src/assembly/provider-share-command.ts",
  "apps/desktop/src/main/device-link/providerShareUsageStore.ts",
  "apps/desktop/src/main/device-link/providerShareApi.ts",
  "apps/desktop/src/main/device-link/providerShareDelegationChecks.ts",
  "apps/desktop/src/shared/sharedTaskRecovery.ts",
  "packages/maker-shared/src/deviceLinkRevocation.ts",
  "packages/device-link-protocol/src/providerShare.ts",
  ...["client", "providerShareApi", "providerShareEnvelope", "providerSharePeer", "remoteAgent"].map(
    (name) => "packages/device-link/src/" + name + ".ts",
  ),
];

function git(...args) {
  return execFileSync("git", ["-C", resolve(client), ...args], { env, encoding: "utf8" });
}
// 仅替换来宾、名单及 Device Link。属主直接分配与日志保留上游实装。
function useHostCandidate(revision) {
  const archive = join(temp, "candidate.tar");
  const packages = ["packages/device-link", "packages/device-link-protocol"];
  const paths = [
    ...packages,
    "packages/maker-shared/src/deviceLinkRevocation.ts",
    "packages/maker-shared/src/branding.ts",
    "apps/desktop/src/shared/sharedTaskRecovery.ts",
    ...["OwnedSnapshotCore", "ListContinuity", "ListAuthority"].map(
      (name) => "apps/desktop/src/main/device-link/providerShare" + name + ".ts",
    ),
    "apps/host/src/agent/provider-share-directory.ts",
    "apps/host/src/agent/provider-share-owned.ts",
    "apps/host/src/agent/share-link-error.ts",
    ...["ExecutorLinkContract", "GuestOutboundCore", "ReconnectGateCore", "TaskExecutorCore"].map(
      (name) => "apps/host/" + wave + name + ".ts",
    ),
    "apps/host/" + assembly + "task-executor.ts",
  ];
  if (revision === desktopCandidate) {
    // 只有实际导出的每个文件都相同，才共用一次回环结果。
    for (const ref of [desktopMain, desktopCandidate]) {
      git("diff", "--exit-code", "--no-ext-diff", hostRevision, ref, "--", ...paths);
      console.log("分享导出路径与专项版相同", ref);
    }
  }
  git("archive", "--format=tar", "--output=" + archive, revision, ...paths);
  for (const path of packages) rmSync(join(root, path), { recursive: true });
  execFileSync("tar", ["-xf", archive], { cwd: root, env });
}
function gitPath(file) {
  return relative(root, file).split(sep).join("/");
}
function restoreResources() {
  // Host 的目录原测会迁移临时库，按固定提交的 LFS 指针核对本地已安装的 sqlite-vec。
  const ext = { win32: "dll", linux: "so", darwin: "dylib" }[process.platform];
  assert(ext, "缺少对应平台的 sqlite-vec 构建");
  const native = "apps/desktop/native/sqlite-vec/" + process.platform + "-" + process.arch + "/vec0." + ext;
  const pointer = git("show", base + ":" + native);
  const binary = readFileSync(resolve(client, native));
  const sha256 = createHash("sha256").update(binary).digest("hex");
  assert(
    pointer.includes("oid sha256:" + sha256 + "\nsize " + binary.length + "\n"),
    "本地 sqlite-vec 与固定版本不一致",
  );
  mkdirSync(dirname(join(root, native)), { recursive: true });
  writeFileSync(join(root, native), binary);
  for (const file of ["cindy-brain/forge", "cindy-brain/forgeGuide", "updateScriptLinux"]) {
    const script = join(root, "apps/desktop/src/main", file + ".ts");
    assert.equal(git("hash-object", script), git("rev-parse", base + ":" + gitPath(script)));
    for (const [, item] of readFileSync(script, "utf8").matchAll(/from ['"]([^'"]+)\?raw['"]/g)) {
      const dest = resolve(dirname(script), item);
      const path = gitPath(dest);
      assert(path.startsWith("apps/desktop/resources/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, git("show", base + ":" + path));
    }
  }
}
function run(args) {
  execFileSync(process.execPath, args, { cwd, env, stdio: "inherit" });
}
try {
  for (const file of files) {
    assert.equal(git("hash-object", resolve(source, file)), git("rev-parse", base + ":" + file), file);
  }
  cpSync(source, root, { recursive: true, verbatimSymlinks: true });
  symlinkSync(resolve(client, "node_modules"), join(temp, "node_modules"), "junction");
  const resolveHost = createRequire(join(cwd, "package.json")).resolve;
  for (const name of ["device-link", "device-link-protocol"]) {
    assert.equal(resolveHost("@cindy/" + name), join(root, "packages", name, "src/index.ts"));
  }
  if (!options.includes("--loop-only")) {
    restoreResources();
    run([
      "--import",
      "./src/loaders/test-region.mjs",
      "--import",
      "tsx",
      "--import",
      "./src/loaders/register-raw.mjs",
      "--test",
      "--test-concurrency=1",
      ...tests,
    ]);
  }
  const revision = options.includes("--integrated")
    ? desktopCandidate
    : options.includes("--host")
      ? hostRevision
      : base;
  if (revision !== base) useHostCandidate(revision);
  console.log("来宾与重连核心", revision, "属主分配与日志", base);
  const loop = "provider-execution-loopback.test.ts";
  copyFileSync(new URL("./provider-execution-loopback.ts", import.meta.url), join(cwd, loop));
  const config = join(temp, "vitest.config.mjs");
  writeFileSync(
    config,
    "export default " +
      JSON.stringify({
        resolve: { dedupe: ["vitest"] },
        test: { environment: "node", include: [loop], testTimeout: 20000 },
      }),
  );
  run([
    resolve(client, "node_modules/vitest/vitest.mjs"),
    "run",
    "--config",
    config,
    "--no-cache",
    "--maxWorkers=1",
    "--minWorkers=1",
  ]);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
