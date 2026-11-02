/** 在独立临时源码副本验证接线patch；不会修改根/A工作树、生产配置或已安装依赖。 */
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
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const local = fileURLToPath(new URL("../../", import.meta.url));
const source = process.argv[2];
if (!source || !path.isAbsolute(source))
  throw Error("请提供已有依赖的云源码仓绝对路径；仅作只读快照来源");
const patchPath = path.join(
  local,
  "docs/patches/provider-account-integration-2026-11-02.patch",
);
const manifest = JSON.parse(
  readFileSync(
    path.join(
      local,
      "docs/patches/provider-account-integration-2026-11-02.json",
    ),
    "utf8",
  ),
);
const digest = (value) => createHash("sha256").update(value).digest("hex");
if (digest(readFileSync(patchPath)) !== manifest.patchSha256)
  throw Error("patch摘要不符");
const temporary = realpathSync(
  mkdtempSync(path.join(tmpdir(), "olume-account-patch-")),
);
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: temporary, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error("接线验证失败：" + command + "，退出码 " + result.status);
};
try {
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
  for (const [name, hashes] of Object.entries(manifest.files)) {
    const file = path.join(temporary, name);
    if (
      hashes.beforeSha256 === null
        ? existsSync(file)
        : digest(readFileSync(file)) !== hashes.beforeSha256
    )
      throw Error("基线文件不匹配：" + name);
  }
  run("git", ["apply", "--check", patchPath]);
  run("git", ["apply", patchPath]);
  for (const [name, hashes] of Object.entries(manifest.files))
    if (digest(readFileSync(path.join(temporary, name))) !== hashes.afterSha256)
      throw Error("应用结果摘要不符：" + name);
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
  run(process.execPath, [
    path.join(source, "node_modules/typescript/bin/tsc"),
    "--noEmit",
    "-p",
    "tsconfig.json",
  ]);
  // 只跑接线与受影响合同，不在此重复全云/真实客户端验收。
  run(process.execPath, [
    path.join(source, "node_modules/vitest/vitest.mjs"),
    "run",
    "--maxWorkers=2",
    "services/device-link/provider-account-integration.test.ts",
    "apps/account-service/src/__tests__/identity-cards.test.ts",
    "apps/account-service/src/__tests__/session-active.test.ts",
    "apps/account-service/src/__tests__/cloud-authenticate.test.ts",
    "services/runtime.test.ts",
  ]);
  const result = {
    rootHead: manifest.rootHead,
    deviceHead: manifest.deviceHead,
    patchSha256: manifest.patchSha256,
    typecheck: "passed",
    integration: "passed",
    sourceWorkspace: "read-only",
    signing:
      "HS256 access unchanged; optional injected RS256 identity card key",
  };
  const evidence = path.join(local, ".codex-audit/provider-account");
  mkdirSync(evidence, { recursive: true });
  writeFileSync(
    path.join(evidence, "patch-verification.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
