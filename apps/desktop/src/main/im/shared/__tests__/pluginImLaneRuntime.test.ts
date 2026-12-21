import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({
  dir: '',
  owner: 'owner-test',
  enabled: true,
  approval: 'original',
  readBotStatus: vi.fn(async () => [{ status: 'active' }]),
  changed: vi.fn(),
  bindingsChanged: vi.fn(),
}));

vi.mock('../../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => m.owner,
  isAppSessionBoundaryPending: () => false,
  ownerScopedUserDataPath: (name: string) => path.join(m.dir, m.owner, name),
}));
vi.mock('../../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info: vi.fn(), warn: vi.fn() }) },
}));
vi.mock('../../../localDb/client/current.js', () => ({
  getDbClient: () => ({ drizzle: {
    select: (fields: { name?: unknown }) => ({ from: () => ({ where: () => 'name' in fields
      ? Promise.resolve([{ id: 'companion', name: 'Companion' }]) : { limit: m.readBotStatus } }) }),
  } }),
}));
vi.mock('../../../localDb/schema.js', () => ({ botProfiles: { id: 'id', status: 'status' } }));
import {
  assertPluginImBinding, bindPluginImConnection, configurePluginImLanes, listActivePluginImBindings,
  pluginImConnectionViews, pluginImPairingCandidateViews, setPluginImPairingCandidates,
  unbindPluginImConnectionsForBot, reportPluginImStatus, unbindPluginImConnection,
} from '../pluginImLaneRuntime.js';
import { connectPluginImBinding, relocatePluginImBindings, revokeUninstalledPluginImBindings } from '../pluginImConnectionStoreCore.js';

const botId = 'companion';
const pluginId = 'relay';
const binding = { channel: 'plugin', botId, pluginId } as const;
beforeEach(() => {
  m.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-im-connections-'));
  m.owner = 'owner-test';
  m.enabled = true;
  m.approval = 'original';
  vi.clearAllMocks();
  configurePluginImLanes({
    readPlugin: (id) => [pluginId, 'second'].includes(id) ? { name: 'Test Network', enabled: m.enabled, approval: m.approval } : undefined,
    send: m.bindingsChanged,
    changed: m.changed,
  });
});

afterEach(() => {
  configurePluginImLanes(undefined);
  fs.rmSync(m.dir, { recursive: true, force: true });
});

describe('bound IM plugin lanes', () => {
  it.each(['repair', 'clear'] as const)('can %s a legacy pairing that exceeds the relay sender limit', async action => {
    const legacySender = 'a'.repeat(129);
    const sender = 'b'.repeat(128);
    const route = 'r'.repeat(256);
    const legacy = await connectPluginImBinding({ ...binding, ownerSenderId: legacySender, ownerRouteKey: route }, 'Relay');
    const edit = { ...binding, connectionId: legacy.id };
    expect(pluginImConnectionViews(botId)).toMatchObject([{ ownerSenderId: legacySender, ownerRouteKey: route }]);
    await expect(bindPluginImConnection({ ...edit, ownerSenderId: legacySender, ownerRouteKey: route }))
      .rejects.toThrow('INVALID_IM_BINDING');
    const candidate = { label: 'Fixture', senderId: sender, routeKey: route };
    expect(setPluginImPairingCandidates(pluginId, [candidate])).toEqual({ reported: true });
    expect(() => setPluginImPairingCandidates(pluginId, [{ ...candidate, senderId: legacySender }]))
      .toThrow('INVALID_IM_PAIRING_CANDIDATES');
    expect(pluginImPairingCandidateViews()[pluginId]).toEqual([candidate]);
    const pair = action === 'repair' ? { ownerSenderId: sender, ownerRouteKey: route } : {};
    await bindPluginImConnection({ ...edit, ...pair });
    const current = assertPluginImBinding(pluginId, botId);
    expect(current.id).toBe(legacy.id);
    expect(current.ownerSenderId).toBe(pair.ownerSenderId);
    expect(current.ownerRouteKey).toBe(pair.ownerRouteKey);
    expect(current.generation).not.toBe(legacy.generation);
  });

  it('rejects a binding confirmation that outlives the approved installation', async () => {
    const { promise, resolve } = Promise.withResolvers<Array<{ status: string }>>();
    m.readBotStatus.mockReturnValueOnce(promise);
    const pending = bindPluginImConnection(binding);
    m.approval = 'replacement';
    resolve([{ status: 'active' }]);
    await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([]);
    expect(m.bindingsChanged).not.toHaveBeenCalled();
  });

  it('discovers only the caller’s active bindings, projects safe fields, and notifies affected instances', async () => {
    await bindPluginImConnection(binding);
    await bindPluginImConnection({ ...binding, pluginId: 'second' });
    const [{ id }] = pluginImConnectionViews(botId);
    const view = { id, botId, botName: 'Companion', ownerPaired: false, allowGroupPluginTools: false };
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([view]);
    await bindPluginImConnection({ ...binding, connectionId: id, ownerSenderId: 'external', ownerRouteKey: 'dm' });
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([{ ...view, ownerPaired: true }]);
    m.owner = 'another-owner';
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([]);
    m.owner = 'owner-test';
    await unbindPluginImConnection(id);
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([]);
    await expect(listActivePluginImBindings('second')).resolves.toMatchObject([{ ownerPaired: false }]);
    await unbindPluginImConnectionsForBot(botId);
    expect(m.bindingsChanged.mock.calls).toEqual([pluginId, 'second', pluginId, pluginId, 'second']
      .map(id => [id, { type: 'im-bindings-changed' }]));
  });

  it('keeps candidate reports ephemeral and separate from binding consent', async () => {
    const candidate = { label: '  A\u0000lice\n ', senderId: 'account', routeKey: 'private' };
    const sanitized = { ...candidate, label: 'Alice' };
    setPluginImPairingCandidates(pluginId, [candidate]);
    setPluginImPairingCandidates('second', [{ ...sanitized, label: 'Second' }]);
    expect(m.changed).toHaveBeenCalledTimes(2);
    expect(pluginImPairingCandidateViews()).toEqual({ [pluginId]: [sanitized], second: [{ ...sanitized, label: 'Second' }] });
    for (const invalid of [Array(11).fill(candidate), [{ ...candidate, senderId: '' }], [{ ...candidate, routeKey: 'bad\n' }],
      [{ ...candidate, label: '\u0000' }], [{ ...candidate, label: 'a'.repeat(81) }], [{ ...candidate, ownerPaired: true }]]) {
      expect(() => setPluginImPairingCandidates(pluginId, invalid)).toThrow('INVALID_IM_PAIRING_CANDIDATES');
    }
    expect(pluginImPairingCandidateViews()[pluginId]).toEqual([sanitized]);
    await bindPluginImConnection(binding);
    expect(assertPluginImBinding(pluginId, botId).ownerSenderId).toBeUndefined();
    expect(fs.readFileSync(path.join(m.dir, m.owner, 'plugin-im-connections.json'), 'utf8')).not.toContain(candidate.senderId);
    setPluginImPairingCandidates(pluginId, []);
    expect(Object.keys(pluginImPairingCandidateViews())).toEqual(['second']);
    m.owner = 'another-owner';
    expect(pluginImPairingCandidateViews()).toEqual({});
    m.enabled = false;
    expect(() => setPluginImPairingCandidates(pluginId, [candidate])).toThrow('IM_PLUGIN_UNAVAILABLE');
  });

  it('requires an enabled explicit binding and rejects a partial private pairing', async () => {
    await expect(bindPluginImConnection({ ...binding, ownerSenderId: 'user' })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await bindPluginImConnection(binding);
    await reportPluginImStatus(pluginId, { kind: 'reportStatus', botId, status: 'connected', detail: 'Listening' });
    expect(pluginImConnectionViews(botId)).toMatchObject([{ pluginId, name: 'Test Network', status: { kind: 'connected', detail: 'Listening' } }]);
    m.enabled = false;
    const [view] = pluginImConnectionViews(botId);
    expect(view).toMatchObject({ availability: 'disabled', status: { kind: 'offline' } });
    await expect(listActivePluginImBindings(pluginId)).rejects.toThrow('IM_PLUGIN_UNAVAILABLE');
  });

  it('invalidates stale bindings on source replacement, rollback and uninstall', async () => {
    await bindPluginImConnection(binding);
    const saved = assertPluginImBinding(pluginId, botId);
    const archiveId = 'arch_' + 'a'.repeat(32);
    await relocatePluginImBindings(pluginId, archiveId, false, () => {});
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([]);
    await bindPluginImConnection(binding);
    expect(assertPluginImBinding(pluginId, botId).id).not.toBe(saved.id);
    await expect(relocatePluginImBindings(pluginId, archiveId, true, () => {}))
      .rejects.toThrow('IM_BINDING_ARCHIVE_CONFLICT');
    await revokeUninstalledPluginImBindings(pluginId, () => {});
    await relocatePluginImBindings(pluginId, archiveId, true, () => {});
    expect(assertPluginImBinding(pluginId, botId).id).toBe(saved.id);
    expect(() => assertPluginImBinding(pluginId, botId, saved.generation)).toThrow('IM_BINDING_REQUIRED');
    await revokeUninstalledPluginImBindings(pluginId, () => {});
    await expect(listActivePluginImBindings(pluginId)).resolves.toEqual([]);
  });

  it('rejects a late binding that crosses the active account boundary', async () => {
    const { promise, resolve } = Promise.withResolvers<Array<{ status: string }>>();
    m.readBotStatus.mockReturnValueOnce(promise);
    const pending = bindPluginImConnection(binding);
    m.owner = 'second-owner';
    resolve([{ status: 'active' }]);
    await expect(pending).rejects.toThrow('OWNER_CHANGED');
    expect(pluginImConnectionViews()).toEqual([]);
    m.owner = 'owner-test';
    expect(pluginImConnectionViews()).toEqual([]);
  });
});
