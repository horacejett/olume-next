import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createIpcError, isIpcError } from '../../../shared/ipc-errors';
import { extractIpcError } from '../../../shared/ipcError';
import { probeSshCodexDaemon } from '../../maker-host/codex-remote-transport';
import { readSshCodexModelList } from '../codex-model-list';

vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn() }) }));

const source = readFileSync(resolve(__dirname, '..', 'index.ts'), 'utf8');
const start = source.indexOf('export async function ensureRemoteAgentInstalled(');
const end = source.indexOf('\n/**', start);
const js = transpileModule(source.slice(start, end).replace('export async', 'async'), {
  compilerOptions: { target: ScriptTarget.ES2022 },
}).outputText;

describe('SSH Codex managed installation admission', () => {
  it.each([false, true])('uses full-package probe (installed=%s) before caching', async (installed) => {
    const host = { getStatus: () => 'ready', exec: vi.fn() };
    const cache = new Map();
    const probe = vi.fn().mockResolvedValue({ installed, installedVersion: 'managed-version' });
    const ensure = new Function('remoteAgentInstalledCache', 'isAgentCacheHit', 'getPool',
      'probeRemoteAgent', 'throwIpcError', js + '; return ensureRemoteAgentInstalled;')(
      cache, (cached: Map<string, unknown> | undefined, kind: string) => cached?.has(kind),
      () => new Map([['builder', host]]), probe,
      (code: string) => { throw new Error(code); },
    );
    if (installed) {
      await ensure('builder', 'codex');
      await ensure('builder', 'codex');
      expect(cache.get('builder').get('codex')).toEqual({ installedVersion: 'managed-version' });
    } else {
      await expect(ensure('builder', 'codex')).rejects.toThrow('SSH_AGENT_NOT_INSTALLED');
      expect(cache.size).toBe(0);
    }
    expect(probe).toHaveBeenCalledExactlyOnceWith(host, 'codex');
    expect(host.exec).not.toHaveBeenCalled();
  });
});

const compileCatalogReader = () => {
  const hostSource = readFileSync(resolve(__dirname, '..', '..', 'maker-host', 'index.ts'), 'utf8');
  const begin = hostSource.indexOf('export async function listSshCodexProviders(');
  const code = hostSource.slice(begin, hostSource.indexOf('\nexport async function', begin + 1));
  const compiled = transpileModule(code.replace('export async', 'async'), {
    compilerOptions: { target: ScriptTarget.ES2022 },
  }).outputText;
  return new Function('getActiveAppSession', 'getRemoteSshPool', 'ensureRemoteAgentInstalledOrInstall',
    'getMaker', '_codexAgent', 'remoteCodexProvider', 'isIpcError', 'probeSshCodexDaemon',
    compiled + '; return listSshCodexProviders;');
};
const buildReader = compileCatalogReader();

describe('SSH Codex model read status ownership', () => {
  it.each(['ready', 'disconnected'])('handles a %s snapshot during discovery', async (status) => {
    let onStatus!: (snapshot: { status: string }) => void;
    const stop = vi.fn();
    const remote = { getStatus: () => 'ready', onStatus: (fn: typeof onStatus) => { onStatus = fn; return stop; } };
    const agent = { listRemoteModels: async () => { onStatus({ status }); return ['remote-model']; } };
    const read = buildReader(
      () => ({ generation: 1 }), () => new Map([['builder', remote]]), async () => {},
      () => {}, agent, (models: string[]) => models, isIpcError, probeSshCodexDaemon,
    );
    if (status === 'ready') await expect(read('builder')).resolves.toEqual([['remote-model']]);
    else await expect(read('builder')).rejects.toThrow('SSH model request is stale');
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe('SSH Codex catalog failure diagnostics', () => {
  const ok = { exitCode: 0, stdout: '', stderr: '', signal: null };
  function setup(error: Error = new Error('private RPC failure')) {
    let generation = 1;
    let changeStatus!: (snapshot: { status: string }) => void;
    const stop = vi.fn();
    const exec = vi.fn();
    const remote = {
      getStatus: () => 'ready',
      onStatus: (fn: typeof changeStatus) => { changeStatus = fn; return stop; },
      exec,
    };
    const listRemoteModels = vi.fn().mockRejectedValue(error);
    const ensure = vi.fn().mockResolvedValue(undefined);
    const read = buildReader(
      () => ({ generation }), () => new Map([['builder', remote]]), ensure,
      () => {}, { listRemoteModels }, vi.fn(), isIpcError, probeSshCodexDaemon,
    );
    return {
      start: () => readSshCodexModelList({ id: 'builder' }, read),
      disconnect: () => changeStatus({ status: 'disconnected' }),
      switchOwner: () => { generation += 1; },
      ensure, listRemoteModels, exec, stop,
    };
  }

  it.each([
    [127, 0, '', 'REMOTE_CODEX_NOT_INSTALLED'],
    [2, 0, '', 'REMOTE_CODEX_INCOMPATIBLE'],
    [0, 0, '{"socketPath":"relative"}', 'REMOTE_CODEX_INCOMPATIBLE'],
    [0, 1, '', 'REMOTE_CODEX_DAEMON_UNAVAILABLE'],
    [0, 0, '{"socket_path":"/fixture/socket"}', 'SSH_EXEC_FAILED'],
  ] as const)('maps help=%i status=%i %s to %s without sending host details', async (help, version, stdout, expected) => {
    const h = setup();
    h.exec.mockResolvedValueOnce({ ...ok, exitCode: help })
      .mockResolvedValueOnce({ ...ok, exitCode: version, stdout });
    const failure = await h.start().catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: expected });
    if (!(failure instanceof Error)) throw new Error('catalog read should reject');
    expect(failure.message).not.toMatch(/fixture|private|builder/);
    const ipc = extractIpcError(new Error('Error invoking remote method: Error: ' + failure.message));
    expect(ipc?.code).toBe(expected);
    expect(h.ensure).toHaveBeenCalledExactlyOnceWith('builder', 'codex');
    expect(h.listRemoteModels).toHaveBeenCalledOnce();
    expect(h.exec).toHaveBeenCalledTimes(help ? 1 : 2);
    for (const [cmd, options] of h.exec.mock.calls) {
      expect(cmd).toContain('version');
      expect(cmd).not.toMatch(/install\.sh|agent-proxy\.env|bootstrap|login/);
      expect(options).toMatchObject({ timeoutMs: 5_000, label: 'codex-daemon-readiness' });
    }
    expect(h.stop).toHaveBeenCalledOnce();
  });

  it.each([{ exitCode: null }, { signal: 'SIGTERM' }, { truncated: true }])(
    'does not infer server readiness from an interrupted command %j', async (incomplete) => {
      const h = setup();
      h.exec.mockResolvedValue({ ...ok, ...incomplete });
      await expect(h.start()).rejects.toMatchObject({ code: 'SSH_EXEC_FAILED' });
      expect(h.exec).toHaveBeenCalledOnce();
      expect(h.stop).toHaveBeenCalledOnce();
    },
  );

  it('skips diagnosis for cancellations and respects a structured error', async () => {
    const cancelled = setup(new DOMException('cancelled', 'AbortError'));
    await expect(cancelled.start()).rejects.toMatchObject({ code: 'SSH_EXEC_FAILED' });
    expect(cancelled.exec).not.toHaveBeenCalled();
    const denied = setup(createIpcError('REMOTE_CODEX_NOT_SIGNED_IN', 'private'));
    await expect(denied.start()).rejects.toMatchObject({ code: 'REMOTE_CODEX_NOT_SIGNED_IN' });
    expect(denied.exec).not.toHaveBeenCalled();
  });

  it('does not carry a stale installation check across the account boundary', async () => {
    const h = setup();
    h.exec.mockImplementationOnce(async () => {
      h.switchOwner();
      return { ...ok, exitCode: 127 };
    });
    await expect(h.start()).rejects.toMatchObject({ code: 'SSH_EXEC_FAILED' });
    expect(h.exec).toHaveBeenCalledOnce();
    expect(h.stop).toHaveBeenCalledOnce();
  });

  it.each(['disconnect', 'deadline'] as const)('cancels an unallocated SSH channel on %s', async mode => {
    vi.useFakeTimers();
    try {
      const h = setup();
      h.exec.mockImplementation((_cmd, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      const result = expect(h.start()).rejects.toMatchObject({ code: 'SSH_EXEC_FAILED' });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(h.stop).not.toHaveBeenCalled();
      if (mode === 'disconnect') h.disconnect();
      else await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(h.exec).toHaveBeenCalledOnce();
      expect(h.stop).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
