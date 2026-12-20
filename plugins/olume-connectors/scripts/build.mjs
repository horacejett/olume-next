import { buildConsole } from './console.mjs';
import { build } from '../../../node_modules/esbuild/lib/main.js';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const snapshot = JSON.parse(readFileSync(resolve(root, 'vendor/open-connector/SOURCE.json'), 'utf8'));
for (const [file, expected] of Object.entries(snapshot.files)) {
  const actual = createHash('sha256').update(readFileSync(resolve(root, 'vendor/open-connector', file))).digest('hex');
  if (actual !== expected) throw new Error(`OpenConnector 固定来源校验失败: ${file}`);
}
mkdirSync(resolve(root, 'node'), { recursive: true });
await build({ absWorkingDir: root, entryPoints: ['src/vendor-entry.mjs'], bundle: true, platform: 'node',
  format: 'cjs', target: 'node22', outfile: 'node/upstream.cjs', legalComments: 'eof' });
process.env.NODE_ENV = "production";
await buildConsole(root);
writeFileSync(resolve(root, 'node/worker.cjs'), readFileSync(resolve(root, 'src/launcher.cjs')));
const worker = await build({ absWorkingDir: root, entryPoints: ['src/worker.ts'], metafile: true, bundle: true, platform: 'node',
  format: 'cjs', target: 'node22', outfile: 'node/runtime.cjs', legalComments: 'eof' });

// 完整目录与执行器沿用上游运行库，在资产定位与历史写入处适配本机宿主。
const headless = await build({
  absWorkingDir: root,
  metafile: true,
  entryPoints: ['node_modules/@oomol-lab/open-connector/src/server/connector-runtime.js'],
  bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true,
  outfile: 'node/open-connector.mjs', legalComments: 'eof',
  external: ['proxy-agent', 'bun:sqlite', 'cloudflare:workers', 'cpu-features', '*.node'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  plugins: [{
    name: 'olume-connector-embedding',
    setup(builder) {
      builder.onLoad({ filter: /open-connector[\\/]src[\\/]server[\\/]connect-app\.js$/ }, ({ path }) => {
        const contents = readFileSync(path, 'utf8');
        const original = 'runs: options.runtimeDatabase.runLogStore,';
        if (contents.split(original).length !== 2) throw new Error('OpenConnector 执行记录入口有变化，请核对固定版本。');
        const historyImport = JSON.stringify(resolve(root, 'src/run-history.mjs'));
        return {
          contents: `import { protectRunHistory } from ${historyImport};\n`
            + contents.replace(original, 'runs: protectRunHistory(options.runtimeDatabase.runLogStore),'),
          resolveDir: dirname(path),
          loader: 'js',
        };
      });
      builder.onLoad({ filter: /open-connector[\\/]src[\\/]server[\\/]connector-assets\.js$/ }, ({ path }) => {
        const contents = readFileSync(path, 'utf8');
        const original = '../../assets/open-connector/';
        if (contents.split(original).length !== 2) throw new Error('OpenConnector 资产位置有变化，请核对固定版本。');
        return { contents: contents.replace(original, '../assets/open-connector/'), loader: 'js' };
      });
    },
  }],
});

// 同步 bundle 实际打入的 npm 依赖许可证及通知，保留没有内联版权的组件说明。
const packageDirs = new Set();
for (const modulePath of Object.keys({ ...worker.metafile.inputs, ...headless.metafile.inputs })) {
  const dependencyPath = modulePath.split(/(?:^|\/)node_modules\//).at(-1);
  if (dependencyPath === modulePath) continue;
  const packageName = dependencyPath.split('/').slice(0, dependencyPath.startsWith('@') ? 2 : 1).join('/');
  packageDirs.add(modulePath.slice(0, -dependencyPath.length) + packageName);
}
const notices = [];
for (const packageDir of [...packageDirs].sort()) {
  const directory = resolve(root, packageDir);
  const metadata = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8'));
  const files = readdirSync(directory).filter((filename) =>
    /^(license|licence|copying|notice|thirdpartynotices)([-.].*)?$/i.test(filename)).sort();
  const texts = files.map((filename) => filename + '\n' + readFileSync(resolve(directory, filename), 'utf8').trim());
  notices.push(metadata.name + ' ' + metadata.version + ' · ' + (metadata.license ?? 'see bundled notices')
    + '\n' + texts.join('\n\n'));
}
writeFileSync(resolve(root, 'node/THIRD-PARTY-NOTICES.txt'), notices.join('\n\n-----\n\n') + '\n');
