// Electron 42 附带的 Node 24.19 低于 OpenConnector 的版本要求。
// 子进程只运行已签名插件内固定摘要的可执行文件，沿用宿主 stdio 协议与进程生命周期。
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { zstdDecompressSync } = require('node:zlib');

const arch = process.platform + '-' + process.arch;
const metadata = require('./binaries.json').platforms[arch];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function launch() {
  const packed = readFileSync(join(__dirname, arch + '.zst'));
  if (sha(packed) !== metadata.zstdSha256) throw Error('运行环境压缩文件校验失败');
  const bytes = zstdDecompressSync(packed, { maxOutputLength: metadata.size });
  if (sha(bytes) !== metadata.sha256) throw Error('运行环境文件校验失败');
  const folder = mkdtempSync(join(tmpdir(), 'olume-connectors-'));
  const executable = join(folder, process.platform === 'win32' ? 'node.exe' : 'node');
  const clean = () => {
    try { rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 由系统回收临时目录 */ }
  };
  process.once('exit', clean);
  writeFileSync(executable, bytes, { mode: 0o700, flag: 'wx' });
  const allowed = new Set(['HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'LOCALAPPDATA', 'TMP', 'TMPDIR', 'TEMP', 'LANG', 'LC_ALL', 'TZ']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase())));
  const child = spawn(executable, [join(__dirname, 'runtime.cjs')], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.stdin.on('error', () => child.kill());
  child.once('error', () => { process.exitCode = 1; });
  child.once('close', code => {
    process.stdin.destroy();
    process.exitCode = code ?? 1;
    clean();
    process.off('exit', clean);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill());
}

// 未打包的平台由工作进程检查宿主 Node 版本，旧版工具仍能工作。
if (metadata && zstdDecompressSync) launch();
else require('./runtime.cjs');
