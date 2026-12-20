import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// 沿用知识库的 Undici 内联及许可证收集。所有出网均使用相同的固定地址单跳传输。
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const root = resolve(dir, '../..');
const runtime = await realpath(join(root, 'packages/browser-control-runtime/src/_generated/leaf/src/infra/net/undici-runtime.ts'));
let runtimeBundled = false;
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: [join(dir, '.port/asr/src/index.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  write: false, minify: true,
  metafile: true,
  legalComments: 'inline',
  plugins: [{
    name: 'bundle-meeting-transcription',
    setup(buildApi) {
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

if (!runtimeBundled) throw new Error('会议网络运行时未打入插件包，请检查共享依赖路径。');
const dependencies = new Map();
for (const input of Object.keys(metafile.inputs)) {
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
  if (!filenames.length) throw new Error(`Missing license file for ${label}`);
  for (const file of filenames) notices.push(`${label} — ${file}\n${await readFile(join(packageDir, file), 'utf8')}`);
}
notices.push(await readFile(join(dir, '.port/asr/openclaw-MIT.txt'), 'utf8'));
notices.unshift('OLume 02ff675e086f95a66136e1ff58354c8422b788c7 (file ASR wire and endpoint), OLUME Next cf50aeaf0570179c341cf6e8d56cbe9031a73a97 (streaming, file guard and transcript parsing). Adapted to plugin-local audio files and request-scoped credentials.');
await mkdir(join(dir, "node"), { recursive: true });
await writeFile(join(dir, 'node/asr-NOTICE.txt'), notices.join('\n\n'));
await writeFile(join(dir, 'node/asr.cjs'), outputFiles[0].contents);
