import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { BRAND_NAME } from '@cindy/maker-shared/branding';

import { extractOfficialArchive, installOfficialSidecar, resolveLinuxTarBin } from '../ollamaInstall.js';
import { startOfficialOllamaApp } from '../ollamaRuntime.js';
import { findInstalledSidecarBinary, spawnManagedSidecar, stopManagedSidecar } from '../ollamaSidecar.js';

describe('extractOfficialArchive Linux .tar.zst integration', () => {
  it.skipIf(process.platform === 'win32')(
    'extracts a real Linux .tar.zst archive via built-in zstd and marks bin/ollama executable',
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'ollama-zst-'));
      try {
        const srcDir = path.join(root, 'src');
        await mkdir(path.join(srcDir, 'bin'), { recursive: true });
        await writeFile(path.join(srcDir, 'bin', 'ollama'), '#!/bin/sh\necho ollama\n', 'utf8');
        const tarPath = path.join(root, 'ollama.tar');
        const tarBin = process.platform === 'linux' ? await resolveLinuxTarBin() : '/usr/bin/tar';
        execFileSync(tarBin, ['-cf', tarPath, '-C', srcDir, 'bin/ollama']);
        const archivePath = path.join(root, 'ollama-linux-arm64.tar.zst');
        await writeFile(archivePath, zstdCompressSync(await readFile(tarPath)));

        const destDir = path.join(root, 'dest');
        const binary = await extractOfficialArchive(archivePath, destDir, 'linux');
        expect(binary).toBe(path.join(destDir, 'bin', 'ollama'));
        expect((await stat(binary)).mode & 0o111).not.toBe(0);

        const corruptPath = path.join(root, 'corrupt.tar.zst');
        await writeFile(corruptPath, Buffer.from('not-valid-zstd-data'));
        await expect(
          extractOfficialArchive(corruptPath, path.join(root, 'dest-bad'), 'linux'),
        ).rejects.toThrow();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

it.skipIf(process.platform === 'win32')('installs an offline package, retries a failed child once and reuses its loopback listener', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ollama-loopback-'));
  const exits: Promise<unknown>[] = [];
  try {
    await mkdir(path.join(root, 'bin'));
    await writeFile(path.join(root, 'bin', 'ollama'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] !== 'serve') process.exit(2);
if (!fs.existsSync(__filename + '.tried')) {
  fs.writeFileSync(__filename + '.tried', '');
  process.exit(1);
}
const server = require('node:http').createServer((req, res) => {
  if (req.url !== '/api/version') res.writeHead(404);
  res.end(JSON.stringify({ version: '0.40.19' }));
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(__filename + '.port', String(server.address().port)));
setTimeout(() => process.exit(3), 10000).unref();
`);
    const tarBin = process.platform === 'linux' ? await resolveLinuxTarBin() : '/usr/bin/tar';
    const archive = zstdCompressSync(execFileSync(tarBin, ['-cf', '-', '-C', root, 'bin/ollama']));
    const name = 'ollama-linux-amd64.tar.zst';
    const url = 'https://github.com/ollama/ollama/releases/download/v0.40.19/' + name;
    const { binary } = await installOfficialSidecar(root, {
      platform: 'linux', arch: 'x64',
      fetchImpl: async (_url, init) => {
        expect(new Headers(init?.headers).get('User-Agent')).toBe(`${BRAND_NAME}-Desktop`);
        return Response.json({ tag_name: 'v0.40.19', assets: [{
          name, browser_download_url: url, size: archive.length,
          digest: 'sha256:' + createHash('sha256').update(archive).digest('hex'),
        }] });
      },
      request: async target => {
        expect(target).toBe(url);
        return { response: new Response(new Uint8Array(archive)) };
      },
    });
    expect(findInstalledSidecarBinary(root)).toBe(binary);
    const run = () => startOfficialOllamaApp({
      platform: 'linux', userDataDir: root, appExists: () => false,
      spawnSidecar: file => {
        const child = spawnManagedSidecar(file);
        exits.push(once(child, 'exit'));
        return child;
      },
      fetchImpl: async (target, init) => {
        const port = await readFile(binary + '.port', 'utf8').catch(() => null);
        if (!port) throw new Error('ECONNREFUSED');
        return fetch('http://127.0.0.1:' + port + new URL(target).pathname, init);
      },
      startTimeoutMs: 5000,
    });
    expect((await run()).kind).toBe('ready');
    expect((await run()).kind).toBe('ready');
    expect(exits).toHaveLength(2);
  } finally {
    stopManagedSidecar();
    await Promise.allSettled(exits);
    await rm(root, { recursive: true, force: true });
  }
}, 12_000);
