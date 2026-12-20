import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';
import { spawnSync } from 'node:child_process';
import { styles } from './workbench/styles.mjs';

const dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(dir, '../..');
const output = process.argv[2];
if (!output?.endsWith('.olume')) throw new Error('Supply an output path ending in .olume');
// esbuild 默认解析符号链接，按真实路径匹配共享运行时，避免安装后才发现缺少网络依赖。
const runtime = await realpath(join(root, 'packages/browser-control-runtime/src/_generated/leaf/src/infra/net/undici-runtime.ts'));
let runtimeBundled = false;
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: [join(dir, 'node/worker.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  write: false,
  metafile: true,
  legalComments: 'inline',
  plugins: [{
    name: 'bundle-knowledge-runtime',
    setup(buildApi) {
      // Legacy knowledge ingestion extracted document text with OCR disabled.
      // Do not bundle a worker that can download OCR language data on demand.
      buildApi.onResolve({ filter: /^tesseract[.]js$/ }, () => ({ path: 'ocr-disabled', namespace: 'knowledge' }));
      buildApi.onLoad({ filter: /^ocr-disabled$/, namespace: 'knowledge' }, () => ({
        contents: 'export async function createWorker() { throw new Error("OCR is not enabled for knowledge imports"); }',
        loader: 'js',
      }));
      buildApi.onLoad({ filter: /[\\/]undici-runtime\.ts$/ }, async ({ path }) => {
        if (await realpath(path) !== runtime) return;
        const original = await readFile(path, 'utf8');
        const load = 'const require = createRequire(import.meta.url);';
        if (original.split(load).length !== 4) throw new Error('Review the updated pinned Undici runtime');
        runtimeBundled = true;
        // Keep the same dispatcher policy and link its three lazy imports in the standalone bundle.
        return {
          contents: `import * as workerUndici from 'undici';\n${original.replaceAll(load, 'const require = () => workerUndici;')}`,
          loader: 'ts',
        };
      });
    },
  }],
});

if (!runtimeBundled) throw new Error('知识库网络运行时未打入插件包，请检查共享依赖路径。');
// 只跑不依赖制品的隔离测试。只有覆盖清单与真实适配器行为一致才能生成新包。
const env = { ...process.env, OLUME_DOCUMENT_CONTRACTS: '1' };
delete env.NODE_TEST_CONTEXT;
const managementSuites = {
  'dify-knowledge-fs': ['dify'], 'rag-connectors': ['ragflow'],
  'tencent-extended': ['weknora'], 'dify-advanced': ['dify'],
  'wiki-management': ['llmwiki'], 'rag-management': ['dify', 'ragflow'], 'tencent-management': ['weknora', 'ima'],
  'dify-pipeline': ['dify'], 'rag-tasks': ['ragflow'], 'tencent-sync': ['weknora'], 'tencent-initialization': ['weknora'],
};
const contracts = spawnSync(process.execPath, ['--import', 'tsx', '--test',
  ...Object.keys(managementSuites).map(suite => 'tests/' + suite + '.test.ts'),
  'tests/upstream-surface.test.ts', 'tests/provider-boundaries.test.ts', 'tests/document-management.test.ts', 'tests/tencent.test.ts',
  'tests/rag-apis.test.ts', 'tests/rag-mutations.test.ts', 'tests/llmwiki.test.ts', 'tests/host-entry.test.ts',
], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
if (contracts.status !== 0) {
  throw new Error('知识库能力或确认流程校验失败，已停止打包。\n' + contracts.stdout + contracts.stderr);
}
// 即使测试文件被跳过或移除了校验，也不能仅凭进程正常退出放行。
const surface = '上游入口核验通过 ' + (env.OLUME_KNOWLEDGE_UPSTREAM_DIR ? '源码复扫' : '离线清单');
if (!contracts.stdout.includes(surface)) throw new Error('上游核验未实际运行');
console.log(surface);
for (const [suite, sources] of Object.entries(managementSuites)) {
  for (const source of sources) {
    if (!contracts.stdout.includes('管理能力校验通过 ' + suite + ' ' + source + ' ')) {
      throw new Error('未运行管理能力核验 ' + suite + ' ' + source);
    }
  }
}
const archive = new JSZip();
archive.file('node/worker.cjs', outputFiles[0].contents);
const workbench = await build({
  absWorkingDir: root,
  entryPoints: [join(dir, 'workbench/entry.tsx')],
  outfile: 'view.js',
  tsconfig: join(dir, 'workbench/tsconfig.json'),
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
  charset: 'utf8',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  write: false,
  metafile: true,
  legalComments: 'inline',
});
const bundle = extension => workbench.outputFiles.find(file => file.path.endsWith(extension));
archive.file('view.js', bundle('.js').contents);
archive.file('view.css', (bundle('.css')?.text ?? '') + '\n' + await styles(join(dir, 'workbench')));
for (const file of ['ghost.json', 'connection-state.js', 'locale.js', 'resource-reference.js', 'main.js', 'main-view.html', 'settings.html', 'LICENSE', 'NOTICE']) {
  archive.file(file, await readFile(join(dir, file)));
}
for (const folder of ['locales', 'licenses']) {
  for (const file of await readdir(join(dir, folder))) {
    archive.file(`${folder}/${file}`, await readFile(join(dir, folder, file)));
  }
}
// Ship license and NOTICE text for each third-party package in the bundles.
const dependencies = new Map();
for (const input of [...Object.keys(metafile.inputs), ...Object.keys(workbench.metafile.inputs)]) {
  if (input === 'knowledge:ocr-disabled') continue;
  const path = await realpath(join(root, input));
  const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(path);
  if (!match) continue;
  // @antv/layout 内嵌的 ESM 子模块没有独立 package.json，按旧版锁定的原包归集许可。
  const packageDir = match[1].replace('/node_modules/@antv/layout/lib/node_modules/', '/node_modules/');
  if (dependencies.has(packageDir)) continue;
  const { name, version, license } = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  dependencies.set(packageDir, `${name}@${version} (${license})`);
}
const notices = [];
for (const [packageDir, label] of dependencies) {
  const filenames = (await readdir(packageDir)).filter(file => /^(licen[sc]e|notice|copying)([.]|$)/iu.test(file));
  // JSZip 的传递依赖只把完整许可放在 README 的 License 一节。
  if (!filenames.length && label === 'isarray@1.0.0 (MIT)') {
    const source = await readFile(join(packageDir, 'README.md'), 'utf8');
    const license = source.split('## License')[1]?.trim();
    if (!license?.includes('Copyright (c) 2013 Julian Gruber') || !license.endsWith('SOFTWARE.')) {
      throw new Error('isarray 的许可内容已变化，请重新核对。');
    }
    notices.push(label + ' — README.md\n' + license.replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
    continue;
  }
  if (!filenames.length && ['saxes@5.0.1 (ISC)', '@antv/g-lite@2.7.0 (MIT)',
    '@antv/algorithm@0.1.26 (MIT)', '@antv/util@2.0.17 (ISC)', '@antv/event-emitter@0.1.3 (MIT)'].includes(label)) {
    // 这些 npm 包仅附许可证标识，对应许可文本单独收入 licenses/。
    continue;
  }
  if (!filenames.length) { console.error(`Missing license file for ${label}`); process.exitCode = 1; }
  for (const file of filenames) notices.push(`${label} — ${file}\n${await readFile(join(packageDir, file), 'utf8')}`);
}
if (process.exitCode) process.exit(process.exitCode);
if (notices.length) archive.file('THIRD-PARTY-NOTICES.txt', notices.join('\n\n'));
await writeFile(resolve(output), await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
