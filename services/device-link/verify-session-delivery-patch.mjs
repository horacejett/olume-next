/** 只读固定根源码，在临时仓重放普通中继投递补丁并验证已有依赖。 */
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
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const local = fileURLToPath(new URL("../../", import.meta.url));
const source = process.argv[2];
if (process.argv.length !== 3 || !source || !path.isAbsolute(source))
  throw Error("请提供已有依赖的云源码仓绝对路径");
const patchBase = path.join(
  local,
  "docs/patches/session-delivery-fence-2026-11-02",
);
const manifest = JSON.parse(readFileSync(patchBase + ".json", "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
if (digest(readFileSync(patchBase + ".patch")) !== manifest.patchSha256)
  throw Error("投递补丁摘要不符");
const temporary = realpathSync(
  mkdtempSync(path.join(tmpdir(), "olume-delivery-fence-")),
);
function run(command, args) {
  const result = spawnSync(command, args, { cwd: temporary, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error("投递补丁验证失败，退出码 " + result.status);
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
  for (const [name, hashes] of Object.entries(manifest.files))
    if (
      digest(readFileSync(path.join(temporary, name))) !== hashes.beforeSha256
    )
      throw Error("补丁基线不匹配：" + name);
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
  for (const name of ["provider-direct-smoke.mjs", "verify-media-client.mjs"])
    run(process.execPath, ["--check", path.join("services/device-link", name)]);
  run(process.execPath, [
    path.join(source, "node_modules/vitest/vitest.mjs"),
    "run",
    "services/device-link",
    "services/runtime.test.ts",
    "--maxWorkers=2",
  ]);
  const evidence = path.join(local, ".codex-audit/same-owner");
  mkdirSync(evidence, { recursive: true });
  const result = {
    rootHead: manifest.rootHead,
    patchSha256: manifest.patchSha256,
    typecheck: "services and account passed",
    integration: "device-link and runtime passed",
    smokeScriptSyntax: "passed; browser/media smoke not rerun",
    sourceWorkspace: "read-only",
    deployment: "not-performed",
  };
  writeFileSync(
    path.join(evidence, "patch-verification.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
