// 仅向隔离源码副本追加独立用例；先核对候选散列，不修改原实现或原测试。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const final = process.argv[3] === "--final";
assert.ok(
  (process.argv.length === 3 || (process.argv.length === 4 && final)) &&
    path.isAbsolute(process.argv[2]),
  "需要隔离副本的绝对路径",
);
const target = await realpath(process.argv[2]);
const manifest = JSON.parse(
  await readFile(
    path.join(here, final ? "final-snapshot.json" : "snapshot.json"),
    "utf8",
  ),
);
for (const protectedRoot of [
  manifest.sourceDirectory,
  "/Users/horacejett/Documents/OLume-next",
  "/Users/horacejett/Documents/OLume-cloud",
  "/Users/horacejett/Documents/OLume-cloud-worktrees/companions",
  path.resolve(here, "../../.."),
]) {
  assert.notEqual(target, path.resolve(protectedRoot), "拒绝写入工作树根目录");
}
for (const file of manifest.files) {
  const bytes = await readFile(path.join(target, file.path));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    file.sha256,
    `快照不匹配：${file.path}`,
  );
}

async function writeNew(relative, content) {
  const filename = path.join(target, relative);
  const parent = await realpath(path.dirname(filename));
  assert.ok(parent.startsWith(`${target}${path.sep}`), "拒绝写入副本外部");
  try {
    await writeFile(filename, content, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    assert.equal(
      await readFile(filename, "utf8"),
      content,
      `拒绝覆盖：${relative}`,
    );
  }
}

// 两阶段使用同一份初始夹具，避免最终候选自测的改动影响独立对照。
const fixture = await readFile(path.join(here, "fixture.ts"), "utf8");
await writeNew(
  "apps/desktop/src/main/skillhub/__tests__/auditPublishRecovery.test.ts",
  fixture + (await readFile(path.join(here, "recovery.case.ts"), "utf8")),
);
await writeNew(
  "apps/desktop/audit.vitest.config.ts",
  'import base from "./vitest.config";\n' +
    'export default { ...base, cacheDir: new URL("./.audit-vite", import.meta.url).pathname, test: { ...base.test, cache: false, maxWorkers: 1 } };\n',
);
console.log(
  JSON.stringify({ checkedFiles: manifest.files.length, independentCases: 3 }),
);
