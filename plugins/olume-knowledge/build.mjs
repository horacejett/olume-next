import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';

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
const archive = new JSZip();
archive.file('node/worker.cjs', outputFiles[0].contents);
const graphLayout = await build({
  absWorkingDir: root,
  entryPoints: [join(dir, 'graph-layout.js')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  write: false,
  metafile: true,
  legalComments: 'inline',
});
archive.file('graph-layout.js', graphLayout.outputFiles[0].contents);
for (const file of ['ghost.json', 'connection-state.js', 'legacy-sources.js', 'locale.js', 'resource-reference.js', 'main.js', 'main-view.html', 'settings.html', 'settings.js', 'view.js', 'source-view.js', 'graph-view.js', 'view.css', 'LICENSE', 'NOTICE']) {
  archive.file(file, await readFile(join(dir, file)));
}
for (const folder of ['locales', 'licenses']) {
  for (const file of await readdir(join(dir, folder))) {
    archive.file(`${folder}/${file}`, await readFile(join(dir, folder, file)));
  }
}
// Ship license and NOTICE text for each third-party package in the bundles.
const dependencies = new Map();
for (const input of [...Object.keys(metafile.inputs), ...Object.keys(graphLayout.metafile.inputs)]) {
  if (input === 'knowledge:ocr-disabled') continue;
  const path = await realpath(join(root, input));
  const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(path);
  if (!match) continue;
  const packageDir = match[1];
  if (dependencies.has(packageDir)) continue;
  const { name, version, license } = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  dependencies.set(packageDir, `${name}@${version} (${license})`);
}
const notices = [];
for (const [packageDir, label] of dependencies) {
  const filenames = (await readdir(packageDir)).filter(file => /^(licen[sc]e|notice|copying)([.]|$)/iu.test(file));
  if (!filenames.length && label === 'saxes@5.0.1 (ISC)') continue; // Versioned upstream LICENSE is bundled from licenses/.
  if (!filenames.length) throw new Error(`Missing license file for ${label}`);
  for (const file of filenames) notices.push(`${label} — ${file}\n${await readFile(join(packageDir, file), 'utf8')}`);
}
if (notices.length) archive.file('THIRD-PARTY-NOTICES.txt', notices.join('\n\n'));
await writeFile(resolve(output), await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
