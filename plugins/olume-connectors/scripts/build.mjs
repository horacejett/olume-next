import { build } from '../../../node_modules/esbuild/lib/main.js';
import { readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const snapshot = JSON.parse(readFileSync(resolve(root, 'vendor/open-connector/SOURCE.json'), 'utf8'));
for (const [file, expected] of Object.entries(snapshot.files)) {
  const actual = createHash('sha256').update(readFileSync(resolve(root, 'vendor/open-connector', file))).digest('hex');
  if (actual !== expected) throw new Error(`OpenConnector 固定来源校验失败: ${file}`);
}
mkdirSync(resolve(root, 'node'), { recursive: true });
await build({ absWorkingDir: root, entryPoints: ['src/vendor-entry.mjs'], bundle: true, platform: 'node',
  format: 'cjs', target: 'node22', outfile: 'node/upstream.cjs', legalComments: 'eof' });
await build({ absWorkingDir: root, entryPoints: ['src/worker.ts'], bundle: true, platform: 'node',
  format: 'cjs', target: 'node22', outfile: 'node/worker.cjs', legalComments: 'eof' });
