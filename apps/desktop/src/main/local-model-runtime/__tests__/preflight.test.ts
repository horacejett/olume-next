import { beforeEach, describe, expect, it, vi } from 'vitest';

const getActiveAppSession = vi.fn(() => ({ dataOwnerId: 'local', generation: 1 }));
const isAppSessionBoundaryPending = vi.fn(() => false);
const off = vi.fn();
const onInvalidated = vi.fn<(listener: () => void) => () => void>(() => off);

vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => getActiveAppSession(),
  isAppSessionBoundaryPending: () => isAppSessionBoundaryPending(),
  onAppSessionInvalidated: (listener: () => void) => onInvalidated(listener),
}));

const startOfficialOllamaApp = vi.fn();
const getCustomProvider = vi.fn();
const startLlamaCpp = vi.fn();
const snapshotLlamaCpp = vi.fn();
const getManagedLlamaCppService = vi.fn<(...args: unknown[]) => { start: typeof startLlamaCpp; snapshot: typeof snapshotLlamaCpp }>(
  () => ({ start: startLlamaCpp, snapshot: snapshotLlamaCpp }),
);

vi.mock('../llamaCppService.js', () => ({
  getManagedLlamaCppService: (...args: unknown[]) => getManagedLlamaCppService(...args),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cindy-user-data-fallback' },
}));

vi.mock('../../maker-host/custom-provider-store.js', () => ({
  getCustomProvider: (...args: unknown[]) => getCustomProvider(...args),
}));

vi.mock('../ollamaRuntime.js', () => ({
  startOfficialOllamaApp: (...args: unknown[]) => startOfficialOllamaApp(...args),
}));

import { MANAGED_OLLAMA_PROVIDER_ID } from '../../../shared/localModelRuntime.js';
import { buildEmptyManagedOllamaProvider } from '../managedOllamaProvider.js';
import { ensureManagedOllamaReadyForSession } from '../preflight.js';
import { MANAGED_LLAMACPP_PROVIDER_ID } from '../../../shared/llamaCpp.js';
import { buildManagedLlamaCppProvider } from '../managedLlamaCppProvider.js';

describe('ensureManagedOllamaReadyForSession', () => {
  beforeEach(() => {
    onInvalidated.mockClear();
    off.mockClear();
    getActiveAppSession.mockReset();
    isAppSessionBoundaryPending.mockReset();
    startOfficialOllamaApp.mockReset();
    getCustomProvider.mockReset();
    startLlamaCpp.mockReset();
    snapshotLlamaCpp.mockReset().mockResolvedValue({ running: false });
    getManagedLlamaCppService.mockClear();
    startOfficialOllamaApp.mockResolvedValue({ kind: 'ready', runtime: 'ollama' });
    getCustomProvider.mockResolvedValue(buildEmptyManagedOllamaProvider());
  });

  it('starts managed llama.cpp for a local session', async () => {
    getCustomProvider.mockResolvedValue(buildManagedLlamaCppProvider([]));
    await ensureManagedOllamaReadyForSession({
      providerId: MANAGED_LLAMACPP_PROVIDER_ID,
      userDataDir: '/tmp/llamacpp-session',
    });
    expect(getManagedLlamaCppService).toHaveBeenCalledWith('/tmp/llamacpp-session');
    expect(startLlamaCpp).toHaveBeenCalledOnce();
    expect(startOfficialOllamaApp).not.toHaveBeenCalled();
  });

  it('切换账号期间拒绝预检，不读取托管连接', async () => {
    isAppSessionBoundaryPending.mockReturnValueOnce(true);
    await expect(ensureManagedOllamaReadyForSession({
      providerId: MANAGED_LLAMACPP_PROVIDER_ID,
    })).rejects.toThrow('OWNER_CHANGED');
    expect(getCustomProvider).not.toHaveBeenCalled();
    expect(startLlamaCpp).not.toHaveBeenCalled();
  });

  it('预检等待服务状态期间同账号重新登录，禁止按旧会话恢复进程', async () => {
    getCustomProvider.mockResolvedValue(buildManagedLlamaCppProvider([]));
    snapshotLlamaCpp.mockImplementationOnce(async () => {
      getActiveAppSession.mockReturnValue({ dataOwnerId: 'local', generation: 2 });
      return { running: false };
    });
    await expect(ensureManagedOllamaReadyForSession({
      providerId: MANAGED_LLAMACPP_PROVIDER_ID, onlyIfStopped: true,
    })).rejects.toThrow('OWNER_CHANGED');
    expect(startLlamaCpp).not.toHaveBeenCalled();
    expect(off).toHaveBeenCalledOnce();
  });

  it('自动启动中会话失效时中止恢复，拒绝后续写入并移除监听', async () => {
    getCustomProvider.mockResolvedValue(buildManagedLlamaCppProvider([]));
    startLlamaCpp.mockImplementationOnce(async (_reload, check, _writer, signal) => {
      onInvalidated.mock.calls[0]![0]();
      expect(signal.aborted).toBe(true);
      check();
    });
    await expect(ensureManagedOllamaReadyForSession({
      providerId: MANAGED_LLAMACPP_PROVIDER_ID,
    })).rejects.toThrow('OWNER_CHANGED');
    expect(off).toHaveBeenCalledOnce();
  });

  it('restores a stopped service on later turns without reloading an already running preset', async () => {
    getCustomProvider.mockResolvedValue(buildManagedLlamaCppProvider([]));
    const opts = { providerId: MANAGED_LLAMACPP_PROVIDER_ID, onlyIfStopped: true };
    snapshotLlamaCpp.mockResolvedValue({ running: true });
    await ensureManagedOllamaReadyForSession(opts);
    expect(startLlamaCpp).not.toHaveBeenCalled();
    snapshotLlamaCpp.mockResolvedValue({ running: false });
    await ensureManagedOllamaReadyForSession(opts);
    expect(startLlamaCpp).toHaveBeenCalledOnce();
    startLlamaCpp.mockRejectedValue(new Error('BUSY'));
    await expect(ensureManagedOllamaReadyForSession(opts)).rejects.toThrow('BUSY');
  });

  it('does not start local llama.cpp for SSH sessions or changed endpoints', async () => {
    await ensureManagedOllamaReadyForSession({
      providerId: MANAGED_LLAMACPP_PROVIDER_ID,
      remoteHostId: 'remote',
    });
    expect(getCustomProvider).not.toHaveBeenCalled();
    const config = buildManagedLlamaCppProvider([]);
    config.runtimes.pi!.baseUrl = 'http://example.com/v1';
    getCustomProvider.mockResolvedValue(config);
    await expect(
      ensureManagedOllamaReadyForSession({
        providerId: MANAGED_LLAMACPP_PROVIDER_ID,
      }),
    ).rejects.toThrow('LOCAL_LLAMACPP_NOT_READY');
    expect(startLlamaCpp).not.toHaveBeenCalled();
  });

  it('starts the sidecar with the caller userDataDir and the session start wait', async () => {
    const controller = new AbortController();
    await ensureManagedOllamaReadyForSession({
      providerId: MANAGED_OLLAMA_PROVIDER_ID,
      remoteHostId: null,
      userDataDir: '/tmp/cindy-sidecar-data',
      signal: controller.signal,
    });
    expect(startOfficialOllamaApp).toHaveBeenCalledWith(
      expect.objectContaining({ userDataDir: '/tmp/cindy-sidecar-data', startTimeoutMs: 120_000, signal: controller.signal }),
    );
  });

  it('falls back to Electron userData when the caller omits it', async () => {
    await ensureManagedOllamaReadyForSession({
      providerId: MANAGED_OLLAMA_PROVIDER_ID,
      remoteHostId: null,
    });
    expect(startOfficialOllamaApp).toHaveBeenCalledWith(
      expect.objectContaining({ userDataDir: '/tmp/cindy-user-data-fallback' }),
    );
  });
});
