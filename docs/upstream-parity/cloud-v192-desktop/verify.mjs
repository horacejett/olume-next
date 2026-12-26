// Node 22.22+。只从本地 Git 对象取桌面源码，测试和缓存全部放在云仓临时目录。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const desktop = process.argv[2];
if (!desktop) throw Error("请指定包含所需提交的本地桌面仓");
const candidate = process.argv.includes("--candidate");
const recovery = candidate || process.argv.includes("--recovery");
const compat = recovery || process.argv.includes("--compat");
let next = "fdd529c6b9c73c4d5b192cb0cddab6504b47233b";
if (recovery) next = "e776ae0362cb876f75903ae8f2eaa06807e36acb";
if (candidate) next = "f061e070be0244cd6bd2ee7c16f15838bd397871";
const revisions = compat
  ? {
      legacy: "9d35f070a25ea7f3f408b469e82a5ef79d48bd59",
      current: "756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b",
      next,
    }
  : {
      current: "e3f701cb6a5f69e57a7ca61dd855c284217872b4",
      legacy: "a71ee1df0a2ba348a49309421f5bdd9832693d7a",
    };
const main = "apps/desktop/src/main/companion-cloud";
const script = "scripts/companion-loopback-smoke.mjs";
const work = join(root, ".codex-audit");
mkdirSync(work, { recursive: true });
const dir = mkdtempSync(join(work, "mixed-"));
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  TMPDIR: dir,
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
};
function git(...args) {
  return execFileSync("git", ["-C", resolve(desktop), ...args], { env, maxBuffer: 64 * 1024 * 1024 });
}
function run(...args) {
  execFileSync(process.execPath, args, { cwd: dir, env, stdio: "inherit" });
}
try {
  for (const [name, revision] of Object.entries(revisions)) {
    const cwd = join(dir, name);
    console.log(name, revision);
    mkdirSync(join(cwd, "node_modules/@cindy"), { recursive: true });
    const tar = git(
      "archive",
      revision,
      main,
      "apps/desktop/src/main/utils/atomicWriteFile.ts",
      "apps/desktop/src/main/localDb/conversationSearch.pure.ts",
      "apps/desktop/src/shared",
      "packages/maker-shared",
    );
    execFileSync("tar", ["-xf", "-"], { cwd, input: tar, env });
    symlinkSync("../../packages/maker-shared", join(cwd, "node_modules/@cindy/maker-shared"));
    symlinkSync(join(root, "node_modules/vitest"), join(cwd, "node_modules/vitest"));
    const harness = join(cwd, main, "__tests__/twoDevices.harness.test.ts");
    const original = readFileSync(harness, "utf8");
    const cut = original.indexOf("describe.skipIf(!BASE)");
    assert(cut > 0);
    // 原样使用各版本的设备工厂与真实 runtime。额外用例只统一合成账号并导出工厂。
    const prefix = original.slice(0, cut).replace(/^const OWNER = .*;$/m, 'const OWNER = "e2emixed";');
    assert(prefix.includes('const OWNER = "e2emixed"'));
    writeFileSync(
      join(cwd, main, "__tests__/device.ts"),
      prefix +
        "\nafterAll(() => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true }); });\n" +
        "export { createDevice, waitFor };\n",
    );
    writeFileSync(
      join(cwd, "apps/desktop/vitest.config.mjs"),
      'export default { test: { name: "standard", testTimeout: 30000 } };\n',
    );
    if (process.argv.includes("--mixed-only")) continue;
    mkdirSync(join(cwd, "scripts"));
    let testSource = original;
    // 0.0.64 只提供上游双设备测试。沿用 0.0.65 的本地回环入口和领取合同，保留旧端运行时与停用断言。
    const smoke = git("show", (name === "legacy" ? revisions.current : revision) + ":" + script).toString();
    if (compat && name === "legacy") {
      const local = git(
        "show",
        revisions.current + ":" + main + "/__tests__/twoDevices.harness.test.ts",
      ).toString();
      const claims = (source, start) => {
        const from = source.indexOf(start, source.indexOf("queued execution"));
        const to = source.indexOf("    const execution = await waitFor", from);
        assert(from > 0 && to > from);
        return source.slice(from, to);
      };
      const localClaims = claims(local, "    const me = await macmini.api").replace(
        "if (localService)",
        "if (BASE)",
      );
      testSource = original.replace(claims(original, "    const claim ="), localClaims);
      writeFileSync(
        join(cwd, script),
        smoke.replace("OLUME_CHAT_LOOPBACK_URL: url", "CINDY_CHAT_HARNESS_URL: url"),
      );
    } else writeFileSync(join(cwd, script), smoke);
    // 两版历史测试的跨机用例没有安装 ID。关时保留原断言，开时明确验证冲突后的实际云状态。
    if (name === "legacy") {
      const guarded = "process.env.OLUME_EXPECT_INSTALL_RETIREMENT === '1'";
      const oldHome =
        "expect(laptop.homes.snapshot().actors.some(actor => actor.externalId === BOT)).toBe(false);";
      const oldDisabled = "expect(retired?.disabled).toBe(true);";
      assert(testSource.includes(oldHome) && testSource.includes(oldDisabled));
      testSource = testSource
        .replace(oldHome, oldHome.replace("toBe(false)", "toBe(" + guarded + ")"))
        .replace(oldDisabled, oldDisabled.replace("toBe(true)", "toBe(!(" + guarded + "))"));
      writeFileSync(harness, testSource);
    }
    for (const format of [[], ["--sqlite"]])
      for (const mode of [[], ["--install-retirement"]]) {
        if (name === "next") mode.push("--room-history");
        console.log(name, ...format, ...mode);
        run("--experimental-transform-types", join(cwd, script), root, ...format, ...mode);
      }
  }
  for (const file of [
    "devices.ts",
    "mixed.ts",
    ...(compat ? ["compat.ts"] : []),
    ...(recovery ? ["recovery.ts"] : []),
  ]) {
    const name = file === "devices.ts" ? file : file.replace(".ts", ".test.ts");
    writeFileSync(join(dir, name), readFileSync(new URL(file, import.meta.url)));
  }
  writeFileSync(
    join(dir, "vitest.config.mjs"),
    "export default { test: { include: ['*.test.ts'], testTimeout: 30000 } };\n",
  );
  env.OLUME_CHAT_LOOPBACK_URL = "http://127.0.0.1:1";
  env.CINDY_CHAT_HARNESS_URL = env.OLUME_CHAT_LOOPBACK_URL;
  run(join(root, "node_modules/vitest/vitest.mjs"), "run", "--no-cache");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
