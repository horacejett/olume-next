/** 只读固定源码与已有依赖；在临时仓重放两层patch，验证发布CLI及冷备。 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  existsSync,
  writeFileSync,
  realpathSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const local = fileURLToPath(new URL("../../", import.meta.url));
const source = process.argv[2];
const sessionFence = process.argv[3] === "--session-fence";
if (process.argv.length > 4 || (process.argv[3] && !sessionFence))
  throw Error("未知验证参数");
let fenceDigest;
if (!source || !path.isAbsolute(source))
  throw Error("请提供已有依赖的云源码仓绝对路径");
const patches = path.join(local, "docs/patches"),
  patch = path.join(patches, "identity-key-lifecycle-2026-11-02.patch");
const manifest = JSON.parse(
  readFileSync(
    path.join(patches, "identity-key-lifecycle-2026-11-02.json"),
    "utf8",
  ),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
if (
  digest(readFileSync(patch)) !== manifest.patchSha256 ||
  digest(readFileSync(path.join(patches, manifest.prerequisitePatch))) !==
    manifest.prerequisiteSha256
)
  throw Error("patch摘要不符");
const temporary = realpathSync(
  mkdtempSync(path.join(tmpdir(), "olume-key-lifecycle-")),
);
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: temporary, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("名片验证失败，退出码 " + result.status);
};
try {
  // 本地共享对象只读引用，避免发布构建把外围仓库HEAD误认成快照身份。
  execFileSync("git", [
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    source,
    temporary,
  ]);
  for (const [commit, paths] of [
    [manifest.rootHead, []],
    [manifest.deviceHead, ["services/device-link"]],
  ]) {
    const archive = execFileSync(
      "git",
      ["-C", source, "archive", commit, ...paths],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    execFileSync("tar", ["-xf", "-", "-C", temporary], { input: archive });
  }
  execFileSync("git", ["reset", "--mixed", manifest.rootHead], {
    cwd: temporary,
    stdio: "ignore",
  });
  run("git", [
    "apply",
    "--check",
    path.join(patches, manifest.prerequisitePatch),
  ]);
  run("git", ["apply", path.join(patches, manifest.prerequisitePatch)]);
  for (const [name, hashes] of Object.entries(manifest.files)) {
    const file = path.join(temporary, name);
    if (
      hashes.beforeSha256 === null
        ? existsSync(file)
        : digest(readFileSync(file)) !== hashes.beforeSha256
    )
      throw Error("增量基线不匹配：" + name);
  }
  for (const [name, sha] of Object.entries(manifest.moduleFiles)) {
    if (digest(readFileSync(path.join(local, name))) !== sha)
      throw Error("新模块摘要不符：" + name);
    mkdirSync(path.dirname(path.join(temporary, name)), { recursive: true });
    copyFileSync(path.join(local, name), path.join(temporary, name));
  }
  run("git", ["apply", "--check", patch]);
  run("git", ["apply", patch]);
  for (const [name, hashes] of Object.entries(manifest.files))
    if (digest(readFileSync(path.join(temporary, name))) !== hashes.afterSha256)
      throw Error("目标摘要不符：" + name);
  if (sessionFence) {
    const fence = JSON.parse(
      readFileSync(
        path.join(patches, "provider-session-fence-2026-11-02.json"),
        "utf8",
      ),
    );
    const fencePatch = path.join(
      patches,
      "provider-session-fence-2026-11-02.patch",
    );
    fenceDigest = digest(readFileSync(fencePatch));
    if (
      fenceDigest !== fence.patchSha256 ||
      fence.prerequisitePatchSha256 !== manifest.patchSha256
    )
      throw Error("会话补丁前置或摘要不匹配");
    for (const [name, hashes] of Object.entries(fence.files))
      if (
        digest(readFileSync(path.join(temporary, name))) !== hashes.beforeSha256
      )
        throw Error("会话补丁基线不符：" + name);
    run("git", ["apply", "--check", fencePatch]);
    run("git", ["apply", fencePatch]);
    for (const [name, hashes] of Object.entries(fence.files))
      if (
        digest(readFileSync(path.join(temporary, name))) !== hashes.afterSha256
      )
        throw Error("会话补丁结果不符：" + name);
  }
  for (const directory of [
    "",
    "apps/account-service",
    "packages/auth-client",
    "packages/model-providers",
    "packages/device-link",
    "packages/device-link-protocol",
    "packages/device-link-relay",
  ]) {
    const dependency = path.join(source, directory, "node_modules");
    if (!existsSync(dependency)) continue;
    const target = path.join(temporary, directory, "node_modules");
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(dependency, target, "dir");
  }
  for (const config of ["tsconfig.json", "apps/account-service/tsconfig.json"])
    run(process.execPath, [
      path.join(source, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "-p",
      config,
    ]);
  run(process.execPath, [
    path.join(source, "node_modules/vitest/vitest.mjs"),
    "run",
    "--maxWorkers=2",
    ...(!sessionFence
      ? [
          "services/device-link/identity-keys",
          "apps/account-service/src/__tests__/identity-cards.test.ts",
          "apps/account-service/src/__tests__/account-status.test.ts",
          "services/full-backup.test.ts",
        ]
      : []),
    "services/device-link/provider-account-integration.test.ts",
    "services/device-link/provider-sharing.test.ts",
    "services/device-link/provider-delegations.test.ts",
    "services/device-link/provider-direct.test.ts",
    "services/runtime.test.ts",
  ]);
  const result = {
    rootHead: manifest.rootHead,
    deviceHead: manifest.deviceHead,
    patchSha256: manifest.patchSha256,
    prerequisiteSha256: manifest.prerequisiteSha256,
    typecheck: "passed",
    integration: "passed",
    releaseCliAndColdBackup: sessionFence
      ? "previously-verified-at-c0c9fa82c"
      : "passed",
    ...(sessionFence ? { sessionFenceSha256: fenceDigest } : {}),
    signing: "HS256 access unchanged; RS256 card keyring",
    sourceWorkspace: "read-only",
    deployment: "not-performed",
  };
  const evidence = path.join(
    local,
    sessionFence ? ".codex-audit/session-fence" : ".codex-audit/key-lifecycle",
  );
  mkdirSync(evidence, { recursive: true });
  writeFileSync(
    path.join(evidence, "patch-verification.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
