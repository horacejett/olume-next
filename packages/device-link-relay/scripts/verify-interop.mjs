/** 在临时目录复现固定上游互通测试；产品包取当前服务树，移动端仅提取纯 TS 恢复夹具。 */
import { execFileSync, spawn } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = path.resolve(packageRoot, "../..");
const sourceRoot = process.env.OLUME_UPSTREAM_GIT ?? repoRoot;
const require = createRequire(path.join(packageRoot, "package.json"));
const { commit } = JSON.parse(
  await readFile(path.join(packageRoot, "UPSTREAM.json"), "utf8"),
);
const fixtureFiles = [
  "apps/mobile/scripts/device-link-reconnect-smoke.mjs",
  "apps/mobile/src/device-link/rehydrate.ts",
  "apps/mobile/src/device-link/topicRegistry.ts",
  "apps/mobile/src/device-link/remoteRetry.ts",
  "apps/mobile/src/device-link/sessionSnapshotSingleFlight.ts",
  "scripts/device-link/interop.test.ts",
  "scripts/device-link/clientHarness.ts",
  "scripts/device-link/vitest.config.ts",
  "packages/maker-shared/package.json",
  "packages/maker-shared/src/deviceLinkContract.ts",
  "packages/maker-shared/src/branding.ts",
];
// 缺少固定 Git 对象就明确失败，不改用主分支或跳过原测试。
execFileSync("git", ["-C", sourceRoot, "cat-file", "-e", `${commit}^{commit}`]);
const workspace = await mkdtemp(path.join(tmpdir(), "olume-relay-interop-"));
try {
  await writeFile(path.join(workspace, "package.json"), '{"type":"module"}\n');
  for (const file of fixtureFiles) {
    const content = execFileSync(
      "git",
      ["-C", sourceRoot, "show", `${commit}:${file}`],
      { maxBuffer: 8 * 1024 * 1024 },
    );
    const destination = path.join(workspace, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
  for (const name of [
    "device-link",
    "device-link-protocol",
    "device-link-relay",
  ]) {
    await cp(
      path.join(repoRoot, "packages", name),
      path.join(workspace, "packages", name),
      {
        recursive: true,
        filter: (source) =>
          !["node_modules", "dist"].includes(path.basename(source)),
      },
    );
  }
  const modules = path.join(workspace, "node_modules");
  await mkdir(path.join(modules, "@cindy"), { recursive: true });
  for (const name of [
    "device-link",
    "device-link-protocol",
    "device-link-relay",
    "maker-shared",
  ]) {
    await symlink(
      path.join(workspace, "packages", name),
      path.join(modules, "@cindy", name),
      "junction",
    );
  }
  for (const name of ["ws", "vitest"]) {
    await symlink(
      path.dirname(require.resolve(`${name}/package.json`)),
      path.join(modules, name),
      "junction",
    );
  }
  const child = spawn(
    process.execPath,
    [
      require.resolve("tsx/cli"),
      "packages/device-link-relay/scripts/run-interop.ts",
    ],
    {
      cwd: workspace,
      stdio: "inherit",
      env: process.env,
    },
  );
  const forward = (signal) => child.kill(signal);
  const onInt = () => forward("SIGINT");
  const onTerm = () => forward("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
