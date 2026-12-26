// 只读导出桌面 Git 快照，云端、客户端和合成数据都在本机。禁止回退到桌面工作树源码。
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const revision = "f061e070be0244cd6bd2ee7c16f15838bd397871";
assert(process.argv[2], "请指定已安装依赖且包含候选提交的本地桌面仓");
const repo = resolve(process.argv[2]);
const work = join(root, ".codex-audit");
mkdirSync(work, { recursive: true });
const dir = mkdtempSync(join(work, "desktop-candidate-"));
const source = join(dir, "client");
const cwd = join(source, "apps/desktop");
const data = mkdtempSync(join(tmpdir(), "olume-synthetic-host-"));
const env = {
  PATH: process.env.PATH,
  HOME: data,
  TMPDIR: data,
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  ELECTRON_OVERRIDE_DIST_PATH: join(dir, "no-electron"),
  ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
};
function git(...args) {
  return execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" }).trim();
}
const tests = [
  "main/__tests__/serverApiClient",
  "main/cindy-brain/__tests__/pluginAutomationAccount",
  "main/cindy-brain/__tests__/deviceSyncSlot",
  "main/cindy-brain/__tests__/scheduleSlot",
  "main/scheduler-host/__tests__/pluginAutomationHostGuard",
  "shared/__tests__/pluginIdentity",
  "renderer/features/scheduler/lib/__tests__/pluginScheduleCreateIntent",
  "renderer/features/scheduler/lib/__tests__/scheduleFormLogic",
  "main/maker-ipc/__tests__/scheduleIntervalJsonBoundary",
  "main/maker-ipc/__tests__/scheduleReadiness",
].map((name) => "src/" + name + ".test.ts");
try {
  for (const commit of ["08e511529b", "14a73c5a29"]) git("merge-base", "--is-ancestor", commit, revision);
  for (const file of ["LICENSE", "NOTICE", "pnpm-lock.yaml"]) {
    assert.equal(git("rev-parse", revision + ":" + file), git("hash-object", join(repo, file)), file);
  }
  assert.equal(
    JSON.parse(readFileSync(join(repo, "node_modules/vitest/package.json"), "utf8")).version,
    "3.2.7",
  );
  console.log("desktop", revision);
  mkdirSync(source);
  const archive = join(dir, "desktop.tar");
  git(
    "archive",
    "--output=" + archive,
    revision,
    "apps/desktop/src",
    "apps/desktop/resources",
    "tools",
    "apps/desktop/package.json",
    "packages",
    "package.json",
    "scripts/shared",
    "config",
  );
  execFileSync("tar", ["-xf", archive], { cwd: source, env });
  symlinkSync(join(repo, "node_modules"), join(source, "node_modules"), "junction");
  // 保留相对工作区链接，确保 maker-scheduler 等包实际来自候选提交。
  function linkWorkspace(from, to, path) {
    cpSync(join(from, path), join(to, path), { recursive: true, verbatimSymlinks: true });
  }
  linkWorkspace(repo, source, "apps/desktop/node_modules/@cindy");
  for (const name of readdirSync(join(source, "packages"))) {
    const links = join("packages", name, "node_modules/@cindy");
    if (existsSync(join(repo, links))) linkWorkspace(repo, source, links);
  }
  // 隔离导出既有测试工厂，运行时、选机接口和调度逻辑均使用两仓原件。
  function fragment(file, start, end) {
    const code = readFileSync(file, "utf8");
    const first = code.indexOf(start),
      last = code.indexOf(end, first + start.length);
    assert(first >= 0 && last > first, file);
    return code.slice(first, last);
  }
  const cloud = join(root, "services/runtime.test.ts");
  const fixture =
    fragment(cloud, "import { afterEach", "test('独立 BOT 授权不可用时") +
    fragment(cloud, "async function connect(base:", "async function assertLoginAndDevice(");
  writeFileSync(
    join(dir, "cloud.ts"),
    fixture.replaceAll("from '../", "from '../../").replaceAll("from './", "from '../../services/") +
      "\nexport {fixture,connect};\n",
  );
  const scheduler = join(source, "packages/maker-scheduler/src/__tests__");
  writeFileSync(
    join(scheduler, "candidate-storage.ts"),
    fragment(join(scheduler, "scheduler.test.ts"), "import { describe", "it('hands a runNow trigger") +
      fragment(join(scheduler, "scheduler.test.ts"), "class FakeClock", "describe('Scheduler',") +
      "\nexport {makeHarness};\n",
  );
  const form = join(cwd, "src/renderer/features/scheduler/lib/__tests__");
  writeFileSync(
    join(form, "candidate-form.ts"),
    fragment(join(form, "scheduleFormLogic.test.ts"), "function makeForm(", "const hasKey =") +
      "\nexport {makeForm};\n",
  );
  // 旧云端保持原版 501，禁止用手写成功回执掩盖版本不兼容。
  const legacy = join(dir, "legacy");
  mkdirSync(legacy);
  execFileSync(
    "git",
    [
      "-C",
      root,
      "archive",
      "--output=" + archive,
      "650b7827a1775cd37ca051d10e285de1d0aa8764",
      "services/device-link",
      "services/cloud-contract.ts",
      "packages/device-link",
      "packages/device-link-protocol",
      "packages/device-link-relay",
    ],
    { env },
  );
  execFileSync("tar", ["-xf", archive], { cwd: legacy, env });
  symlinkSync(join(root, "node_modules"), join(legacy, "node_modules"), "junction");
  for (const name of ["device-link", "device-link-relay"]) {
    const links = join("packages", name, "node_modules/@cindy");
    linkWorkspace(root, legacy, links);
  }
  const loop = "candidate-loopback.test.ts";
  writeFileSync(join(cwd, loop), readFileSync(new URL("./candidate-loopback.ts", import.meta.url)));
  const config = join(dir, "vitest.config.mjs");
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
          testTimeout: 30000,
          poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
          include: process.argv.includes("--loop-only") ? [loop] : [...tests, loop],
        },
      }),
  );
  execFileSync(
    process.execPath,
    [
      join(repo, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      config,
      "--no-cache",
      "--maxWorkers=2",
      "--minWorkers=1",
    ],
    { cwd, env, stdio: "inherit" },
  );
} finally {
  rmSync(data, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
}
