import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const directory = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(directory, '../../..');
const cloudSource = process.env.OLUME_CLOUD_SOURCE;
if (!cloudSource || !path.isAbsolute(cloudSource) || !existsSync(path.join(cloudSource, 'services/companion-cloud/inbox.ts'))) {
  throw new Error('请将 OLUME_CLOUD_SOURCE 指向带收件箱实现和依赖的独立云快照绝对路径');
}
const temporary = mkdtempSync(path.join(os.tmpdir(), 'olume-peer-inbox-'));
const require = createRequire(path.join(desktop, 'package.json'));
try {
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
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('vitest/vitest.mjs'),
      'run',
      '--config',
      path.join(directory, 'vitest.config.mjs'),
    ],
    {
      cwd: desktop,
      env: {
        ...process.env,
        OLUME_INBOX_TLS_DIR: temporary,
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
