import './build.mjs';
import { verifyBinaries } from './runtime.mjs';
import JSZip from '../../../node_modules/jszip/lib/index.js';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const zip = new JSZip();
const options = { date: new Date('2026-12-17T00:00:00.000Z'), createFolders: false };
let expanded = 0;
function add(source, destination = source) {
  const bytes = readFileSync(resolve(root, source));
  expanded += bytes.length;
  zip.file(destination, bytes, destination.endsWith('.zst') ? { ...options, compression: 'STORE' } : options);
}
function addTree(directory, destination) {
  const base = resolve(root, directory);
  const files = readdirSync(base, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(base, resolve(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
  for (const file of files) add(directory + '/' + file, destination + '/' + file);
}
export const runtimeFiles = [
  'ghost.json', 'main.js', 'main-view.html', 'console.js', 'settings.html', 'settings.js', 'connection-state.js',
  'wake.js', 'quick-view.html', 'view.js', 'view.css', 'platform-locale.js', 'node/worker.cjs', 'node/runtime.cjs',
  'node/open-connector.mjs', 'node/THIRD-PARTY-NOTICES.txt', 'node/NODE-LICENSE.txt', 'node/binaries.json',
  'LICENSE', 'NOTICE', 'CFWORKER-LICENSE', ...verifyBinaries(),
  ...['open-connector', 'console'].flatMap(directory => ['LICENSE.txt', 'LICENSE-APACHE-2.0.txt', 'NOTICE.md', 'SOURCE.json']
    .map(file => 'vendor/' + directory + '/' + file)),
];
for (const file of runtimeFiles) add(file);
addTree('node/console', 'node/console');
addTree('node_modules/@oomol-lab/open-connector/assets/open-connector', 'assets/open-connector');
const files = Object.keys(zip.files).length;
if (expanded > 256 * 1024 ** 2 || files > 2048) throw Error('插件解包超过宿主限制。');
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
if (bytes.length > 128 * 1024 ** 2) throw Error('插件包超过宿主限制。');
mkdirSync(resolve(root, 'dist'), { recursive: true });
const version = JSON.parse(readFileSync(resolve(root, 'ghost.json'), 'utf8')).version;
const destination = resolve(root, 'dist/olume-connectors-' + version + '.olume');
const digest = data => createHash('sha256').update(data).digest('hex');
const sha256 = digest(bytes);
writeFileSync(destination, bytes);
if (digest(readFileSync(destination)) !== sha256) throw Error('落盘校验失败。');
console.log(JSON.stringify({ destination, files, expanded, bytes: bytes.length, sha256 }));
