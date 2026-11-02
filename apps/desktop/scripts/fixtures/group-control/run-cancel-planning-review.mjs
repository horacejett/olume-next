import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const directory = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(directory, '../../..');
const cloudSource = process.env.OLUME_CLOUD_SOURCE;
if (!cloudSource || !path.isAbsolute(cloudSource))
  throw new Error('OLUME_CLOUD_SOURCE 必须指向包含 cloud26 提交的云仓绝对路径');
const cloudCommit = 'aadb8983c217b9f3194b6151efa3e4d8cd6f6d35';
const temporary = mkdtempSync(path.join(os.tmpdir(), 'olume-cancel-review-'));
const require = createRequire(path.join(desktop, 'package.json'));
try {
  // 读取不可变 Git tree；云 checkout 的新声明或脏文件不会改变本次基线。
  const archive = execFileSync(
    'git',
    ['archive', cloudCommit, 'services/companion-cloud', 'services/cloud-contract.ts'],
    { cwd: cloudSource },
  );
  execFileSync('tar', ['-xf', '-', '-C', temporary], { input: archive });
  symlinkSync(
    path.join(cloudSource, 'node_modules'),
    path.join(temporary, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const certificate = path.join(temporary, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      path.join(temporary, 'key.pem'),
      '-out',
      certificate,
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const clientSource = readFileSync(path.join(desktop, 'src/main/maker-ipc/chatServer.ts'));
  console.log(
    JSON.stringify({
      cloudCommit,
      clientCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: desktop,
        encoding: 'utf8',
      }).trim(),
      clientChatServerSha256: createHash('sha256').update(clientSource).digest('hex'),
      engine: 'Node + TLS loopback',
      capabilitiesFixture: '仅后3项在真实 /me 响应追加 groupCancelPlanning:1',
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('vitest/vitest.mjs'),
      'run',
      '--config',
      path.join(directory, 'cancel-planning-vitest.config.mjs'),
    ],
    {
      cwd: desktop,
      env: {
        ...process.env,
        OLUME_CANCEL_CLOUD_SNAPSHOT: temporary,
        OLUME_CANCEL_TLS_DIR: temporary,
        NODE_EXTRA_CA_CERTS: certificate,
      },
      stdio: 'inherit',
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
