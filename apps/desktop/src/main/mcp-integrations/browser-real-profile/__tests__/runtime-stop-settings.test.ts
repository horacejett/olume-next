import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserControlRequest, BrowserControlResult } from '@cindy/browser-control-runtime';

// 走设置页实际的生命周期队列；替换浏览器、用户目录及持久化边界。
const fakes = vi.hoisted(() => {
  vi.stubEnv('XDT_BROWSER_RUNTIME_DIR', undefined);
  return {
    call: vi.fn<(request: BrowserControlRequest) => Promise<BrowserControlResult>>(),
    cleanup: vi.fn(),
    persist: vi.fn(),
    configure: vi.fn(),
    raise: vi.fn(),
    enabled: false,
  };
});

vi.mock('../../browser-runtime-env.js', () => ({}));
vi.mock('@cindy/browser-control-runtime', () => ({
  parseBrowserProxyServer: () => ({ mode: 'direct' }),
  createBrowserControlRuntime: () => ({ call: fakes.call }),
  setBrowserControlRuntimeConfig: fakes.configure,
}));
vi.mock('../../browser-backend/index.js', () => ({
  ExternalChromeBackend: class { call = fakes.call; },
  BrowserBackendController: class {
    runLifecycle<T>(operation: () => Promise<T>): Promise<T> { return operation(); }
  },
  BrowserBackendHealthService: class {},
}));
vi.mock('../../../browser-backend-settings-store.js', () => ({
  readBrowserBackendSettings: () => ({ kind: 'external', useRealProfile: fakes.enabled }),
  writeBrowserBackendKind: vi.fn(),
  writeBrowserUseRealProfile: fakes.persist,
}));
vi.mock('../index.js', async () => ({
  ...await import('../runtime-stop.js'),
  ...await import('../types.js'),
  readCopiedLoginsCdpPort: () => null,
  cleanupCopiedLoginsThen: fakes.cleanup,
  wrapRuntimeWithRealProfile: (runtime: unknown) => runtime,
  FOREIGN_AGENT_BROWSER_ERROR: 'FOREIGN_AGENT_BROWSER',
}));
vi.mock('../../raise-agent-browser-window.js', () => ({ raiseAgentBrowserWindow: fakes.raise }));

import { openBrowserForLogin, setBrowserUseRealProfile } from '../../browser.js';

afterAll(() => vi.unstubAllEnvs());

describe('managed browser settings entry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakes.call.mockReset();
    fakes.enabled = false;
  });

  it.each([
    { ok: false, data: { running: true } },
    { ok: true, data: {} },
    { ok: true, data: { running: false, pid: '123' } },
  ])('never stops or clears copied logins on unverifiable status %j', async status => {
    fakes.enabled = true;
    fakes.call.mockResolvedValueOnce({ action: 'status', ...status });
    await expect(setBrowserUseRealProfile(false)).rejects.toMatchObject({ code: 'BROWSER_STATUS_UNAVAILABLE' });
    expect(fakes.call.mock.calls).toEqual([[{ action: 'status' }]]);
    expect(fakes.cleanup).not.toHaveBeenCalled();
    expect(fakes.persist).not.toHaveBeenCalled();
    expect(fakes.configure).not.toHaveBeenCalled();
  });

  it('does not start or raise a login window after status fails', async () => {
    fakes.call.mockRejectedValueOnce(new Error('status failed'));
    await expect(openBrowserForLogin()).rejects.toMatchObject({ code: 'BROWSER_STATUS_UNAVAILABLE' });
    expect(fakes.call.mock.calls).toEqual([[{ action: 'status' }]]);
    expect(fakes.raise).not.toHaveBeenCalled();
  });

  it('never opens a login window when the running flag is missing', async () => {
    fakes.call.mockResolvedValueOnce({ action: 'status', ok: true, data: {} });
    await expect(openBrowserForLogin()).rejects.toMatchObject({ code: 'BROWSER_STATUS_UNAVAILABLE' });
    expect(fakes.call.mock.calls).toEqual([[{ action: 'status' }]]);
    expect(fakes.raise).not.toHaveBeenCalled();
  });

  it('requires a successful stop even when the status looks idle', async () => {
    fakes.enabled = true;
    fakes.call.mockResolvedValueOnce({ action: 'status', ok: true, data: { running: false, pid: null } })
      .mockResolvedValueOnce({ action: 'stop', ok: false });
    await expect(setBrowserUseRealProfile(false)).rejects.toMatchObject({ code: 'STOP_FAILED' });
    expect(fakes.call.mock.calls.map(([request]) => request.action)).toEqual(['status', 'stop']);
    expect(fakes.persist).not.toHaveBeenCalled();
    expect(fakes.cleanup).not.toHaveBeenCalled();
  });

  it('distinguishes a failed stop from unavailable status and permits a later retry', async () => {
    fakes.call.mockRejectedValueOnce(new Error('status failed'));
    await expect(setBrowserUseRealProfile(true)).rejects.toMatchObject({ code: 'BROWSER_STATUS_UNAVAILABLE' });
    fakes.call.mockResolvedValueOnce({ action: 'status', ok: true, data: { running: true } })
      .mockRejectedValueOnce(new Error('stop failed'));
    await expect(setBrowserUseRealProfile(true)).rejects.toMatchObject({ code: 'STOP_FAILED' });
    expect(fakes.persist).not.toHaveBeenCalled();
    fakes.persist.mockImplementationOnce(() => { fakes.enabled = true; });
    fakes.call.mockResolvedValueOnce({ action: 'status', ok: true, data: { running: false, pid: 123 } })
      .mockResolvedValueOnce({ action: 'stop', ok: true, data: { stopped: true } });
    await expect(setBrowserUseRealProfile(true)).resolves.toBe(true);
    expect(fakes.call.mock.calls.map(([request]) => request.action)).toEqual([
      'status', 'status', 'stop', 'status', 'stop',
    ]);
    expect(fakes.persist).toHaveBeenCalledExactlyOnceWith(true);
  });
});
