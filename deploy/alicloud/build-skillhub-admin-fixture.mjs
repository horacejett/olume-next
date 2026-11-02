// 从固定 Git 对象构建审核 CLI/合成服务器，不读取工作区未提交内容，不安装依赖。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const commit = 'af4c2071c8f0ce964be457b74ccc0b5077da1533';
const [sourceArgument, outputArgument] = process.argv.slice(2);
assert.ok(sourceArgument && outputArgument && process.argv.length === 4
  && path.isAbsolute(sourceArgument) && path.isAbsolute(outputArgument),
  '用法：node build-skillhub-admin-fixture.mjs /绝对来源仓库 /全新输出目录');
const repository = await realpath(sourceArgument);
const output = path.join(await realpath(path.dirname(outputArgument)), path.basename(outputArgument));
assert.ok(!output.startsWith(repository + path.sep) && output !== repository, '不允许写入来源仓库');
await mkdir(output);
const source = path.join(output, 'source');
await mkdir(source);
const archive = execFileSync('git', ['archive', commit, 'services/skillhub-cloud', 'services/cloud-contract.ts'],
  { cwd: repository, maxBuffer: 16 * 1024 * 1024 });
execFileSync('/usr/bin/tar', ['-xf', '-', '-C', source], { input: archive });
const here = path.dirname(fileURLToPath(import.meta.url));
const index = path.join(source, 'services/skillhub-cloud/index.ts');
const entry = path.join(source, 'services/skillhub-cloud/review-cli.ts');
const fixture = (await readFile(path.join(here, 'olume-skillhub-admin-test-server.ts'), 'utf8'))
  .replace("'@skillhub-review-source'", JSON.stringify(index));
const options = { bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
  nodePaths: [path.resolve(here, '../../node_modules'), path.join(repository, 'node_modules')],
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' } };
const cli = path.join(output, 'cli.mjs');
const server = path.join(output, 'server.mjs');
await build({ ...options, entryPoints: [entry], outfile: cli });
await build({ ...options, stdin: { contents: fixture, resolveDir: here, sourcefile: 'synthetic-server.ts', loader: 'ts' }, outfile: server });
const files = {};
for (const filename of [cli, server]) files[path.basename(filename)] = createHash('sha256').update(await readFile(filename)).digest('hex');
await writeFile(path.join(output, 'sources.json'), JSON.stringify({ commit, files }, null, 2) + '\n');
const dependencies = path.join(repository, 'node_modules');
const configuration = {
  compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true,
    skipLibCheck: true, noEmit: true, esModuleInterop: true, allowImportingTsExtensions: true,
    types: ['node'], typeRoots: [path.join(dependencies, '@types')], baseUrl: here,
    paths: { '@skillhub-review-source': [index],
      jszip: [path.join(dependencies, 'jszip')], zod: [path.join(dependencies, 'zod')],
      'gray-matter': [path.join(dependencies, 'gray-matter')] },
  },
  files: [path.join(here, 'olume-skillhub-admin-test-server.ts')],
};
await writeFile(path.join(output, 'fixture-tsconfig.json'), JSON.stringify(configuration, null, 2) + '\n');
console.log(JSON.stringify({ commit, cli, server }));
