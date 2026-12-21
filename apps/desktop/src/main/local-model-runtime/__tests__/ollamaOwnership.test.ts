// Copyright 2026 XD Inc. Apache-2.0. OLUME 适配 makecindy/cindy v0.1.198 ollamaOwnership.test.ts。
// 仅通过合成响应验证安装、撤权和取消，真实下载、解压、模型进程和账号存储均不参与。
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { beginAppSessionBoundary } from '../../appSessionState.js';
import { onQuit } from '../../lifecycle.js';
import { MAKER_INVOKE } from '../../maker-ipc/channels.js';
import type { IpcHandler } from '../../maker-ipc/ipcHandlerRegistry.js';
import { requestResponse } from '../../downloader/http.js';
import { registerLocalModelHandlers } from '../ipc.js';
import { installOfficialSidecar } from '../ollamaInstall.js';
import { startOfficialOllamaApp } from '../ollamaRuntime.js';
import { createLocalModelService, type LocalModelOwnerScope } from '../service.js';

vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os') & { default: typeof import('node:os') }>();
  const homedir = () => process.env.HOME || os.homedir();
  return { ...os, homedir, default: { ...os.default, homedir } };
});
vi.mock('../../downloader/http.js', () => ({ requestResponse: vi.fn() }));
vi.mock('../../lifecycle.js', () => ({ onQuit: vi.fn() }));
vi.mock('../../maker-host/active-catalog.js', () => ({ getActiveLocalModelCatalog: vi.fn() }));
vi.mock('../llamaCppIpc.js', () => ({ registerLlamaCppHandlers: vi.fn() }));
vi.mock('../managedOllamaProvider.js', () => ({
  ensureManagedOllamaProvider: async () => ({ ok: true, created: true }),
}));
vi.mock('../ollamaRuntime.js', () => ({
  probeOllamaStatus: async () => ({ runtime: 'ollama', kind: 'absent', appInstalled: false }),
  startOfficialOllamaApp: vi.fn(async () => ({ runtime: 'ollama', kind: 'ready', appInstalled: true })),
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ollama-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
});
afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

it('cancelling a synthetic reinstall preserves the published version and its archive', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ollama-reinstall-'));
  const root = path.join(dir, 'ollama-runtime');
  const previous = path.join(root, 'v1.1.1', 'ollama');
  const archive = path.join(root, 'downloads', 'fixture.tgz');
  const controller = new AbortController();
  try {
    for (const file of [previous, archive]) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, 'keep');
    }
    await writeFile(path.join(root, 'current.json'), JSON.stringify({ version: '1.1.1', binary: previous }));
    await expect(installOfficialSidecar(dir, {
      platform: 'darwin', arch: 'arm64', signal: controller.signal,
      resolve: async () => ({ version: '1.1.1', assetName: 'fixture.tgz', sha256: 'ab'.repeat(32), sizeBytes: 12, url: 'https://fixture.invalid' }),
      download: async () => { controller.abort(); },
      extract: async () => { throw new Error('unexpected extraction'); },
    })).rejects.toThrow('aborted');
    for (const file of [previous, archive]) expect.soft(await readFile(file, 'utf8').catch(() => null)).toBe('keep');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('fences the shared downloader and late extraction before publishing a runtime', async () => {
  const bytes = Buffer.from('synthetic archive');
  const asset = {
    version: '1.1.1', assetName: 'ollama-darwin.tgz', sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    url: 'https://github.com/ollama/ollama/releases/download/v1.1.1/ollama-darwin.tgz',
  };
  const manifest = path.join(home, 'ollama-runtime', 'current.json');
  for (const revoked of ['download', 'extraction', 'never']) {
    let active = true;
    let extracted = false;
    const task = installOfficialSidecar(home, {
      platform: 'darwin', arch: 'arm64', resolve: async () => asset,
      check: () => { if (!active) throw new Error('revoked'); },
      request: async () => {
        if (revoked === 'download') active = false;
        return { response: new Response(bytes, { headers: { 'content-length': String(bytes.length) } }) };
      },
      extract: async (source, dest) => {
        expect(await readFile(source)).toEqual(bytes);
        extracted = true;
        await mkdir(dest);
        const file = path.join(dest, 'ollama');
        await writeFile(file, 'fixture');
        if (revoked === 'extraction') active = false;
        return file;
      },
    });
    if (revoked === 'never') {
      const result = await task;
      expect(JSON.parse(await readFile(manifest, 'utf8')).binary).toEqual(result.binary);
      expect(await readFile(result.binary, 'utf8')).toBe('fixture');
    } else {
      await expect(task).rejects.toThrow('revoked');
      expect(extracted).toBe(revoked === 'extraction');
      await expect(readFile(manifest)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }
});

function fixture() {
  const event = {};
  const handlers = new Map<string, IpcHandler>();
  const owner: LocalModelOwnerScope = { dataOwnerId: 'first', generation: 1 };
  const bytes = Buffer.from('local fixture');
  const url = 'https://github.com/ollama/ollama/releases/download/v1.1.1/ollama-darwin.tgz';
  const lookup = vi.fn(async () => Response.json({
    tag_name: 'v1.1.1',
    assets: [{
      name: 'ollama-darwin.tgz', browser_download_url: url,
      size: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    }],
  }));
  const extract = vi.fn(async (source: string, dest: string) => {
    expect(await readFile(source)).toEqual(bytes);
    await mkdir(dest);
    const file = path.join(dest, 'ollama');
    await writeFile(file, 'fixture');
    return file;
  });
  const progress = vi.fn();
  const changed = vi.fn();
  const service = createLocalModelService({
    userDataDir: home, platform: 'darwin', arch: 'arm64',
    installTransport: () => ({ fetchImpl: lookup, extract }),
    fetchImpl: async () => Response.json({ models: [] }),
    onInstallProgress: progress,
  });
  registerLocalModelHandlers({ handle(key, fn) { handlers.set(key, fn); } }, {
    service, currentOwnerSession: () => owner,
    assertTrustedSender: caller => { if (caller !== event) throw new Error('untrusted'); },
    refreshCatalog: async () => {}, broadcastChanged: changed,
    broadcastStatus: vi.fn(), broadcastPullProgress: vi.fn(), broadcastInstallProgress: progress,
  });
  const install = async (consent = true, source = event) =>
    handlers.get(MAKER_INVOKE.LOCAL_MODEL_INSTALL)!(source, { consent });
  const abort = async () => handlers.get(MAKER_INVOKE.LOCAL_MODEL_INSTALL_ABORT)!(event);
  return { bytes, owner, install, abort, lookup, extract, progress, changed, url };
}

it('桌面安装只接受受信任且已同意的请求，使用已注册的请求适配器并在写入后通知', async () => {
  const f = fixture();
  await expect(f.install(true, {})).rejects.toThrow('untrusted');
  await expect(f.install(false)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  f.owner.dataOwnerId = null;
  await expect(f.install()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  expect(f.lookup).not.toHaveBeenCalled();
  f.owner.dataOwnerId = 'first';
  vi.mocked(requestResponse).mockResolvedValueOnce(new Response(f.bytes));
  await expect(f.install()).resolves.toMatchObject({ ok: true, status: { kind: 'ready' } });
  expect(requestResponse).toHaveBeenCalledWith(f.url, expect.objectContaining({ redirect: 'manual' }));
  expect(f.extract).toHaveBeenCalledOnce();
  expect(startOfficialOllamaApp).toHaveBeenCalledOnce();
  expect(f.progress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'success' }));
  expect(f.changed).toHaveBeenCalledOnce();
});

it.each(['caller', 'owner', 'quit'])('安装未完成时校验取消请求和进程交接 %s', async reason => {
  const f = fixture();
  const entered = Promise.withResolvers<void>();
  vi.mocked(requestResponse).mockImplementationOnce((_url, init) => new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    entered.resolve();
  }));
  const pending = f.install().catch(error => error);
  await Promise.race([entered.promise, pending.then(error => { throw error; })]);
  if (reason === 'caller') {
    const competing = fixture();
    await expect(competing.install()).rejects.toMatchObject({ code: 'SESSION_RUNNING' });
    expect(competing.lookup).not.toHaveBeenCalled();
  }
  f.owner.generation++;
  await expect(f.abort()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  await expect(f.install()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  expect(f.lookup).toHaveBeenCalledOnce();
  if (reason === 'caller') {
    f.owner.generation--;
    await expect(f.abort()).resolves.toEqual({ ok: true });
    expect(await pending).toMatchObject({ stopped: 'cancel' });
  } else {
    if (reason === 'owner') {
      const release = beginAppSessionBoundary();
      release();
    } else {
      const shutdown = vi.mocked(onQuit).mock.calls.find(([key]) => key === 'ollama-model-writes')![1];
      await shutdown();
    }
    expect(await pending).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(f.progress).not.toHaveBeenCalledWith(expect.objectContaining({ done: true }));
  }
  expect(f.extract).not.toHaveBeenCalled();
  expect(startOfficialOllamaApp).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
  expect(await readdir(path.join(home, 'ollama-runtime'))).toEqual([]);
});
