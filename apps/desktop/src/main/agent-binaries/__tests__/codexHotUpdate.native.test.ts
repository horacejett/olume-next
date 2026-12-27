import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { c as createTar } from 'tar';
import { expect, it, vi } from 'vitest';
import type { Manifest } from '../../manifestService';
import { configureDefaultDownloadRequest } from '../../downloader/transport';
import { probeBinaryVersion } from '../binary-version-probe';
import { ensureCodexCliLauncher } from '../codex-cli-launcher';
import { cleanupObsoleteVersions, getInstallState, getReadyBinaryPath, hotUpdate, onReadyBinaryChanged, prepare } from '../index';

// Use two preverified local packages. Only Electron's environment and HTTP adapter
// are replaced. The real downloader, archive verifier, extraction and CLI run here.
const fixture = vi.hoisted(() => ({ root: '', base: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => fixture.root, getVersion: () => '1.0.0' },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('../../manifestService.js', () => ({
  getBaseUrl: () => fixture.base,
  getCachedManifest: () => null,
  fetchManifest: async () => null,
  getPlatformKey: () => process.platform + '-' + process.arch,
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }));
vi.mock('../../downloader/index.js', () => import('../../downloader/service.js'));

const previous = process.env.OLUME_CODEX_TEST_PREVIOUS_PACKAGE;
const candidate = process.env.OLUME_CODEX_TEST_NEXT_PACKAGE;
const executable = path.join('bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
async function versionOf(root: string): Promise<string> {
  const { version } = JSON.parse(await readFile(path.join(root, 'codex-package.json'), 'utf8'));
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(await probeBinaryVersion(path.join(root, executable))).toBe(version);
  return version;
}

it.skipIf(!previous || !candidate)('switches real Codex packages via loopback without losing the running binary', async () => {
  const from = await versionOf(previous!);
  const to = await versionOf(candidate!);
  const file = 'codex-package/' + to + '/' + process.platform + '-' + process.arch + '/codex.tar.gz';
  fixture.root = await mkdtemp(path.join(tmpdir(), 'olume-codex-update-'));
  const archive = path.join(fixture.root, 'package.tar.gz');
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.url !== '/' + file) { res.writeHead(404).end(); return; }
    requests++;
    createReadStream(archive).pipe(res);
  });
  const ready = vi.fn((event: { binaryPath: string }) => ensureCodexCliLauncher(event.binaryPath));
  const unsubscribe = onReadyBinaryChanged(ready);
  try {
    const install = path.join(fixture.root, 'codex-package', from);
    await cp(previous!, install, { recursive: true });
    await writeFile(path.join(install, '.verified'), '');
    const initial = path.join(install, executable);
    expect(await prepare('codex', { localOnly: true })).toMatchObject({ ready: true, path: initial });
    await createTar({ cwd: candidate!, file: archive, gzip: { level: 1 } }, ['.']);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    const manifest = { app: {}, codexPackage: {
      file, version: to, size: (await stat(archive)).size, sha256: hash.digest('hex'),
    } } as Manifest;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('No loopback listener');
    fixture.base = 'http://127.0.0.1:' + addr.port;
    configureDefaultDownloadRequest(async (url, init) => {
      if (url !== fixture.base + '/' + file) throw new Error('Unexpected download URL');
      return { response: await fetch(url, { ...init, redirect: 'error' }) };
    });
    const result = await hotUpdate('codex', { manifest });
    expect(result).toMatchObject({ applied: true, changed: true, version: to });
    expect(getReadyBinaryPath('codex')).toBe(result.path);
    expect(await getInstallState('codex')).toMatchObject({ installedVersion: to, binaryPath: result.path });
    expect(await probeBinaryVersion(result.path!)).toBe(to);
    expect(await hotUpdate('codex', { manifest })).toMatchObject({ changed: false, version: to });
    expect(requests).toBe(1);
    expect(ready).toHaveBeenCalledOnce();
    await cleanupObsoleteVersions('codex', result.path!);
    expect(await probeBinaryVersion(initial)).toBe(from);
  } finally {
    unsubscribe();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 180_000);
