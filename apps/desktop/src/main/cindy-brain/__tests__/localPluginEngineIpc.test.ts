import type { IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { validateGhostManifest } from '../../../shared/ghost.js';
import { PLUGIN_ENGINES_INVOKE } from '../../../shared/pluginEngines.js';
import { registerLocalPluginEngineIpc } from '../localPluginEngineIpc.js';
import { configurePluginHarnessRegistry } from '../pluginHarnesses.js';

const key = 'cindy-antigravity-acp:agy';

function setup() {
  const manifest = validateGhostManifest({
    schemaVersion: 3,
    minCindyVersion: '0.1.148',
    id: 'cindy-antigravity-acp',
    name: 'Antigravity',
    version: '0.7.2',
    entry: 'main.js',
    node: { entry: 'worker.js', protocol: 'json-rpc-stdio', entries: ['agy-acp.js'] },
    harnesses: [{ id: 'agy', name: 'Antigravity', protocol: 'acp', entry: 'agy-acp.js' }],
  });
  if (!manifest.ok) throw new Error(manifest.reason);

  const readAvailability = vi.fn(() => ({
    harnesses: [{
      id: 'agy', available: true, remoteWorkspace: true,
      models: [{ id: 'fixture', name: 'Fixture' }],
      accounts: { methods: [{ id: 'oauth-personal', label: 'Google account', kind: 'browser' }] },
    }],
  }));
  const callAccount = vi.fn(async (_ghostId: string, method: string): Promise<unknown> => method === 'accountStatus'
    ? { state: 'signed-in', identity: { email: 'test@example.test' }, fingerprint: 'private' }
    : { ok: true });
  configurePluginHarnessRegistry({
    listGhosts: () => [{
      manifest: manifest.manifest, dir: '/fixture/plugin', enabled: true,
      approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
      approvedHarnesses: ['agy'],
    }],
    isAvailable: () => true,
    readAvailability,
    uiLocale: () => 'en',
    spawn: async () => { throw new Error('This test does not spawn an engine'); },
    callAccount,
  });

  let owner = 0;
  let trusted = true;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, value?: unknown) => unknown>();
  const openExternal = vi.fn(async () => {});
  const stop = registerLocalPluginEngineIpc({
    register: (channel, handler) => { handlers.set(channel, handler); },
    assertTrustedSender: () => { if (!trusted) throw new Error('untrusted'); },
    captureOwner: () => {
      const current = owner;
      return () => current === owner;
    },
    broadcast: vi.fn(), openExternal,
  });
  const invoke = async (name: string, arg?: unknown) => handlers.get(name)!({} as IpcMainInvokeEvent, arg);
  return { invoke, callAccount, stop, openExternal, switchOwner: () => { owner += 1; }, untrust: () => { trusted = false; } };
}

describe('local plugin engine IPC', () => {
  it('lists detected local models and exposes only display-safe account information', async () => {
    const fixture = setup();
    try {
      const list = await fixture.invoke(PLUGIN_ENGINES_INVOKE.LIST);
      expect(list).toMatchObject([{ key, providerId: 'acp-plugin:' + key, models: [{ id: 'fixture', displayName: 'Fixture' }] }]);
      expect(list).not.toMatchObject([{ remoteUse: { supported: true } }]);
      const status = await fixture.invoke(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_STATUS, key);
      expect(status).toEqual({ state: 'signed-in', name: undefined, email: 'test@example.test' });
      expect(fixture.callAccount).lastCalledWith('cindy-antigravity-acp', 'accountStatus', { harnessId: 'agy' }, expect.anything());
    } finally {
      fixture.stop();
    }
  });

  it('preserves a timeout from the plugin registry in the local account login result', async () => {
    const fixture = setup();
    try {
      fixture.callAccount.mockResolvedValueOnce({ ok: false, error: 'timeout' });
      await expect(fixture.invoke(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_LOGIN, key))
        .resolves.toEqual({ ok: false, error: 'timeout' });
      expect(fixture.callAccount).toHaveBeenCalledTimes(1);
      expect(fixture.openExternal).not.toHaveBeenCalled();
    } finally {
      fixture.stop();
    }
  });

  it('starts Google authorization only on a trusted request and drops a late result after an owner switch', async () => {
    const fixture = setup();
    try {
      fixture.callAccount.mockImplementationOnce(async () => {
        fixture.switchOwner();
        return { ok: true };
      });
      await expect(fixture.invoke(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_LOGIN, key)).rejects.toThrow('active account changed');
      expect(fixture.callAccount).toHaveBeenCalledWith('cindy-antigravity-acp', 'accountLogin', {
        harnessId: 'agy', methodId: 'oauth-personal',
      }, expect.anything());
      fixture.untrust();
      await expect(fixture.invoke(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_LOGIN, key)).rejects.toThrow('untrusted');
      expect(fixture.callAccount).toHaveBeenCalledTimes(1);
    } finally {
      fixture.stop();
    }
  });
  it('only opens a fresh Google continuation with the expected product return', async () => {
    const fixture = setup();
    const verify = PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_VERIFY;
    const valid = new URL('https://accounts.google.com/v3/signin/continue');
    valid.searchParams.set('plt', 'fixture');
    valid.searchParams.set('continue', 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini');
    try {
      fixture.callAccount.mockResolvedValueOnce({ state: 'signed-in', verification: { url: valid.href } });
      expect(await fixture.invoke(verify, key)).toBe(true);
      expect(fixture.openExternal).toHaveBeenCalledExactlyOnceWith(valid.href);

      valid.searchParams.append('continue', 'https://example.test/');
      fixture.callAccount.mockResolvedValueOnce({ state: 'signed-in', verification: { url: valid.href } });
      expect(await fixture.invoke(verify, key)).toBe(false);
      expect(fixture.openExternal).toHaveBeenCalledTimes(1);
    } finally {
      fixture.stop();
    }
  });

});
