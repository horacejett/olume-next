// node scripts/build-public-catalog.mjs /absolute/path/to/new-release
// 沿用云端的 Node 22 ESM 构建选项，只收录匿名目录及现有解析器，不加载账户宿主。
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = process.argv[2];
if (!destination || !path.isAbsolute(destination)) throw new Error('请提供仓库外的新绝对路径');
const output = path.join(await realpath(path.dirname(destination)), path.basename(destination));
if (!path.relative(await realpath(root), output).startsWith('..' + path.sep)) {
  throw new Error('输出不能位于仓库内');
}

const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: ['services/model-catalog/standalone.ts'],
  bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'eof',
  write: false, metafile: true,
});
for (const source of Object.keys(metafile.inputs)) {
  if (!/^(services\/model-catalog|packages\/model-providers|packages\/model-compat)\//.test(source)) {
    throw new Error('公共目录包含未审核的依赖 ' + source);
  }
}

const unit = 'olume-public-catalog.service';
const artifacts = {
  'public-catalog.mjs': outputFiles[0].contents,
  [unit]: await readFile(path.join(root, 'services/model-catalog', unit)),
  LICENSE: await readFile(path.join(root, 'LICENSE')),
  NOTICE: await readFile(path.join(root, 'NOTICE')),
};
await mkdir(output);
const hashes = [];
for (const [name, data] of Object.entries(artifacts)) {
  await writeFile(path.join(output, name), data);
  hashes.push(createHash('sha256').update(data).digest('hex') + '  ' + name);
}
await writeFile(path.join(output, 'SHA256SUMS'), hashes.join('\n') + '\n');
console.info(hashes.join('\n'));
