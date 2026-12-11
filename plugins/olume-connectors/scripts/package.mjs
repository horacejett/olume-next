import './build.mjs';
import JSZip from '../../../node_modules/jszip/lib/index.js';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
export const runtimeFiles = ['ghost.json', 'main.js', 'main-view.html', 'view.js', 'view.css',
  'settings.html', 'settings.js', 'connection-state.js', 'wake.js', 'platform-ui.js', 'platform-operations.js', 'platform-locale.js', 'platform-view.css', 'quick-view.html', 'node/worker.cjs', 'node/open-connector.mjs',
  'node/THIRD-PARTY-NOTICES.txt', 'LICENSE', 'NOTICE', 'CFWORKER-LICENSE',
  'vendor/open-connector/LICENSE.txt', 'vendor/open-connector/LICENSE-APACHE-2.0.txt',
  'vendor/open-connector/NOTICE.md', 'vendor/open-connector/SOURCE.json'];
const zip = new JSZip();
const zipOptions = { date: new Date('2026-12-03T00:00:00.000Z'), createFolders: false };
for (const file of runtimeFiles) zip.file(file, readFileSync(resolve(root, file)), zipOptions);
const assetSource = 'node_modules/@oomol-lab/open-connector/assets/open-connector';
const assetPaths = readdirSync(resolve(root, assetSource), { recursive: true, withFileTypes: true });
const assetRoot = resolve(root, assetSource);
for (const entry of assetPaths.filter(item => item.isFile()).sort((a, b) =>
  resolve(a.parentPath, a.name).localeCompare(resolve(b.parentPath, b.name)))) {
  const source = resolve(entry.parentPath, entry.name);
  const destination = 'assets/open-connector/' + source.slice(assetRoot.length + 1).replaceAll('\\', '/');
  zip.file(destination, readFileSync(source), zipOptions);
}
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
mkdirSync(resolve(root, 'dist'), { recursive: true });
const version = JSON.parse(readFileSync(resolve(root, 'ghost.json'), 'utf8')).version;
const destination = resolve(root, `dist/olume-connectors-${version}.olume`);
writeFileSync(destination, bytes);
console.log(JSON.stringify({ destination, files: Object.keys(zip.files).length, bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex') }));
