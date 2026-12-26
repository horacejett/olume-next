// 本地已导出的 makecindy/cindy v0.1.206 + 桌面仓现有依赖。只在云仓临时副本中写文件。
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const source = process.env.OLUME_V206_SOURCE;
const client = process.env.OLUME_CLIENT_SOURCE;
assert(source && client, "请指定 OLUME_V206_SOURCE 和 OLUME_CLIENT_SOURCE");
const work = join(root, ".codex-audit");
mkdirSync(work, { recursive: true });
const dir = mkdtempSync(join(work, "recovery-"));
const upstream = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";
const main = "apps/desktop/src/main/companion-cloud";
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  TMPDIR: dir,
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  ELECTRON_OVERRIDE_DIST_PATH: join(dir, "no-electron"),
  ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
};
function git(...args) {
  return execFileSync("git", ["-C", resolve(client), ...args], { env, encoding: "utf8" }).trim();
}
try {
  const files = git("ls-tree", "-r", upstream, "--", main).split("\n");
  assert.equal(files.length, 62);
  for (const row of files) {
    const [info, file] = row.split("\t");
    assert.equal(git("hash-object", resolve(source, file)), info.split(" ")[2], file);
  }
  cpSync(source, join(dir, "up"), { recursive: true, verbatimSymlinks: true });
  symlinkSync(resolve(client, "node_modules"), join(dir, "node_modules"), "junction");
  const cwd = join(dir, "up/apps/desktop");
  const test = readFileSync(new URL("../cloud-v192/loopback.test.ts", import.meta.url), "utf8");
  writeFileSync(
    join(cwd, "loopback.test.ts"),
    test
      .replaceAll('"../../../services/', '"../../../../../services/')
      .replace('"./host.ts"', '"../../../host.ts"'),
  );
  writeFileSync(
    join(dir, "host.ts"),
    [
      'export { startCompanionCloud } from "./up/' + main + '/runtime.ts";',
      'export { createCompanionHomeRegistry } from "./up/' + main + '/homes.ts";',
      'export { fakeLocal, memoryState, rejection } from "./up/' + main + '/__tests__/fakes.ts";',
    ].join("\n"),
  );
  const config = join(dir, "vitest.config.mjs");
  function run(include, guarded) {
    writeFileSync(
      config,
      "export default " +
        JSON.stringify({
          resolve: {
            alias: {
              "@": join(cwd, "src/renderer"),
              electron: join(cwd, "src/test/vitest/electron-stub.ts"),
              "original-fs": "node:fs",
            },
          },
          test: {
            globals: true,
            setupFiles: ["./src/test/vitest/user-data-dir-setup.ts"],
            environment: "node",
            poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
            include: [include],
          },
        }),
    );
    execFileSync(
      process.execPath,
      [
        resolve(client, "node_modules/vitest/vitest.mjs"),
        "run",
        "--config",
        config,
        "--no-cache",
        "--maxWorkers=1",
        "--minWorkers=1",
      ],
      { cwd, env: { ...env, GUARDED: guarded }, stdio: "inherit" },
    );
  }
  run("src/main/companion-cloud/__tests__/{control,state,homes,uploader,materialize}.test.ts", "0");
  for (const guarded of ["0", "1"]) run("loopback.test.ts", guarded);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
