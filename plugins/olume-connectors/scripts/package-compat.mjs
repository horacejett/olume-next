import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';

const [baseline, destination] = process.argv.slice(2);
if (!baseline || !destination?.endsWith('olume-connectors-0.1.2.olume')) {
  throw new Error('请指定原 0.1.1 市场包和 olume-connectors-0.1.2.olume 输出路径。');
}
const original = await readFile(baseline);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
if (sha256(original) !== '97947ca2e484d6e95d15cb75f4217b085c2dc1bb5459211464a17141bc1d8fef') {
  throw new Error('原连接器市场包摘要不匹配。');
}
const zip = await JSZip.loadAsync(original, { checkCRC32: true });
const options = { date: zip.file('ghost.json').date, createFolders: false };
const manifest = JSON.parse(await zip.file('ghost.json').async('string'));
manifest.version = '0.1.2';
zip.file('ghost.json', JSON.stringify(manifest, null, 2) + '\n', options);
for (const file of ['view.js', 'wake.js', 'platform-locale.js']) {
  zip.file(file, await readFile(new URL('../' + file, import.meta.url)), options);
}
const output = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
await writeFile(destination, output);
console.log(sha256(output));
