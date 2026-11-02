// 在指纹匹配的隔离副本中追加用例和烟测变体；不改源实现，不安装依赖。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  await readFile(path.join(here, "snapshot.json"), "utf8"),
);
assert.ok(
  process.argv.length === 3 && path.isAbsolute(process.argv[2]),
  "需要隔离源码副本的绝对路径",
);
const target = await realpath(process.argv[2]);
assert.notEqual(
  target,
  "/Users/horacejett/Documents/OLume-cloud",
  "根工作树只读",
);
for (const entry of manifest.files) {
  const bytes = await readFile(path.join(target, entry.path));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    entry.sha256,
    `快照不匹配：${entry.path}`,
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
    // 原单测serve没有传配置环境变量；专项测试按真实server入口传入同一字段。
    const before = "createCloudRuntime({ config, pluginMarket, skillHub,";
    assert.equal(helpers.split(before).length, 2);
    helpers = helpers.replace(
      before,
      "createCloudRuntime({ config, pluginMarket, skillHub, oauthConfigurationFile: env.OLUME_OAUTH_BROKER_CONFIG_FILE,",
    );
  }
  const cases = await readFile(path.join(here, `${kind}.case.ts`), "utf8");
  await writeNew(
    `services/audit-oauth-${kind}.test.ts`,
    helpers + "\n" + cases,
  );
}
const smoke = await readFile(
  path.join(target, "apps/account-service/scripts/deployment-smoke.mjs"),
  "utf8",
);
const marker = "    running = await start({ ...env, ...recovered });";
assert.equal(smoke.split(marker).length, 3, "烟测恢复启动边界变化");
const variants = {
  // 故障注入：删除恢复文件并回指原文件，探测原烟测能否识别这一错误。
  fallback:
    "    await rm(recovered.OLUME_OAUTH_BROKER_CONFIG_FILE);\n" +
    "    recovered.OLUME_OAUTH_BROKER_CONFIG_FILE = env.OLUME_OAUTH_BROKER_CONFIG_FILE;\n",
  // 正向加强：检查精确重定位，并移除原文件，再跑完整独立发布物演练。
  detached:
    '    assert.equal(recovered.OLUME_OAUTH_BROKER_CONFIG_FILE, path.join(await realpath(target), "config/oauth-broker.json"));\n' +
    "    await rm(env.OLUME_OAUTH_BROKER_CONFIG_FILE);\n",
};
// 同一故障经过建议的断言后必须失败，作为覆盖缺口的对照。
variants.guarded = variants.fallback + variants.detached;
for (const [kind, injection] of Object.entries(variants)) {
  await writeNew(
    `apps/account-service/scripts/audit-oauth-${kind}-smoke.mjs`,
    smoke
      .replace(
        "readFile, writeFile, rm, access",
        "readFile, writeFile, rm, access, realpath",
      )
      .replace(marker, injection + marker),
  );
}
await writeNew(
  "audit.vitest.config.ts",
  'import base from "./vitest.config.ts";\n' +
    'export default { ...base, cacheDir: new URL("./.audit-vite", import.meta.url).pathname, test: { ...base.test, cache: false, maxWorkers: 1 } };\n',
);
console.log(
  JSON.stringify({
    status: "ok",
    checkedFiles: manifest.files.length,
    cases: 3,
    smokeVariants: 3,
  }),
);
