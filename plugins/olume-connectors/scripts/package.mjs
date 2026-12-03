import './build.mjs';
import JSZip from '../../../node_modules/jszip/lib/index.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
export const runtimeFiles = ['ghost.json', 'main.js', 'main-view.html', 'view.js', 'view.css',
  'settings.html', 'settings.js', 'connection-state.js', 'node/worker.cjs', 'LICENSE', 'NOTICE', 'CFWORKER-LICENSE',
  'vendor/open-connector/LICENSE.txt', 'vendor/open-connector/LICENSE-APACHE-2.0.txt',
  'vendor/open-connector/NOTICE.md', 'vendor/open-connector/SOURCE.json'];
const zip = new JSZip();
for (const file of runtimeFiles) zip.file(file, readFileSync(resolve(root, file)), {
  date: new Date('2026-12-03T00:00:00.000Z'), createFolders: false,
});
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
mkdirSync(resolve(root, 'dist'), { recursive: true });
const version = JSON.parse(readFileSync(resolve(root, 'ghost.json'), 'utf8')).version;
const destination = resolve(root, `dist/olume-connectors-${version}.olume`);
writeFileSync(destination, bytes);
console.log(JSON.stringify({ destination, files: runtimeFiles.length, bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex') }));
