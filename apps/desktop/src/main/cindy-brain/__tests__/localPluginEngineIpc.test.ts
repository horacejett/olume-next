import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateGhostManifest } from '../../../shared/ghost.js';
import { PLUGIN_ENGINES_INVOKE } from '../../../shared/pluginEngines.js';
import { registerLocalPluginEngineIpc } from '../localPluginEngineIpc.js';
import { configurePluginHarnessRegistry } from '../pluginHarnesses.js';

const host = vi.hoisted(() => ({ owner: 0, root: '' }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => String(host.owner),
  ownerScopedUserDataPath: (file: string) => path.join(host.root, String(host.owner), file),
}));
vi.mock('../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info: vi.fn(), warn: vi.fn() }) },
}));

beforeEach(() => {
  host.owner = 0;
  host.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-plugin-engine-'));
});
afterEach(() => fs.rmSync(host.root, { recursive: true, force: true }));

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
      models: [{ id: 'fixture', name: 'Fixture', efforts: ['low', 'high'] }],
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

  const broadcast = vi.fn();
  const isApprovedAntigravity = vi.fn(() => false);
  let trusted = true;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, value?: unknown) => unknown>();
  const openExternal = vi.fn(async () => {});
  const stop = registerLocalPluginEngineIpc({
    register: (channel, handler) => { handlers.set(channel, handler); },
    assertTrustedSender: () => { if (!trusted) throw new Error('untrusted'); },
    captureOwner: stamp => {
      const current = host.owner;
      return () => current === host.owner && (!stamp || (stamp.dataOwnerId === 'fixture' && stamp.ownerGeneration === current));
    },
    isApprovedAntigravity, broadcast, openExternal,
  });
  const invoke = async (name: string, arg?: unknown) => handlers.get(name)!({} as IpcMainInvokeEvent, arg);
  return { invoke, callAccount, stop, openExternal, broadcast, isApprovedAntigravity, switchOwner: () => { host.owner += 1; }, untrust: () => { trusted = false; } };
}

describe('local plugin engine IPC', () => {
  const ownerStamp = { dataOwnerId: 'fixture', ownerGeneration: 0 };
  it('publishes names, visibility and model preferences only for the active approved engine', async () => {
    const f = setup();
    try {
      const list = () => f.invoke(PLUGIN_ENGINES_INVOKE.LIST);
      const save = (patch: object) => f.invoke(PLUGIN_ENGINES_INVOKE.SET_PREFS, { key, ...patch, ownerStamp });
      // A name in a manifest (or a rename) cannot mark an engine as a trusted provider.
      expect(await list()).not.toMatchObject([{ harnessBrand: 'antigravity' }]);
      f.isApprovedAntigravity.mockReturnValue(true);
      f.broadcast.mockClear(); // The first registry read also publishes a snapshot.
      await expect(save({ name: '  个人账户  ', hidden: true, modelEffort: { id: 'fixture', effort: 'high' } }))
        .resolves.toMatchObject({ name: '个人账户', modelEfforts: { fixture: 'high' } });
      expect(await list()).toMatchObject([{
        name: '个人账户', hidden: true, harnessBrand: 'antigravity',
        declaredName: 'Antigravity', models: [{ id: 'fixture', defaultEffort: 'high' }],
      }]);
      expect(f.broadcast).toHaveBeenCalledTimes(1);
      await save({ suspended: true, models: { ids: ['fixture'], disabled: true } });
      expect(await list()).toMatchObject([{
        suspended: true, availability: { state: 'unavailable' }, models: [],
        disabledModels: [{ id: 'fixture' }], defaultModelAllowed: false,
      }]);
      await save({ name: 'Antigravity', hidden: false, suspended: false, models: { ids: ['fixture'], disabled: false } });
      expect(await list()).toMatchObject([{
        name: 'Antigravity', availability: { state: 'available' }, models: [{ id: 'fixture', defaultEffort: 'high' }],
      }]);
      const restored = await save({ modelEffort: { id: 'fixture', effort: null } });
      expect(restored).not.toHaveProperty('modelEfforts');
      expect(await list()).not.toMatchObject([{ models: [{ defaultEffort: 'high' }] }]);
      await save({ modelEffort: { id: 'fixture', effort: 'low' } });
      f.switchOwner();
      await expect(save({ suspended: true })).rejects.toThrow('active account changed');
      expect(await list()).not.toMatchObject([{ modelEfforts: { fixture: 'low' } }]);
      expect(f.callAccount).not.toHaveBeenCalled();
    } finally {
      f.stop();
    }
  });

  it('does not return an old engine view when the owner changes during publication', async () => {
    const f = setup();
    try {
      await f.invoke(PLUGIN_ENGINES_INVOKE.LIST);
      f.broadcast.mockImplementationOnce(f.switchOwner);
      await expect(f.invoke(PLUGIN_ENGINES_INVOKE.SET_PREFS, { key, ownerStamp, name: '账户 A' }))
        .rejects.toThrow('active account changed');
      expect(await f.invoke(PLUGIN_ENGINES_INVOKE.LIST)).not.toMatchObject([{ name: '账户 A' }]);
    } finally {
      f.stop();
    }
  });

  it('applies a portable patch to the same live model list and unsubscribes on teardown', async () => {
    const f = setup();
    const { pluginEnginePrefsPortableSettings: settings } = await import('../../maker-host/plugin-engine-prefs-store.js');
    try {
      await f.invoke(PLUGIN_ENGINES_INVOKE.LIST);
      f.broadcast.mockClear();
      expect(await settings.applyPatch(() => ({ engines: { [key]: { name: '迁入名称', hidden: true, credential: 'ignored' } } }))).toBe(true);
      expect(settings.readCustomized()).toEqual({ engines: { [key]: { name: '迁入名称', hidden: true } } });
      expect(await f.invoke(PLUGIN_ENGINES_INVOKE.LIST)).toMatchObject([{ name: '迁入名称', hidden: true }]);
      expect(f.broadcast).toHaveBeenCalledTimes(1);
    } finally {
      f.stop();
    }
    await settings.applyPatch(() => ({ engines: {} }));
    expect(f.broadcast).toHaveBeenCalledTimes(1);
  });

  it('rejects stale owners, arbitrary fields, unknown models, unoffered effort and untrusted writes', async () => {
    const f = setup();
    const save = (patch: object) => f.invoke(PLUGIN_ENGINES_INVOKE.SET_PREFS, { key, ownerStamp, ...patch });
    try {
      for (const patch of [
        { hidden: true, ownerStamp: undefined },
        { key: 'other:plugin', suspended: true }, { name: ' ' }, { hidden: 1 }, { ownerStamp },
        { name: 'test', remoteUse: true }, { models: { ids: ['unknown'], disabled: true } },
        { modelEffort: { id: 'fixture', effort: 'medium' } },
      ]) await expect(save(patch)).rejects.toThrow();
      f.untrust();
      await expect(save({ suspended: true })).rejects.toThrow('untrusted');
      expect(fs.readdirSync(host.root)).toEqual([]);
      expect(f.broadcast).not.toHaveBeenCalled();
    } finally {
      f.stop();
    }
  });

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
