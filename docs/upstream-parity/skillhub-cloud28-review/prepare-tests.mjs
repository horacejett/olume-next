// 仅在隔离源码副本中生成审查用例；先核对全部专项指纹，不修改源实现或安装依赖。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(path.join(here, 'snapshot.json'), 'utf8'));
const argument = process.argv[2];
assert.ok(argument && path.isAbsolute(argument) && process.argv.length === 3,
  '用法：node prepare-tests.mjs /绝对路径/隔离源码副本');
const target = await realpath(argument);
assert.notEqual(target, '/Users/horacejett/Documents/OLume-cloud', '根工作树只读，请使用隔离副本');
for (const entry of manifest.files) {
  const bytes = await readFile(path.join(target, entry.path));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256,
    `审查快照不匹配：${entry.path}`);
}

async function writeNew(relative, content) {
  const filename = path.join(target, relative);
  try { await writeFile(filename, content, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(await readFile(filename, 'utf8'), content, `拒绝覆盖已有内容：${relative}`);
  }
}
for (const [kind, source, marker] of [
  ['runtime', 'services/runtime.test.ts', "test('投稿入口"],
  ['backup', 'services/full-backup.test.ts', "test('SkillHub 全冷备"],
]) {
  const original = await readFile(path.join(target, source), 'utf8');
  const boundary = original.indexOf(marker);
  assert.ok(boundary > 0, `原夹具边界缺失：${source}`);
  const cases = await readFile(path.join(here, kind + '.case.ts'), 'utf8');
  await writeNew(`services/audit-skillhub-${kind}.test.ts`, original.slice(0, boundary) + '\n' + cases);
}
await writeNew('audit.vitest.config.ts',
  'import base from "./vitest.config.ts";\n' +
  'export default { ...base, cacheDir: new URL("./.audit-vite", import.meta.url).pathname, test: { ...base.test, cache: false, maxWorkers: 1 } };\n');
console.log(JSON.stringify({ status: 'ok', checkedFiles: manifest.files.length, tests: 5 }));
