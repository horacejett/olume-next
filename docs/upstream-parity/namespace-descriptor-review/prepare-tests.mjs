// 固定源码校验后，只在隔离副本生成审查测试与独立缓存配置。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
assert.ok(
  process.argv.length === 3 && path.isAbsolute(process.argv[2]),
  "需要隔离副本的绝对路径",
);
const target = await realpath(process.argv[2]);
const manifest = JSON.parse(
  await readFile(path.join(here, "snapshot.json"), "utf8"),
);
for (const protectedRoot of [
  manifest.sourceDirectory,
  "/Users/horacejett/Documents/OLume-next",
  "/Users/horacejett/Documents/OLume-cloud",
  path.resolve(here, "../../.."),
])
  assert.notEqual(target, path.resolve(protectedRoot), "工作树只读");
for (const file of manifest.files) {
  const bytes = await readFile(path.join(target, file.path));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    file.sha256,
    `快照不匹配：${file.path}`,
  );
}
async function writeNew(relative, content) {
  const file = path.join(target, relative);
  assert.ok(
    (await realpath(path.dirname(file))).startsWith(`${target}${path.sep}`),
    "拒绝写入副本之外",
  );
  try {
    await writeFile(file, content, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    assert.equal(
      await readFile(file, "utf8"),
      content,
      `拒绝覆盖：${relative}`,
    );
  }
}
await writeNew(
  "apps/desktop/src/main/skillhub/__tests__/auditNamespaceDescriptor.test.ts",
  await readFile(path.join(here, "independent.test.ts"), "utf8"),
);
await writeNew(
  "apps/desktop/audit.vitest.config.ts",
  'import base from "./vitest.config";\n' +
    'export default { ...base, cacheDir: new URL("./.audit-vite", import.meta.url).pathname, test: { ...base.test, cache: false, maxWorkers: 1 } };\n',
);
await writeNew(
  "packages/maker-core/audit.vitest.config.ts",
  'export default { cacheDir: new URL("./.audit-vite", import.meta.url).pathname, test: { environment: "node", cache: false, maxWorkers: 1 } };\n',
);
console.log(
  JSON.stringify({ checkedFiles: manifest.files.length, independentCases: 3 }),
);
