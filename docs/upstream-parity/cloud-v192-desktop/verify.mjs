// Node 22.22+。只从本地 Git 对象取桌面源码，测试和缓存全部放在云仓临时目录。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const desktop = process.argv[2];
if (!desktop) throw Error("请指定包含两份提交的本地桌面仓");
const revisions = {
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
    // 原样使用两个版本的设备工厂与真实 runtime。额外用例只统一合成账号并导出工厂。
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
    mkdirSync(join(cwd, "scripts"));
    writeFileSync(join(cwd, script), git("show", revisions.current + ":" + script));
    if (!process.argv.includes("--mixed-only")) {
      for (const format of [[], ["--sqlite"]])
        for (const mode of [[], ["--install-retirement"]]) {
          console.log(name, ...format, ...mode);
          run("--experimental-transform-types", join(cwd, script), root, ...format, ...mode);
        }
    }
  }
  const mixed = readFileSync(new URL("mixed.ts", import.meta.url), "utf8");
  writeFileSync(join(dir, "mixed.test.ts"), mixed);
  writeFileSync(join(dir, "vitest.config.mjs"), "export default { test: { testTimeout: 30000 } };\n");
  env.OLUME_CHAT_LOOPBACK_URL = "http://127.0.0.1:1";
  run(join(root, "node_modules/vitest/vitest.mjs"), "run", "--no-cache", "mixed.test.ts");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
