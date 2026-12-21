// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 llamaCppIpc.test.ts。
// OLUME 使用现有 outbound-fetch 的派发前授权回调，并注入合成的目录、安装和模型请求。
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beginAppSessionBoundary } from '../../appSessionState.js';
import { listLlamaRepositoryFiles } from '../llamaCppIpcCore.js';
import type { LlamaCppDownloadPorts } from '../llamaCppDownloads.js';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { IpcHandler } from '../../maker-ipc/ipcHandlerRegistry.js';
import { MAKER_INVOKE } from '../../maker-ipc/channels.js';
const mocks = vi.hoisted(() => ({
  ensure: vi.fn(),
  resolve: vi.fn(),
  outboundFetch: vi.fn(),
  exists: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: mocks.outboundFetch }));
vi.mock('../../lifecycle.js', () => ({ onQuit: vi.fn() }));
vi.mock('../../maker-host/active-catalog.js', () => ({
  getActiveLocalModelCatalog: () => undefined,
  getActiveCatalog: mocks.catalog,
}));
vi.mock('../../maker-host/custom-provider-store.js', () => ({
  customProviderExists: mocks.exists,
}));
vi.mock('../managedLlamaCppProvider.js', () => ({ ensureManagedLlamaCppProvider: mocks.ensure }));
vi.mock('../llamaCppDownloads.js', async (original) => ({
  ...(await original<typeof import('../llamaCppDownloads.js')>()),
  resolveHfRepository: mocks.resolve,
}));
vi.mock('../llamaCppService.js', () => ({ getManagedLlamaCppService: vi.fn() }));
import { registerLlamaCppHandlers } from '../llamaCppIpc.js';
const actualDownloads = vi.importActual<typeof import('../llamaCppDownloads.js')>('../llamaCppDownloads.js');

function harness() {
  const handlers = new Map<string, IpcHandler>();
  let owner: { dataOwnerId: string | null; generation: number } = { dataOwnerId: 'owner-a', generation: 1 };
  const service = {
    snapshot: vi.fn().mockResolvedValue({ models: [] }),
    install: vi.fn(),
    download: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn(),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    dispose: vi.fn(),
    configure: vi.fn(),
  };
  const deps = {
    service,
    userDataDir: '/unused',
    assertTrustedSender: vi.fn(),
    refreshCatalog: vi.fn(),
    broadcastChanged: vi.fn(),
    currentOwnerSession: () => owner,
  };
  registerLlamaCppHandlers(
    {
      handle: (key, fn) => {
        handlers.set(key, fn);
      },
    },
    deps,
  );
  return {
    service,
    deps,
    invoke: (key: string, ...args: unknown[]) => handlers.get(key)!({}, ...args),
    expire: () => { owner.generation++; },
    signOut: () => { owner.dataOwnerId = null; },
    changeOwner: () => {
      owner = { dataOwnerId: 'owner-b', generation: 2 };
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.exists.mockResolvedValue(true);
  mocks.catalog.mockReturnValue({ providers: [{ id: 'cindy-local-llamacpp' }] });
});
describe('managed llama.cpp IPC boundary', () => {
  it.each([
    MAKER_INVOKE.LLAMACPP_STATUS,
    MAKER_INVOKE.LLAMACPP_DOWNLOAD,
    MAKER_INVOKE.LLAMACPP_START,
  ])('never publishes an inventory when scanning fails through %s', async (channel) => {
    const h = harness();
    h.service.snapshot.mockRejectedValueOnce(
      Object.assign(new Error('scan failed'), { code: 'EACCES' }),
    );
    await expect(h.invoke(channel, { repo: 'owner/repo', file: 'a.gguf' })).rejects.toThrow(
      'LLAMACPP_OPERATION_FAILED',
    );
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(h.deps.refreshCatalog).not.toHaveBeenCalled();
    expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
  });
  it('reconciles installed files for the current owner without repeated catalog broadcasts', async () => {
    const h = harness();
    const models = [{ id: 'model', repo: 'owner/repo', file: 'a.gguf', size: 10 }];
    h.service.snapshot.mockResolvedValue({ models });
    mocks.ensure
      .mockImplementationOnce(async (_models, active) => {
        expect(active()).toBe(true);
        return true;
      })
      .mockResolvedValue(false);
    await h.invoke(MAKER_INVOKE.LLAMACPP_STATUS);
    await h.invoke(MAKER_INVOKE.LLAMACPP_STATUS);
    expect(mocks.ensure).toHaveBeenCalledWith(models, expect.any(Function), expect.any(Array), expect.any(Function));
    expect(h.deps.broadcastChanged).toHaveBeenCalledOnce();
    expect(h.service.start).not.toHaveBeenCalled();
  });
  it('recovers a cleared catalog after persistence without a pending-refresh flag', async () => {
    const h = harness();
    mocks.ensure.mockResolvedValueOnce(true).mockResolvedValue(false);
    h.deps.refreshCatalog
      .mockImplementationOnce(async () => {
        mocks.catalog.mockReturnValue({ providers: [] });
      })
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        mocks.catalog.mockReturnValue({
          providers: [{ id: 'cindy-local-llamacpp' }, { id: 'other' }],
        });
      });
    for (let poll = 0; poll < 4; poll++) await h.invoke(MAKER_INVOKE.LLAMACPP_STATUS);
    expect(h.deps.refreshCatalog).toHaveBeenCalledTimes(3);
    expect(h.deps.broadcastChanged).toHaveBeenCalledTimes(3);
    expect(mocks.exists).toHaveBeenCalledTimes(2);
    expect(h.service.start).not.toHaveBeenCalled();
  });
  it.each(['deleted', 'owner-changed'] as const)(
    'does not repair an absent catalog for %s connection',
    async (outcome) => {
      const h = harness();
      mocks.ensure.mockResolvedValue(false);
      mocks.catalog.mockReturnValue({ providers: [] });
      mocks.exists.mockImplementationOnce(async () => {
        if (outcome === 'owner-changed') h.changeOwner();
        return outcome !== 'deleted';
      });
      const poll = h.invoke(MAKER_INVOKE.LLAMACPP_STATUS);
      if (outcome === 'owner-changed') await expect(poll).rejects.toThrow('OWNER_CHANGED');
      else await poll;
      expect(h.deps.refreshCatalog).not.toHaveBeenCalled();
      expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
    },
  );
  it('validates pause/resume controls and totals every shard for the manual picker', async () => {
    const h = harness();
    await h.invoke(MAKER_INVOKE.LLAMACPP_CANCEL, 'pause');
    await h.invoke(MAKER_INVOKE.LLAMACPP_CANCEL, 'resume');
    await h.invoke(MAKER_INVOKE.LLAMACPP_CANCEL);
    expect(h.service.pause).toHaveBeenCalledOnce();
    expect(h.service.resume).toHaveBeenCalledOnce();
    expect(h.service.cancel).toHaveBeenCalledOnce();
    await expect(h.invoke(MAKER_INVOKE.LLAMACPP_CANCEL, 'unknown')).rejects.toThrow(
      'INVALID_PARAMS',
    );
    mocks.resolve.mockResolvedValue({
      files: [1, 2].map((i) => ({
        name: `model-0000${i}-of-00002.gguf`,
        size: 10,
        sha256: 'a'.repeat(64),
      })),
    });
    expect(await h.invoke(MAKER_INVOKE.LLAMACPP_FILES, 'owner/model')).toEqual([
      { name: 'model-00001-of-00002.gguf', size: 20 },
    ]);
  });
  it('adds the provider without waiting for any runtime operation', async () => {
    const h = harness();
    mocks.ensure.mockResolvedValue(undefined);
    await h.invoke(MAKER_INVOKE.LLAMACPP_ENSURE);
    expect(mocks.ensure).toHaveBeenCalledWith(undefined, expect.any(Function), undefined, expect.any(Function));
    expect(h.service.snapshot).not.toHaveBeenCalled();
    expect(h.service.install).not.toHaveBeenCalled();
    expect(h.service.start).not.toHaveBeenCalled();
    expect(h.service.download).not.toHaveBeenCalled();
    expect(h.deps.broadcastChanged).toHaveBeenCalledOnce();
  });
  it('publishes downloaded models automatically without restarting an active server', async () => {
    const h = harness();
    mocks.ensure.mockResolvedValue(undefined);
    const models = [{ id: 'model', repo: 'owner/repo', file: 'a.gguf', size: 10 }];
    h.service.snapshot.mockResolvedValue({ models });
    await h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, { repo: 'owner/repo', file: 'a.gguf' });
    expect(mocks.ensure).toHaveBeenCalledWith(models, expect.any(Function), expect.any(Array), expect.any(Function));
    expect(h.deps.broadcastChanged).toHaveBeenCalledOnce();
    expect(h.service.start).not.toHaveBeenCalled();
  });
  it('does not publish cancelled downloads or write downloads to a switched account', async () => {
    const h = harness();
    h.service.download.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'));
    await expect(
      h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, { repo: 'owner/repo', file: 'a.gguf' }),
    ).rejects.toThrow('OPERATION_CANCELLED');
    expect(mocks.ensure).not.toHaveBeenCalled();
    h.service.download.mockImplementation(async () => h.changeOwner());
    mocks.ensure.mockImplementation(async (_models, active) => {
      if (!active()) throw new Error('OWNER_CHANGED');
    });
    await expect(
      h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, { repo: 'owner/repo', file: 'a.gguf' }),
    ).rejects.toThrow('OWNER_CHANGED');
    expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
  });
  it('reports transfer timeout through the existing visible failure path', async () => {
    const h = harness();
    h.service.download.mockRejectedValueOnce(new Error('DOWNLOAD_TIMEOUT'));
    await expect(
      h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, {
        repo: 'owner/repo',
        file: 'a.gguf',
      }),
    ).rejects.toThrow('LLAMACPP_OPERATION_FAILED');
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
  });
  it('checks sender before installing or downloading', async () => {
    const h = harness();
    h.deps.assertTrustedSender.mockImplementation(() => {
      throw new Error('untrusted');
    });
    await expect(h.invoke(MAKER_INVOKE.LLAMACPP_INSTALL)).rejects.toThrow('untrusted');
    expect(h.service.install).not.toHaveBeenCalled();
  });
  it('rejects arbitrary paths and URLs before download', async () => {
    const h = harness();
    for (const input of [
      null,
      {},
      { repo: 'https://example.test/x', file: 'a.gguf' },
      { repo: 'owner/repo', file: '../a.gguf' },
    ]) {
      await expect(h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, input)).rejects.toThrow(
        'INVALID_PARAMS',
      );
    }
    expect(h.service.download).not.toHaveBeenCalled();
  });
  it('does not write the provider to a different account after startup', async () => {
    const h = harness();
    h.service.start.mockImplementation(async () => h.changeOwner());
    mocks.ensure.mockImplementation(async (_models, active) => {
      if (!active()) throw new Error('OWNER_CHANGED');
    });
    await expect(h.invoke(MAKER_INVOKE.LLAMACPP_START)).rejects.toThrow('OWNER_CHANGED');
    expect(h.deps.refreshCatalog).not.toHaveBeenCalled();
  });
  it('refreshes the catalog after connecting and never exposes filesystem errors', async () => {
    const h = harness();
    mocks.ensure.mockResolvedValue(undefined);
    await h.invoke(MAKER_INVOKE.LLAMACPP_START);
    expect(h.deps.broadcastChanged).toHaveBeenCalledOnce();
    h.service.install.mockRejectedValue(new Error('write /private/user/secret-file failed'));
    await expect(h.invoke(MAKER_INVOKE.LLAMACPP_INSTALL)).rejects.toThrow(
      'LLAMACPP_OPERATION_FAILED',
    );
  });
  it('distinguishes cancellation from completion', async () => {
    const h = harness();
    h.service.install.mockRejectedValue(new DOMException('cancelled', 'AbortError'));
    await expect(h.invoke(MAKER_INVOKE.LLAMACPP_INSTALL)).rejects.toThrow('OPERATION_CANCELLED');
  });
});

it('supplies Desktop outboundFetch for release, metadata and GGUF requests', async () => {
  const h = harness();
  const options = { repo: 'owner/repo', file: 'test.gguf' };
  const fetchThrough = async (ports: LlamaCppDownloadPorts, path: string) => {
    expect(ports.transfer).toBeTypeOf('function');
    return ports.fetch('http://127.0.0.1/' + path);
  };
  mocks.resolve.mockImplementationOnce(async (_repo, _signal, ports) => {
    await fetchThrough(ports, 'metadata');
    return { files: [] };
  });
  h.service.install.mockImplementationOnce(ports => fetchThrough(ports, 'release'));
  h.service.download.mockImplementationOnce((_options, ports) => fetchThrough(ports, 'gguf'));
  await h.invoke(MAKER_INVOKE.LLAMACPP_FILES, options.repo);
  await h.invoke(MAKER_INVOKE.LLAMACPP_INSTALL);
  await h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, options);
  for (const [, , check] of mocks.outboundFetch.mock.calls) expect(check).toBeTypeOf('function');
  expect(mocks.outboundFetch.mock.calls.map(([url]) => url)).toEqual(
    ['metadata', 'release', 'gguf'].map(path => 'http://127.0.0.1/' + path),
  );
});

// v198 stage5LocalPreferencesCore.test.ts 的模型分支。只注入元数据响应，复用实际重定向校验和分片汇总。
it.each([true, false])('model metadata follows only the approved source and sums shards, approved=%s', async approved => {
  const { resolveHfRepository } = await actualDownloads;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'llama-metadata-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const transfer = vi.fn(async () => { throw new Error('unexpected transfer'); });
  const names = ['test-00001-of-00002.gguf', 'test-00002-of-00002.gguf'];
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 302,
    headers: { location: approved ? '/api/models/owner/moved' : 'https://example.invalid/api/models/owner/moved' } }))
    .mockResolvedValueOnce(Response.json({ sha: 'a'.repeat(40), siblings: names.map((rfilename, i) =>
      ({ rfilename, lfs: { size: i + 2, sha256: 'a'.repeat(64) } })) }));
  const result = listLlamaRepositoryFiles('owner/model', (repo, signal) => resolveHfRepository(repo, signal, { fetch, transfer }), () => {});
  if (approved) await expect(result).resolves.toEqual([{ name: names[0], size: 5 }]);
  else await expect(result).rejects.toThrow('DOWNLOAD_BLOCKED');
  expect(fetch).toHaveBeenCalledTimes(approved ? 2 : 1);
  expect(transfer).not.toHaveBeenCalled();
  expect(await readdir(dir)).toEqual([]);
});

// 第十六批（unit）。原测只覆盖下载完成后换号，未覆盖代理解析、写入前和目录刷新期间的撤权。
it('请求返回后撤销本次下载授权，不允许继续派发', async () => {
  const h = harness();
  let retained!: LlamaCppDownloadPorts;
  h.service.install.mockImplementationOnce((ports: LlamaCppDownloadPorts) => { retained = ports; });
  await h.invoke(MAKER_INVOKE.LLAMACPP_INSTALL);
  expect(() => retained.fetch('https://example.invalid/late')).toThrow('OWNER_CHANGED');
  expect(mocks.outboundFetch).not.toHaveBeenCalled();
});

it('在代理解析期间撤销发送端时，中止发送且不发布目录', async () => {
  const h = harness();
  const dispatch = vi.fn();
  mocks.outboundFetch.mockImplementationOnce(async (_url, _init, beforeDispatch) => {
    h.deps.assertTrustedSender.mockImplementation(() => { throw new Error('untrusted'); });
    beforeDispatch();
    dispatch();
  });
  h.service.download.mockImplementationOnce((_input, ports: LlamaCppDownloadPorts) =>
    ports.fetch('https://example.invalid/model'));
  await expect(h.invoke(MAKER_INVOKE.LLAMACPP_DOWNLOAD, { repo: 'owner/repo', file: 'a.gguf' }))
    .rejects.toThrow('OWNER_CHANGED');
  expect(dispatch).not.toHaveBeenCalled();
  expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
});

it.each(['install', 'download', 'start', 'stop'] as const)('%s 写入前账号代次改变时拒绝提交', async operation => {
  const h = harness();
  const publish = vi.fn();
  function commit(check: () => void) {
    h.expire();
    check();
    publish();
  }
  const channels = {
    install: MAKER_INVOKE.LLAMACPP_INSTALL, download: MAKER_INVOKE.LLAMACPP_DOWNLOAD,
    start: MAKER_INVOKE.LLAMACPP_START, stop: MAKER_INVOKE.LLAMACPP_STOP,
  };
  h.service[operation].mockImplementationOnce((...args) => commit(args[operation === 'download' ? 2 : 1]));
  await expect(h.invoke(channels[operation], { repo: 'owner/repo', file: 'a.gguf' })).rejects.toThrow('OWNER_CHANGED');
  expect(publish).not.toHaveBeenCalled();
  expect(mocks.ensure).not.toHaveBeenCalled();
  expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
});

it('账号切换立即中止仓库查询，切换完成也不接受旧请求结果', async () => {
  const h = harness();
  const received = Promise.withResolvers<AbortSignal>();
  const result = Promise.withResolvers<{ files: [] }>();
  mocks.resolve.mockImplementationOnce(async (_repo, signal) => {
    received.resolve(signal);
    return result.promise;
  });
  const pending = h.invoke(MAKER_INVOKE.LLAMACPP_FILES, 'owner/repo');
  const signal = await received.promise;
  expect(signal.aborted).toBe(false);
  const release = beginAppSessionBoundary();
  try {
    expect(signal.aborted).toBe(true);
  } finally {
    release();
    result.resolve({ files: [] });
  }
  await expect(pending).rejects.toThrow('OWNER_CHANGED');
});

it('目录刷新中切换账号时不广播旧模型，退出后拒绝启动', async () => {
  const h = harness();
  h.deps.refreshCatalog.mockImplementationOnce(async () => h.changeOwner());
  await expect(h.invoke(MAKER_INVOKE.LLAMACPP_ENSURE)).rejects.toThrow('OWNER_CHANGED');
  expect(h.deps.broadcastChanged).not.toHaveBeenCalled();
  h.signOut();
  await expect(h.invoke(MAKER_INVOKE.LLAMACPP_START)).rejects.toThrow('OWNER_CHANGED');
  expect(h.service.start).not.toHaveBeenCalled();
});
