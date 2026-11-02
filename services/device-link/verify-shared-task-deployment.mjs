/** 在固定根上构建已提交的合成验证快照，验收独立发布及全冷备；不修改源仓。 */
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
  "docs/patches/shared-task-deployment-2026-11-03",
);
const manifest = JSON.parse(readFileSync(patchBase + ".json", "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
if (digest(readFileSync(patchBase + ".patch")) !== manifest.patchSha256)
  throw Error("补丁摘要不匹配");
const workspace = realpathSync(
  mkdtempSync(path.join(tmpdir(), "olume-task-deployment-")),
);
const temporary = path.join(workspace, "source");
mkdirSync(temporary);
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
  // node_modules/ 规则不匹配依赖目录符号链接；仅在临时仓排除这些既有依赖链接。
  writeFileSync(path.join(temporary, ".git/info/exclude"), "node_modules\n");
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
  // 只在临时副本创建验证commit；不将组合候选冒充源仓已发布commit。
  run("git", [
    "add",
    "--",
    "services/device-link/shared-task",
    "apps/account-service/scripts/deployment-smoke.mjs",
  ]);
  run("git", [
    "-c",
    "user.name=OLume Synthetic Validation",
    "-c",
    "user.email=synthetic@invalid",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "Synthetic SharedTask deployment validation on " + manifest.rootHead,
  ]);
  if (
    execFileSync("git", ["status", "--porcelain"], {
      cwd: temporary,
      encoding: "utf8",
    }).trim()
  )
    throw Error("发布验证快照不干净");
  const validationHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: temporary,
    encoding: "utf8",
  }).trim();
  const validationTree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
    cwd: temporary,
    encoding: "utf8",
  }).trim();
  const release = path.join(workspace, "release"),
    smoke = path.join(workspace, "deployment-smoke.mjs");
  run(process.execPath, ["scripts/build-release.mjs", release]);
  const releaseManifest = JSON.parse(
    readFileSync(path.join(release, "release.json"), "utf8"),
  );
  if (
    releaseManifest.sourceDirty ||
    releaseManifest.sourceCommit !== validationHead ||
    existsSync(path.join(release, "node_modules"))
  )
    throw Error("独立发布来源或依赖边界不符");
  // 与实际部署演练相同：打包测试助手，但 supplied --release 分支不加载构建依赖。
  run(path.join(source, "node_modules/esbuild/bin/esbuild"), [
    "apps/account-service/scripts/deployment-smoke.mjs",
    "--bundle",
    "--platform=node",
    "--target=node22",
    "--format=esm",
    "--external:./build-release.mjs",
    "--external:bufferutil",
    "--external:utf-8-validate",
    '--banner:js=import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    "--outfile=" + smoke,
  ]);
  // smoke 自己逐个校验release文件摘要，并从临时cwd启动真实start.mjs与冷备CLI。
  run(process.execPath, [smoke, "--cloud", "--release", release]);
  const result = {
    status: "passed",
    rootHead: manifest.rootHead,
    patchSha256: manifest.patchSha256,
    manifestSha256: digest(readFileSync(patchBase + ".json")),
    validationHead,
    validationTree,
    validationScope:
      "local synthetic commit only; source workspace remains read-only",
    release: {
      version: releaseManifest.version,
      sourceCommit: releaseManifest.sourceCommit,
      sourceDirty: releaseManifest.sourceDirty,
      files: Object.keys(releaseManifest.files).length,
      manifestSha256: digest(readFileSync(path.join(release, "release.json"))),
    },
    smokeSha256: digest(readFileSync(smoke)),
    typecheck: "services, account and relay passed",
    integration:
      "device-link, runtime, relay and original SharedTask consumers passed",
    releaseSmoke:
      "standalone bundled helper and release, dual-account HTTP/WS/media, restart and full cold restore passed",
    coldRestore:
      "all shared-task files copied unchanged before startup; revoked host session closes task; old invitation/media/session rejected; second restart remains terminal",
    entry:
      "root17 services/server.ts explicitly enables SharedTask; preserved without another switch",
    platform: process.platform + "/" + process.arch,
    deployment: "not-performed; coordinator owns new Ubuntu activation",
  };
  const evidence = path.join(local, ".codex-audit/shared-task-deployment");
  mkdirSync(evidence, { recursive: true });
  copyFileSync(
    path.join(release, "release.json"),
    path.join(evidence, "release.json"),
  );
  copyFileSync(smoke, path.join(evidence, "deployment-smoke.mjs"));
  writeFileSync(
    path.join(evidence, "patch-verification.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
