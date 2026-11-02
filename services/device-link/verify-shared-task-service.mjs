/** 在干净固定根快照重放共享任务候选；不修改源仓或安装依赖。 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const local = fileURLToPath(new URL("../../", import.meta.url)),
  source = process.argv[2];
if (process.argv.length !== 3 || !source || !path.isAbsolute(source))
  throw Error("请提供已有依赖的云源码仓绝对路径");
const patchBase = path.join(
  local,
  "docs/patches/shared-task-service-2026-11-02",
);
const manifest = JSON.parse(readFileSync(patchBase + ".json", "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
if (digest(readFileSync(patchBase + ".patch")) !== manifest.patchSha256) throw Error("补丁摘要不匹配");
const temporary = realpathSync(
  mkdtempSync(path.join(tmpdir(), "olume-shared-task-")),
);
function run(command, args) {
  const result = spawnSync(command, args, { cwd: temporary, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error("共享任务验证失败，退出码 " + result.status);
}
try {
  execFileSync("git", [
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    source,
    temporary,
  ]);
  const archive = execFileSync(
    "git",
    ["-C", source, "archive", manifest.rootHead],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync("tar", ["-xf", "-", "-C", temporary], { input: archive });
  execFileSync("git", ["reset", "--mixed", manifest.rootHead], {
    cwd: temporary,
    stdio: "ignore",
  });
  for (const [name, sha] of Object.entries(manifest.moduleFiles)) {
    const origin = path.join(local, name),
      target = path.join(temporary, name),
      before = manifest.moduleBaseSha256[name];
    if (digest(readFileSync(origin)) !== sha)
      throw Error("独立模块摘要不匹配：" + name);
    if (before ? digest(readFileSync(target)) !== before : existsSync(target))
      throw Error("独立模块基线不匹配：" + name);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(origin, target);
  }
  for (const [name, hashes] of Object.entries(manifest.files)) {
    const file = path.join(temporary, name);
    if (
      hashes.beforeSha256 === null
        ? existsSync(file)
        : digest(readFileSync(file)) !== hashes.beforeSha256
    )
      throw Error("补丁基线不匹配：" + name);
  }
  run("git", ["apply", "--check", patchBase + ".patch"]);
  run("git", ["apply", patchBase + ".patch"]);
  for (const [name, hashes] of Object.entries(manifest.files))
    if (digest(readFileSync(path.join(temporary, name))) !== hashes.afterSha256)
      throw Error("补丁结果不匹配：" + name);
  for (const directory of [
    "",
    "apps/account-service",
    "packages/auth-client",
    "packages/model-providers",
    "packages/device-link",
    "packages/device-link-protocol",
    "packages/device-link-relay",
  ]) {
    const dependency = path.join(source, directory, "node_modules"),
      target = path.join(temporary, directory, "node_modules");
    if (!existsSync(dependency)) continue;
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(dependency, target, "dir");
  }
  for (const config of [
    "tsconfig.json",
    "apps/account-service/tsconfig.json",
    "packages/device-link-relay/tsconfig.json",
  ])
    run(process.execPath, [
      path.join(source, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "-p",
      config,
    ]);
  const vitest = path.join(source, "node_modules/vitest/vitest.mjs");
  run(process.execPath, [
    vitest,
    "run",
    "services/device-link",
    "services/runtime.test.ts",
    "--maxWorkers=2",
  ]);
  run(process.execPath, [
    vitest,
    "run",
    "--root",
    "packages/device-link-relay",
    "--maxWorkers=2",
  ]);
  run(process.execPath, [
    vitest,
    "run",
    "--config",
    "vitest.device-link.config.ts",
    "packages/device-link/src/__tests__/sharedTask",
    "--maxWorkers=2",
  ]);
  const result = {
    rootHead: manifest.rootHead,
    patchSha256: manifest.patchSha256,
    manifestSha256: digest(readFileSync(patchBase + ".json")),
    typecheck: "services, account and relay passed",
    integration:
      "device-link, runtime, relay and original SharedTask consumers passed",
    capability: "explicit runtime option only; production remains disabled",
    sourceWorkspace: "read-only",
    deployment: "not-performed",
  };
  const evidence = path.join(local, ".codex-audit/shared-task");
  mkdirSync(evidence, { recursive: true });
  writeFileSync(
    path.join(evidence, "patch-verification.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
