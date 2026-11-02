// 校验固定源码后，仅在隔离副本生成审查用例；原实现和原测试保持不变。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const beforeRace = process.argv[3] === "--before-race";
const manifest = JSON.parse(
  await readFile(
    path.join(here, beforeRace ? "initial-snapshot.json" : "snapshot.json"),
    "utf8",
  ),
);
assert.ok(
  (process.argv.length === 3 || (process.argv.length === 4 && beforeRace)) &&
    path.isAbsolute(process.argv[2]),
  "需要隔离源码副本的绝对路径",
);
const target = await realpath(process.argv[2]);
assert.notEqual(
  target,
  "/Users/horacejett/Documents/OLume-cloud",
  "根工作树只读",
);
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
for (const [kind, source, marker] of [
  ["runtime", "services/runtime.test.ts", "test('投稿入口"],
  ["backup", "services/full-backup.test.ts", "test('SkillHub 全冷备"],
]) {
  const original = await readFile(path.join(target, source), "utf8");
  const boundary = original.indexOf(marker);
  assert.ok(boundary > 0, `夹具边界缺失：${source}`);
  let helpers = original.slice(0, boundary);
  if (kind === "backup") {
    // 冷备fixture按真实server传入配置路径，才能验证恢复后的真实入口。
    const before = "createCloudRuntime({ config, pluginMarket, skillHub,";
    assert.equal(helpers.split(before).length, 2);
    helpers = helpers.replace(
      before,
      "createCloudRuntime({ config, pluginMarket, skillHub, speechConfigurationFile: env.OLUME_SPEECH_CONFIG_FILE,",
    );
  }
  await writeNew(
    `services/audit-speech-${kind}.test.ts`,
    helpers +
      "\n" +
      (await readFile(path.join(here, `${kind}.case.ts`), "utf8")),
  );
}
await writeNew(
  "services/audit-speech-admission.test.ts",
  await readFile(path.join(here, "admission.case.ts"), "utf8"),
);
await writeNew(
  "audit.vitest.config.ts",
  'import base from "./vitest.config.ts";\n' +
    'export default { ...base, cacheDir: new URL("./.audit-vite", import.meta.url).pathname, test: { ...base.test, cache: false, maxWorkers: 1 } };\n',
);
console.log(
  JSON.stringify({
    status: "ok",
    checkedFiles: manifest.files.length,
    cases: 4,
  }),
);
