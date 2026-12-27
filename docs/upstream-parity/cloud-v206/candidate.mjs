// 只读导出桌面 Git 快照，云端、客户端和合成数据都在本机。禁止回退到桌面工作树源码。
import { buildSender } from "./candidate-mixed.mjs";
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
const baseline = process.argv.includes("--baseline");
const lease = process.argv.includes("--lease");
const coldOnly = lease || process.argv.includes("--cold-only");
const integrated = process.argv.includes("--integrated");
const mixed = integrated || process.argv.includes("--mixed");
const cold = coldOnly || mixed || process.argv.includes("--cold");
assert(!baseline || !cold, "旧候选没有本轮冷恢复入口");
assert(!lease || !mixed, "单向租约需要收发双方都是新版桌面");
const revisions = {
  lease: "378ab54673f573e26bcc5df30349efd6f45787bc",
  cold: "e9feb7e392d302244e48da6df0acd622ff89a8ce",
  baseline: "f061e070be0244cd6bd2ee7c16f15838bd397871",
  integration: "4351931a7f77d1456ab0f46edbd05f4d73f1d050",
};
const revision = revisions[lease ? "lease" : cold ? "cold" : baseline ? "baseline" : "integration"];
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
  ...(baseline
    ? []
    : [
        "main/cindy-brain/__tests__/ghostInstallConsent",
        "main/cindy-brain/__tests__/ghostInstallReceipt",
        "main/cindy-brain/__tests__/subscriptionGateway",
        "main/cindy-brain/__tests__/scheduleControlPointGate",
        "main/scheduler-host/__tests__/schedulerQueueWiring",
      ]),
  ...(cold
    ? [
        "main/device-link/__tests__/offlineInboxIntentStore",
        "renderer/features/device-link/__tests__/offlineInboxReplay",
        "main/maker-ipc/__tests__/sessionHandoffIpc",
        "main/localDb/__tests__/agentInputQueueSnapshotsPersistence",
        "main/scheduler-host/__tests__/storage.db",
      ]
    : []),
].map((name) => "src/" + name + ".test.ts");
try {
  const required = ["08e511529bc05881aa2ca053c3be25f303ad0857", "14a73c5a293064ccd45866329a9e551700da34ec"];
  if (!baseline) required.push("9ea7489e8713563fe0e22f2c53d7c8649d5cbbdc");
  for (const commit of required) git("merge-base", "--is-ancestor", commit, revision);
  for (const file of ["LICENSE", "NOTICE"]) {
    assert.equal(git("rev-parse", revision + ":" + file), git("hash-object", join(repo, file)), file);
  }
  // 复用的是已安装依赖。桌面工作树可能正在编辑下一批锁文件，按 pnpm 的实际安装快照核验。
  assert.equal(
    git("rev-parse", revision + ":pnpm-lock.yaml"),
    git("hash-object", join(repo, "node_modules/.pnpm/lock.yaml")),
    "已安装依赖与候选不符",
  );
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
    ...(cold
      ? ["apps/desktop/drizzle", "apps/desktop/native/sqlite-vec/" + process.platform + "-" + process.arch]
      : []),
    "tools",
    "apps/desktop/package.json",
    "apps/desktop/env.d.ts",
    "apps/desktop/tsconfig.json",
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
    "import type { ScheduleFormState } from '../scheduleFormLogic';\n" +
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
  const coordinator = "src/main/maker-ipc/__tests__/agent-input-coordinator.test.ts";
  let suite = readFileSync(new URL("./candidate-loopback.ts", import.meta.url), "utf8");
  if (!baseline) {
    // 按原有作用域装入桌面接线，避免为测试重写门控顺序。旧候选没有这些入口。
    const main = join(cwd, "src/main");
    const hooks = fragment(
      join(main, "cindy-brain/index.ts"),
      "export async function screenGhostControlPoint(",
      "/**",
    );
    const deps = fragment(
      join(main, "bootstrap-electron.ts"),
      "screenControlPoint: screenGhostControlPoint,",
      "      maker,",
    );
    const runner = fragment(
      join(main, "scheduler-host/index.ts"),
      "  const baseRunner: ScheduleRunner",
      "  // 双开让位开关",
    );
    assert(hooks.includes("export function resolveGhostControlPointPlugin("));
    assert(deps.includes("resolvePreRunPlugin:"));
    assert(runner.includes("withPluginAutomationHost(baseRunner, pluginAutomationAccount)"));
    const control = readFileSync(new URL("./candidate-control.ts", import.meta.url), "utf8");
    suite +=
      "\n" +
      control
        .replace("// @control-hooks", () => hooks.replaceAll("export ", ""))
        .replace("// @control-deps", () => deps)
        .replace("// @control-runner", () => runner);
  }
  if (cold) {
    if (mixed) {
      buildSender({ repo, cwd, git, fragment, integrated });
      env.OLUME_COLD_MIXED = "1";
    }
    const patch = fragment(
      join(cwd, "src/main/localDb/ipc/sessions.ts"),
      "async function writeSessionPatch(",
      "async function setTerminalSessionStatus(",
    );
    assert(patch.includes("inboxHandledWhere("));
    const queued = fragment(
      join(cwd, "src/main/localDb/__tests__/agentInputQueueSnapshotsPersistence.test.ts"),
      "function queued(",
      "function installDb(",
    );
    // 只装入主进程的真实异常映射，避免启动整机 IPC 依赖的其他设备服务。
    const ipc = join(cwd, "src/main/device-link/ipc.ts");
    const errors =
      fragment(ipc, "const DEVICE_LINK_CODE_MAP:", "/**") +
      fragment(ipc, "function rethrowDeviceLinkError(", "/** ServerApiError");
    const register = join(cwd, "src/main/maker-ipc/register.ts");
    const validate = fragment(
      register,
      lease ? "validate: (deviceId, input, _assertAccess," : "validate: async (deviceId, input) => {",
      "\n  });\n\n  initializeBotAuthorizationHost",
    );
    assert(validate.includes("'validate-task-action'"));
    const relay = readFileSync(new URL("./candidate-relay.ts", import.meta.url), "utf8");
    let recovery = readFileSync(new URL("./candidate-cold.ts", import.meta.url), "utf8");
    if (lease) {
      env.OLUME_COLD_LEASE = "1";
      const eligibility = fragment(register, "canLeaseTarget: async (id,", "create: createRemoteSessionOpener(");
      assert(eligibility.includes("!isSessionSharedTaskActive(id)"));
      const capture = fragment(register, "captureAccess: captureSessionHandoffAccess,", "sendTaskReturn:");
      recovery = recovery
        .replace("// @lease-target", () => eligibility + capture)
        .replace("// @lease-inbound", 'inboundAccessBlock: () => "remote-control",')
        .replace(
          "// @lease-queue",
          "await params.taskActionDeliveryGuard!.beforeEnqueue!(); params.assertDispatchCurrent!();",
        )
        .replace("// @lease-renew", "await renewQueuedLease(receiver.handle);");
      recovery += "\n" + readFileSync(new URL("./candidate-lease.ts", import.meta.url), "utf8");
      // 在临时 Git 副本复用桌面协调器原测的 createHarness 和发送端口。
      const dispatch = readFileSync(new URL("./candidate-dispatch.ts", import.meta.url), "utf8");
      writeFileSync(join(cwd, coordinator), "\n" + dispatch, { flag: "a" });
    }
    suite +=
      "\n" + patch + queued + errors + relay + recovery.replace("// @validate-handoff", () => validate);
  }
  writeFileSync(join(cwd, loop), suite);
  if (process.argv.includes("--typecheck")) {
    // 桌面和云仓各有自己的依赖树。只在导出目录恢复工作区链接，按云宿主的 Node 22 类型检查。
    linkWorkspace(repo, source, "apps/desktop/node_modules/cindy-tools");
    const mime = "packages/remote-file-service/node_modules/mime";
    symlinkSync(join(repo, mime), join(source, mime), "junction");
    const types = join(cwd, "candidate-types.json");
    writeFileSync(
      types,
      JSON.stringify({
        extends: "./tsconfig.json",
        compilerOptions: {
          noEmit: true,
          allowImportingTsExtensions: true,
          types: ["node", "vitest/globals"],
          typeRoots: [join(root, "node_modules/@types"), join(source, "node_modules")],
        },
        include: [loop, ...(lease ? [coordinator] : []), "env.d.ts", "src/**/*.d.ts"],
      }),
    );
    // 两仓 model-providers 同名同版本，TypeScript 会合并不同的声明。
    // 仅在类型检查期间区分临时副本的包标识，运行前恢复原清单。
    const manifest = join(source, "packages/model-providers/package.json");
    const original = readFileSync(manifest, "utf8");
    const pkg = JSON.parse(original);
    const cloudPkg = JSON.parse(readFileSync(join(root, "packages/model-providers/package.json"), "utf8"));
    const collides = pkg.name === cloudPkg.name && pkg.version === cloudPkg.version;
    try {
      if (collides)
        writeFileSync(manifest, JSON.stringify({ ...pkg, version: pkg.version + "-desktop-audit" }));
      execFileSync(
        process.execPath,
        ["--max-old-space-size=12288", join(repo, "node_modules/typescript/bin/tsc"), "-p", types],
        { cwd, env, stdio: "inherit" },
      );
    } finally {
      if (collides) writeFileSync(manifest, original);
    }
    console.log("候选回环类型检查通过");
  }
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
          include: lease ? [loop, coordinator] : process.argv.includes("--loop-only") ? [loop] : [...tests, loop],
        },
      }),
  );
  const command = [
    join(repo, "node_modules/vitest/vitest.mjs"),
    "run",
    "--config",
    config,
    "--no-cache",
    "--maxWorkers=2",
    "--minWorkers=1",
  ];
  if (cold) {
    // 每段都是独立 Node 进程。仅保留本次临时目录，不传递登录令牌、对象或内存中的授权。
    const epoch = String(Date.now());
    for (const phase of ["write", "takeover", "disconnect", "replay", "verify"]) {
      execFileSync(process.execPath, [...command, loop, "-t", "冷恢复"], {
        cwd,
        env: { ...env, OLUME_COLD_PHASE: phase, OLUME_COLD_EPOCH: epoch },
        stdio: "inherit",
      });
    }
    if (lease) {
      const suite = "task action dispatch authorization|单向交接冷恢复";
      execFileSync(process.execPath, [...command, coordinator, "-t", suite], { cwd, env, stdio: "inherit" });
    }
  }
  if (!coldOnly) execFileSync(process.execPath, command, { cwd, env, stdio: "inherit" });
} finally {
  rmSync(data, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
}
