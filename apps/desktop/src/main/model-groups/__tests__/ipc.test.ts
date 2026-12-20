import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODEL_GROUPS_IPC } from '../../../shared/modelGroups';
import { registerModelGroupsIpc } from '../ipc';

const state = vi.hoisted(() => ({
  dir: '', owner: 'a', pending: false, remote: false, trusted: true,
  handlers: new Map<string, (event: unknown, data?: unknown) => unknown>(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown) => unknown) => state.handlers.set(channel, handler) },
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ dataOwnerId: state.owner }),
  activeOwnerScopeKey: () => state.owner,
  ownerScopedUserDataPath: () => path.join(state.dir, state.owner),
  isAppSessionBoundaryPending: () => state.pending,
}));
vi.mock('../../device-link/invoke-context.js', () => ({ isDeviceLinkInvoke: () => state.remote }));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: () => { if (!state.trusted) throw new Error('not trusted'); },
}));
vi.mock('../../maker-host/bot-model-chain-settings-store.js', () => ({
  previewLocalBotModelGroup: async (id: string) => ({ outcome: 'unavailable', groupName: id, trace: [] }),
}));
vi.mock('../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info() {}, warn() {} }) },
}));

const read = () => state.handlers.get(MODEL_GROUPS_IPC.GET)!({});
const write = (input: unknown) => state.handlers.get(MODEL_GROUPS_IPC.SET)!({}, input);
const config = { routes: [{
  id: 'work', name: '工作', strategy: 'order',
  candidates: [{ agentKind: 'pi', providerId: 'local', model: 'test' }],
}] };

beforeEach(async () => {
  state.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-group-ipc-'));
  Object.assign(state, { owner: 'a', pending: false, remote: false, trusted: true });
  state.handlers.clear();
  registerModelGroupsIpc();
});

afterEach(async () => {
  await fs.rm(state.dir, { recursive: true, force: true });
});

describe('local model group settings IPC', () => {
  it('uses the same owner-scoped store for reads, updates and reset', async () => {
    expect(read()).toMatchObject({ routes: [] });
    await write(config);
    expect(read()).toMatchObject(config);
    state.owner = 'b';
    expect(read()).toMatchObject({ routes: [] });
    state.owner = 'a';
    expect(read()).toMatchObject(config);
    await write({ routes: [] });
    expect(read()).toMatchObject({ routes: [] });
  });

  it('preserves existing groups on malformed edits or unsupported source updates', async () => {
    await write(config);
    await expect(write({})).rejects.toThrow();
    await expect(write({ routes: [null] })).rejects.toThrow();
    await expect(write({ routes: [], sourceRouteEdits: [{ id: 'work', change: 'remove' }] })).rejects.toThrow();
    expect(read()).toMatchObject(config);
  });

  it('rejects live dispatches and remote selection through the local preview bridge', async () => {
    const resolve = state.handlers.get(MODEL_GROUPS_IPC.RESOLVE)!;
    const selection = { type: 'route', id: 'work' };
    await expect(resolve({}, { selection, dryRun: true })).resolves.toMatchObject({ groupName: 'work' });
    await expect(resolve({}, { selection })).rejects.toThrow();
    await expect(resolve({}, { selection: { ...selection, deviceId: 'other' }, dryRun: true })).rejects.toThrow();
    await expect(resolve({}, { selection, dryRun: true, sshHostId: 'other' })).rejects.toThrow();
  });

  it.each([{ owner: '' }, { remote: true }, { trusted: false }, { pending: true }])(
    'rejects a caller outside the active local owner %j', async (invalid) => {
      Object.assign(state, invalid);
      expect(read).toThrow();
      await expect(write(config)).rejects.toThrow();
      expect(await fs.readdir(state.dir)).toEqual([]);
    },
  );
});
