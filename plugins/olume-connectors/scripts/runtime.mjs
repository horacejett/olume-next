import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

const manifest = new URL('../node/binaries.json', import.meta.url);
const { platforms } = JSON.parse(readFileSync(manifest, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// 仅构建机下载 npm 固定归档。插件不联网引导安装，也不依赖用户 PATH。
export function verifyBinaries() {
  return Object.entries(platforms).map(([id, build]) => {
    const file = new URL('./' + id + '.zst', manifest);
    const data = readFileSync(file);
    if (sha(data) !== build.zstdSha256 || data.length !== build.compressedSize ||
        sha(zstdDecompressSync(data, { maxOutputLength: build.size })) !== build.sha256) {
      throw new Error('插件运行环境校验失败 ' + id);
    }
    return 'node/' + id + '.zst';
  });
}

if (process.argv.includes('--prepare')) {
  for (const [id, build] of Object.entries(platforms)) {
    const file = new URL('./' + id + '.zst', manifest);
    if (existsSync(file)) continue;
    const response = await fetch(build.source, { redirect: 'error', signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw Error('下载运行环境失败 ' + id);
    const archive = Buffer.from(await response.arrayBuffer());
    const signature = 'sha512-' + createHash('sha512').update(archive).digest('base64');
    if (signature !== build.integrity) throw Error('运行环境来源校验失败 ' + id);
    const source = 'package/bin/' + (id.startsWith('win32') ? 'node.exe' : 'node');
    const bytes = execFileSync('tar', ['-xzOf', '-', source], { input: archive, maxBuffer: build.size + 1 });
    if (sha(bytes) !== build.sha256) throw Error('运行环境文件校验失败 ' + id);
    const packed = zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 18 } });
    if (sha(packed) !== build.zstdSha256) throw Error('请用 Node 24.23.0 构建压缩包。');
    writeFileSync(file, packed);
  }
  verifyBinaries();
}
