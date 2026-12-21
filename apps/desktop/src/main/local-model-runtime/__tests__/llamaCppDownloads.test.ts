import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  allowedDownloadUrl,
  downloadLlamaCppAsset as transferAsset,
  isCompatibleCudaVersion,
  llamaCppPlatform,
  pickLlamaCppRelease,
  resolveLlamaCppRelease,
  selectGgufShards,
  resolveHfRepository as resolveRepository,
} from '../llamaCppDownloads.js';
import { validLlamaCppFile, validLlamaCppRepo } from '../../../shared/llamaCpp.js';

import { createDownloader } from '../../downloader/service.js';
import { createLlamaCppService } from '../llamaCppService.js';
import { windowsTarBin } from '../windowsTarBin.js';

vi.mock('../../maker-host/model-context-limit-store.js', () => ({ readModelContextLimits: () => ({}) }));
vi.mock('../managedLlamaCppProvider.js', () => ({ assertManagedLlamaCppProvider: vi.fn() }));

// 复用 Cindy v0.1.198 原测。元数据与分片均走注入的请求，不能由系统代理或全局 fetch 兜底。
const ports = { fetch: vi.fn<typeof fetch>(), transfer: createDownloader() };
function downloadLlamaCppAsset(...args: [Parameters<typeof transferAsset>[0], string, 'hf' | 'github', AbortSignal,
  Parameters<typeof transferAsset>[4], boolean?, Parameters<typeof transferAsset>[6]?]) {
  const [asset, file, source, signal, progress, resume, events] = args;
  return transferAsset(asset, file, source, signal, progress, resume, events, ports);
}

const fsMocks = vi.hoisted(() => ({ stat: vi.fn() }));
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  stat: fsMocks.stat,
}));
beforeEach(async () => {
  ports.fetch.mockReset().mockRejectedValue(new Error('未配置 llama.cpp 模拟请求'));
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  fsMocks.stat.mockImplementation(fs.stat);
});

const bytes = Buffer.from('GGUF resumed download');
const asset = {
  url: 'https://huggingface.co/owner/repo/resolve/main/model.gguf',
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
const noRetry = { retry: { maxAttempts: 1 } };
async function tempDir() {
  return mkdtemp(path.join(os.tmpdir(), 'cindy-llamacpp-download-'));
}
function stallingAfterPrefix(signal: AbortSignal) {
  return new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(bytes.subarray(0, 5)));
        signal.addEventListener('abort', () => c.error(signal.reason), { once: true });
      },
    }),
    { headers: { 'content-length': String(bytes.length), 'accept-ranges': 'bytes' } },
  );
}
function rangeResponse(start: number) {
  return new Response(bytes.subarray(5), {
    status: 206,
    headers: { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` },
  });
}
async function pausedAfterPrefix(dest: string) {
  ports.fetch.mockImplementation(async (_url, init) => stallingAfterPrefix(init!.signal!));
  const controller = new AbortController();
  const running = downloadLlamaCppAsset(asset, dest, 'hf', controller.signal, () => {}, true);
  const settled = running.catch((error) => error);
  await vi.waitFor(async () =>
    expect(await readFile(`${dest}.part`)).toEqual(bytes.subarray(0, 5)),
  );
  controller.abort('DOWNLOAD_PAUSED');
  expect((await settled).name).toBe('AbortError');
}

describe('managed llama.cpp downloads', () => {
  it.each([true, false])(
    'pauses, keeps the prefix and continues from it (server honors Range: %s)',
    async (honorsRange) => {
      const dir = await tempDir();
      const dest = path.join(dir, 'model.gguf');
      try {
        await pausedAfterPrefix(dest);
        expect((await readdir(dir)).sort()).toEqual(['model.gguf.meta.json', 'model.gguf.part']);
        const seen: number[] = [];
        ports.fetch.mockClear().mockImplementation(async (_url, init) => {
          expect(new Headers(init?.headers).get('Range')).toBe('bytes=5-');
          return honorsRange
            ? rangeResponse(5)
            : new Response(bytes);
        });
        await downloadLlamaCppAsset(
          asset,
          dest,
          'hf',
          new AbortController().signal,
          (n) => seen.push(n),
          true,
        );
        expect(ports.fetch).toHaveBeenCalledOnce();
        expect(seen[0]).toBe(honorsRange ? 5 : 0);
        expect(await readFile(dest)).toEqual(bytes);
        expect(await readdir(dir)).toEqual(['model.gguf']);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
  it('removes partial bytes on cancel and when the server returns the wrong range', async () => {
    const dir = await tempDir();
    const dest = path.join(dir, 'model.gguf');
    try {
      ports.fetch.mockImplementation(async (_url, init) => stallingAfterPrefix(init!.signal!));
      const controller = new AbortController();
      const running = downloadLlamaCppAsset(asset, dest, 'hf', controller.signal, () => {}, true);
      const settled = running.catch((error) => error);
      await vi.waitFor(async () => expect(await readFile(`${dest}.part`)).toHaveLength(5));
      controller.abort();
      expect((await settled).name).toBe('AbortError');
      expect(await readdir(dir)).toEqual([]);

      await pausedAfterPrefix(dest);
      ports.fetch.mockImplementation(async () => rangeResponse(0));
      await expect(
        downloadLlamaCppAsset(
          asset,
          dest,
          'hf',
          new AbortController().signal,
          () => {},
          true,
          noRetry,
        ),
      ).rejects.toThrow('DOWNLOAD_FAILED');
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it.each(['EACCES', 'EPERM', 'EIO'])(
    'retains a paused prefix when stat fails with %s',
    async (code) => {
      const dir = await tempDir();
      const dest = path.join(dir, 'model.gguf');
      try {
        await writeFile(`${dest}.part`, bytes.subarray(0, 5));
        fsMocks.stat.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
        await expect(
          downloadLlamaCppAsset(asset, dest, 'hf', new AbortController().signal, () => {}, true),
        ).rejects.toThrow('DOWNLOAD_RESUME_READ_FAILED');
        expect(ports.fetch).not.toHaveBeenCalled();
        expect(await readFile(`${dest}.part`)).toEqual(bytes.subarray(0, 5));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
  it.each(['ENOSPC', 'EDQUOT'])('fails and frees the partial file when the disk fills up while resuming (%s)', async code => {
    const dir = await tempDir();
    const dest = path.join(dir, 'model.gguf');
    try {
      await pausedAfterPrefix(dest);
      const nodeFs = await import('node:fs');
      const open = nodeFs.default.promises.open;
      const diskFull = Object.assign(new Error('no space left'), { code });
      vi.spyOn(nodeFs.default.promises, 'open').mockImplementation(async (...args) => {
        const handle = await open(...(args as Parameters<typeof open>));
        handle.writeFile = vi.fn(async () => Promise.reject(diskFull)) as never;
        return handle;
      });
      ports.fetch.mockImplementation(async () => rangeResponse(5));
      await expect(
        downloadLlamaCppAsset(
          asset,
          dest,
          'hf',
          new AbortController().signal,
          () => {},
          true,
          noRetry,
        ),
      ).rejects.toThrow('DOWNLOAD_FAILED');
      expect(await readdir(dir)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'retains a paused prefix that cannot be read back for verification',
    async () => {
      const dir = await tempDir();
      const dest = path.join(dir, 'model.gguf');
      try {
        await pausedAfterPrefix(dest);
        await chmod(`${dest}.part`, 0o200);
        ports.fetch.mockImplementation(async () => rangeResponse(5));
        await expect(
          downloadLlamaCppAsset(
            asset,
            dest,
            'hf',
            new AbortController().signal,
            () => {},
            true,
            noRetry,
          ),
        ).rejects.toThrow('DOWNLOAD_RESUME_READ_FAILED');
        await chmod(`${dest}.part`, 0o600);
        expect(await readFile(`${dest}.part`)).toEqual(bytes.subarray(0, 5));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
  it('rejects paths, shell arguments, untrusted hosts and credential-bearing URLs', () => {
    for (const file of [
      'MMPROJ-F16.gguf',
      'sub/mtp-model.gguf',
      'DFlash_model.gguf',
      'mmproj.gguf',
    ])
      expect(validLlamaCppFile(file)).toBe(false);
    for (const repo of ['../model', 'owner/../../foo', 'https://huggingface.co/a/b', '-hf a/b'])
      expect(validLlamaCppRepo(repo)).toBe(false);
    for (const file of ['../model.gguf', '/tmp/a.gguf', 'x\\a.gguf', 'a\n.gguf', 'mmproj-F16.gguf'])
      expect(validLlamaCppFile(file)).toBe(false);
    expect(validLlamaCppRepo('Qwen/Qwen3-GGUF')).toBe(true);
    expect(validLlamaCppFile('Q4/model-00001-of-00002.gguf')).toBe(true);
    for (const url of [
      'http://huggingface.co/a',
      'https://huggingface.co.evil.test/a',
      'https://user:pass@huggingface.co/a',
      'https://127.0.0.1/a',
    ])
      expect(allowedDownloadUrl(url, 'hf')).toBe(false);
    expect(
      allowedDownloadUrl(
        'https://github.com/evil/llama.cpp/releases/download/b1/llama-bin.zip',
        'github',
      ),
    ).toBe(false);
  });
  it('selects a platform build with a published checksum, skipping metadata-only releases', () => {
    const releases = [
      { tag_name: 'v0.5.0', assets: [] },
      {
        tag_name: 'b11177',
        assets: ['macos-arm64.tar.gz', 'win-cpu-x64.zip'].map((suffix) => ({
          name: `llama-b11177-bin-${suffix}`,
          browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/b11177/llama-b11177-bin-${suffix}`,
          digest: `sha256:${'a'.repeat(64)}`,
          size: 10,
        })),
      },
    ];
    expect(pickLlamaCppRelease(releases, 'darwin', 'arm64').version).toBe('b11177');
    expect(pickLlamaCppRelease(releases, 'win32', 'x64').name).toContain('win-cpu');
    expect(() => pickLlamaCppRelease(releases, 'linux', 's390x')).toThrow('UNSUPPORTED');
    releases[1]!.assets[0]!.digest = '';
    expect(() => pickLlamaCppRelease(releases, 'darwin', 'arm64')).toThrow('RELEASE_UNAVAILABLE');
  });
  it('allows cudart companion URLs on ggml-org/llama.cpp while rejecting traversal and non-llama names', () => {
    expect(
      allowedDownloadUrl(
        'https://github.com/ggml-org/llama.cpp/releases/download/b13171/cudart-llama-bin-win-cuda-13.5-arm64.zip',
        'github',
      ),
    ).toBe(true);
    expect(
      allowedDownloadUrl(
        'https://github.com/ggml-org/llama.cpp/releases/download/b13171/cudart-llama-b13171-bin-win-cuda-13.5-arm64.zip',
        'github',
      ),
    ).toBe(true);
    expect(
      allowedDownloadUrl(
        'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-..zip',
        'github',
      ),
    ).toBe(false);
    expect(
      allowedDownloadUrl(
        'https://github.com/ggml-org/llama.cpp/releases/download/b13171/other-bin.zip',
        'github',
      ),
    ).toBe(false);
  });
  it('checks CUDA driver compatibility across major and minor versions', () => {
    expect(isCompatibleCudaVersion({ major: 13, minor: 4 }, { major: 13, minor: 5 })).toBe(true);
    expect(isCompatibleCudaVersion({ major: 13, minor: 5 }, { major: 13, minor: 5 })).toBe(true);
    expect(isCompatibleCudaVersion({ major: 13, minor: 4 }, { major: 12, minor: 4 })).toBe(true);
    expect(isCompatibleCudaVersion({ major: 12, minor: 0 }, { major: 12, minor: 4 })).toBe(true);
    expect(isCompatibleCudaVersion({ major: 12, minor: 6 }, { major: 13, minor: 5 })).toBe(false);
    expect(isCompatibleCudaVersion({ major: 10, minor: 1 }, { major: 10, minor: 2 })).toBe(false);
    expect(isCompatibleCudaVersion({ major: 0, minor: 0 }, { major: 13, minor: 5 })).toBe(false);
  });
  it('selects Windows ARM64 CUDA with cudart, falls back to Vulkan then CPU, and keeps other targets unchanged', () => {
    const githubAsset = (tag: string, name: string, size: number) => ({
      name,
      browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${name}`,
      digest: `sha256:${'b'.repeat(64)}`,
      size,
    });
    const fullRelease = (tag: string) => ({
      tag_name: tag,
      assets: [
        githubAsset(tag, `llama-${tag}-bin-win-cuda-13.5-arm64.zip`, 223_212_747),
        githubAsset(tag, 'cudart-llama-bin-win-cuda-13.5-arm64.zip', 278_821_062),
        githubAsset(tag, `llama-${tag}-bin-win-vulkan-arm64.zip`, 26_506_542),
        githubAsset(tag, `llama-${tag}-bin-win-cpu-arm64.zip`, 13_681_975),
        githubAsset(tag, `llama-${tag}-bin-win-cuda-13.5-x64.zip`, 236_039_904),
        githubAsset(tag, 'cudart-llama-bin-win-cuda-13.5-x64.zip', 426_314_199),
        githubAsset(tag, `llama-${tag}-bin-win-vulkan-x64.zip`, 39_010_051),
        githubAsset(tag, `llama-${tag}-bin-win-cpu-x64.zip`, 25_741_203),
      ],
    });
    const cudaPick = pickLlamaCppRelease([fullRelease('b13171')], 'win32', 'arm64', {
      cuda: { major: 13, minor: 4 },
      vulkan: true,
    });
    expect(cudaPick).toMatchObject({
      version: 'b13171',
      name: 'llama-b13171-bin-win-cuda-13.5-arm64.zip',
      backend: 'cuda',
      companions: [
        expect.objectContaining({
          name: 'cudart-llama-bin-win-cuda-13.5-arm64.zip',
          size: 278_821_062,
        }),
      ],
    });

    const olderDriverPick = pickLlamaCppRelease([fullRelease('b13171')], 'win32', 'arm64', {
      cuda: { major: 12, minor: 6 },
      vulkan: true,
    });
    expect(olderDriverPick).toMatchObject({
      version: 'b13171',
      name: 'llama-b13171-bin-win-vulkan-arm64.zip',
      backend: 'vulkan',
    });
    expect(olderDriverPick.companions).toBeUndefined();

    const missingCudartRelease = {
      tag_name: 'b13171',
      assets: [
        githubAsset('b13171', 'llama-b13171-bin-win-cuda-13.5-arm64.zip', 223_212_747),
        githubAsset('b13171', 'llama-b13171-bin-win-vulkan-arm64.zip', 26_506_542),
        githubAsset('b13171', 'llama-b13171-bin-win-cpu-arm64.zip', 13_681_975),
      ],
    };
    expect(
      pickLlamaCppRelease([missingCudartRelease], 'win32', 'arm64', {
        cuda: { major: 13, minor: 4 },
        vulkan: true,
      }),
    ).toMatchObject({ name: 'llama-b13171-bin-win-vulkan-arm64.zip', backend: 'vulkan' });

    expect(
      pickLlamaCppRelease([fullRelease('b13171')], 'win32', 'arm64', {
        cuda: null,
        vulkan: true,
      }),
    ).toMatchObject({ name: 'llama-b13171-bin-win-vulkan-arm64.zip', backend: 'vulkan' });

    expect(
      pickLlamaCppRelease([fullRelease('b13171')], 'win32', 'arm64', {
        cuda: null,
        vulkan: false,
      }),
    ).toMatchObject({ name: 'llama-b13171-bin-win-cpu-arm64.zip', backend: 'cpu' });

    const partialNewest = {
      tag_name: 'b13172',
      assets: [githubAsset('b13172', 'llama-b13172-bin-win-cpu-arm64.zip', 13_681_975)],
    };
    expect(
      pickLlamaCppRelease([partialNewest, fullRelease('b13171')], 'win32', 'arm64', {
        cuda: { major: 13, minor: 4 },
        vulkan: true,
      }),
    ).toMatchObject({
      version: 'b13171',
      name: 'llama-b13171-bin-win-cuda-13.5-arm64.zip',
      backend: 'cuda',
    });

    expect(
      pickLlamaCppRelease([partialNewest], 'win32', 'arm64', {
        cuda: { major: 13, minor: 4 },
        vulkan: true,
      }),
    ).toMatchObject({
      version: 'b13172',
      name: 'llama-b13172-bin-win-cpu-arm64.zip',
      backend: 'cpu',
    });

    const multiCuda = {
      tag_name: 'b13175',
      assets: [
        githubAsset('b13175', 'llama-b13175-bin-win-cuda-12.4-arm64.zip', 200_000_000),
        githubAsset('b13175', 'cudart-llama-bin-win-cuda-12.4-arm64.zip', 250_000_000),
        githubAsset('b13175', 'llama-b13175-bin-win-cuda-13.5-arm64.zip', 223_212_747),
        githubAsset('b13175', 'cudart-llama-bin-win-cuda-13.5-arm64.zip', 278_821_062),
      ],
    };
    expect(
      pickLlamaCppRelease([multiCuda], 'win32', 'arm64', {
        cuda: { major: 13, minor: 4 },
        vulkan: true,
      }).name,
    ).toBe('llama-b13175-bin-win-cuda-13.5-arm64.zip');
    expect(
      pickLlamaCppRelease([multiCuda], 'win32', 'arm64', {
        cuda: { major: 12, minor: 6 },
        vulkan: true,
      }).name,
    ).toBe('llama-b13175-bin-win-cuda-12.4-arm64.zip');

    expect(
      pickLlamaCppRelease([fullRelease('b13171')], 'win32', 'x64', {
        cuda: { major: 13, minor: 4 },
        vulkan: true,
      }).name,
    ).toBe('llama-b13171-bin-win-cpu-x64.zip');
  });
  it('resolves Windows ARM64 GPU releases via probeAcceleration and falls back to CPU on probe failure', async () => {
    const payload = [
      {
        tag_name: 'b13171',
        assets: [
          {
            name: 'llama-b13171-bin-win-cuda-13.5-arm64.zip',
            browser_download_url:
              'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cuda-13.5-arm64.zip',
            digest: `sha256:${'c'.repeat(64)}`,
            size: 200,
          },
          {
            name: 'cudart-llama-bin-win-cuda-13.5-arm64.zip',
            browser_download_url:
              'https://github.com/ggml-org/llama.cpp/releases/download/b13171/cudart-llama-bin-win-cuda-13.5-arm64.zip',
            digest: `sha256:${'d'.repeat(64)}`,
            size: 300,
          },
          {
            name: 'llama-b13171-bin-win-cpu-arm64.zip',
            browser_download_url:
              'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cpu-arm64.zip',
            digest: `sha256:${'e'.repeat(64)}`,
            size: 100,
          },
          {
            name: 'llama-b13171-bin-win-cpu-x64.zip',
            browser_download_url:
              'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cpu-x64.zip',
            digest: `sha256:${'f'.repeat(64)}`,
            size: 120,
          },
        ],
      },
    ];
    const fetchMock = vi.fn(async () => Response.json(payload));
    const probeOk = vi.fn(async () => ({ cuda: { major: 13, minor: 4 }, vulkan: true }));
    const resolved = await resolveLlamaCppRelease(
      new AbortController().signal,
      { ...ports, fetch: fetchMock, probeAcceleration: probeOk },
      { platform: 'win32', arch: 'arm64' },
    );
    expect(probeOk).toHaveBeenCalledOnce();
    expect(resolved.name).toBe('llama-b13171-bin-win-cuda-13.5-arm64.zip');
    expect(resolved.companions?.[0]?.name).toBe('cudart-llama-bin-win-cuda-13.5-arm64.zip');

    const probeFail = vi.fn(async () => {
      throw new Error('probe failed');
    });
    const fallback = await resolveLlamaCppRelease(
      new AbortController().signal,
      { ...ports, fetch: fetchMock, probeAcceleration: probeFail },
      { platform: 'win32', arch: 'arm64' },
    );
    expect(fallback.name).toBe('llama-b13171-bin-win-cpu-arm64.zip');
    expect(fallback.backend).toBe('cpu');

    const probeUnused = vi.fn(async () => ({ cuda: { major: 13, minor: 4 }, vulkan: true }));
    const x64 = await resolveLlamaCppRelease(
      new AbortController().signal,
      { ...ports, fetch: fetchMock, probeAcceleration: probeUnused },
      { platform: 'win32', arch: 'x64' },
    );
    expect(probeUnused).not.toHaveBeenCalled();
    expect(x64.name).toBe('llama-b13171-bin-win-cpu-x64.zip');
  });
  it('安装只发布已校验的模拟归档，重建服务后直接复用，不重新获取发布信息', async () => {
    const dir = await tempDir();
    try {
      const win = process.platform === 'win32';
      const binary = win ? 'llama-server.exe' : 'llama-server';
      const archive = path.join(dir, 'fixture.tar');
      await writeFile(path.join(dir, binary), 'fixture only');
      execFileSync(win ? windowsTarBin() : '/usr/bin/tar', ['-cf', archive, '-C', dir, binary]);
      const content = await readFile(archive);
      const name = `llama-b123-bin-${llamaCppPlatform(process.platform, process.arch)}`;
      const url = `https://github.com/ggml-org/llama.cpp/releases/download/b123/${name}`;
      const release = { tag_name: 'b123', assets: [{
        name, browser_download_url: url, size: content.length,
        digest: 'sha256:' + createHash('sha256').update(content).digest('hex'),
      }] };
      ports.fetch.mockResolvedValueOnce(Response.json([release])).mockResolvedValueOnce(new Response(content));
      const local = { ...ports, probeAcceleration: async () => ({ cuda: null, vulkan: false }) };
      await createLlamaCppService(dir).install(local);
      const restored = createLlamaCppService(dir);
      await restored.install(local);
      expect(await restored.snapshot()).toMatchObject({ installed: true, version: 'b123', running: false });
      expect(ports.fetch).toHaveBeenCalledTimes(2);
      expect(new Headers(ports.fetch.mock.calls[0]?.[1]?.headers).get('User-Agent')).toBe(`${BRAND_NAME}-Desktop`);
      expect(ports.fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ redirect: 'manual' }));
      const root = path.join(dir, 'llamacpp-runtime');
      expect((await readdir(root)).some(name => name.startsWith('install-'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['resume', 'owner-change'] as const)('真实下载服务暂停后按断点续传或撤销，重建服务只看到完整模型 (%s)', async action => {
    const dir = await tempDir();
    const service = createLlamaCppService(dir);
    const scope = new AbortController();
    const input = { repo: 'owner/repo', file: 'model.gguf' };
    const revision = 'a'.repeat(40);
    const payload = { sha: revision, siblings: [
      { rfilename: input.file, lfs: { size: bytes.length, sha256: asset.sha256 } },
    ] };
    ports.fetch.mockResolvedValueOnce(Response.json(payload))
      .mockImplementationOnce(async (_url, init) => stallingAfterPrefix(init!.signal!))
      .mockImplementationOnce(async () => rangeResponse(5));
    const root = path.join(dir, 'llamacpp-runtime');
    const running = service.download(input, ports, undefined, scope.signal);
    const settled = running.catch(error => error);
    try {
      await vi.waitFor(async () => {
        const { models, operation } = await service.snapshot();
        expect(models).toEqual([]);
        expect(operation?.download?.phase).toBe('downloading');
        // 进度上报有节流，写入断点以文件本身为准。
        const staging = (await readdir(root)).find(name => name.startsWith('model-download-'));
        if (!staging) throw new Error('分片尚未开始写入');
        expect(await readFile(path.join(root, staging, input.file + '.part'))).toEqual(bytes.subarray(0, 5));
      });
      service.pause();
      expect((await service.snapshot()).operation?.download).toMatchObject({ phase: 'paused', speedBps: 0 });
      if (action === 'owner-change') {
        scope.abort();
        expect(await settled).toMatchObject({ name: 'AbortError' });
        expect(ports.fetch).toHaveBeenCalledTimes(2);
      } else {
        service.resume();
        await running;
        const [url, options] = ports.fetch.mock.calls[2]!;
        expect(url).toBe(`https://huggingface.co/owner/repo/resolve/${revision}/model.gguf`);
        expect(new Headers(options?.headers).get('Range')).toBe('bytes=5-');
      }
      const snapshot = await createLlamaCppService(dir).snapshot();
      expect(snapshot.operation).toBeUndefined();
      expect(snapshot.models).toHaveLength(action === 'resume' ? 1 : 0);
      expect((await readdir(root)).some(name => name.startsWith('model-download-'))).toBe(false);
      if (action === 'resume') {
        const model = snapshot.models[0]!;
        expect(await readFile(path.join(root, 'models', model.id, input.file))).toEqual(bytes);
      }
    } finally {
      service.cancel();
      await settled;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('downloads every shard and rejects an incomplete set before downloading anything', () => {
    const files = [1, 2].map((n) => ({
      name: `Q4/model-0000${n}-of-00002.gguf`,
      size: 10,
      sha256: 'a'.repeat(64),
    }));
    expect(selectGgufShards(files, files[1]!.name)).toEqual(files);
    expect(() => selectGgufShards(files.slice(0, 1), files[0]!.name)).toThrow('MODEL_INCOMPLETE');
  });
  it('pins downloads to the repository revision and only exposes hashed GGUF weights', async () => {
    ports.fetch.mockResolvedValue(
      Response.json({
        sha: 'b'.repeat(40),
        siblings: [
          { rfilename: 'a.gguf', lfs: { size: 4, sha256: 'a'.repeat(64) } },
          { rfilename: 'unsafe.gguf' },
          { rfilename: '../bad.gguf', lfs: { size: 4, sha256: 'a'.repeat(64) } },
        ],
      }),
    );
    const result = await resolveRepository('owner/repo', new AbortController().signal, ports);
    expect(result.revision).toBe('b'.repeat(40));
    expect(result.files.map((f) => f.name)).toEqual(['a.gguf']);
  });
  it('only promotes verified bytes and keeps redirects on the allowed hosts', async () => {
    const dir = await tempDir();
    const fetchMock = ports.fetch.mockImplementation(async () => new Response(bytes));
    try {
      const dest = path.join(dir, 'model.gguf');
      await downloadLlamaCppAsset(asset, dest, 'hf', new AbortController().signal, () => {});
      expect(await readFile(dest)).toEqual(bytes);
      await expect(
        downloadLlamaCppAsset(
          { ...asset, sha256: 'a'.repeat(64) },
          path.join(dir, 'bad.gguf'),
          'hf',
          new AbortController().signal,
          () => {},
        ),
      ).rejects.toThrow('DOWNLOAD_CHECKSUM');
      expect(await readdir(dir)).toEqual(['model.gguf']);
      fetchMock.mockResolvedValue(
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }),
      );
      await expect(
        downloadLlamaCppAsset(
          asset,
          path.join(dir, 'redirect.gguf'),
          'hf',
          new AbortController().signal,
          () => {},
        ),
      ).rejects.toThrow('DOWNLOAD_BLOCKED');
      expect(fetchMock).toHaveBeenLastCalledWith(asset.url, expect.anything());
      expect(await readdir(dir)).toEqual(['model.gguf']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
