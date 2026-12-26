import { beforeEach, expect, it, vi } from 'vitest';
import { registerProjectAliasesIpc } from '../projectAliases';

type Handler = (event: object, input: unknown) => unknown;
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(), trust: vi.fn(), remote: vi.fn(), write: vi.fn(),
  read: vi.fn(), current: vi.fn(), tap: vi.fn(), send: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: Handler) => mocks.handlers.set(name, fn) },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: mocks.send } }] },
}));
vi.mock('../../../security/trustedAppRenderer', () => ({ isTrustedAppRendererWindow: () => true, assertTrustedAppRendererEvent: mocks.trust }));
vi.mock('../../../device-link/invoke-context', () => ({ isDeviceLinkInvoke: mocks.remote }));
vi.mock('../../../device-link/broadcast-tap', () => ({
  captureDataOwnerBroadcastScope: () => ({ ownerStamp: { dataOwnerId: 'a', ownerGeneration: 2 } }),
  isDataOwnerBroadcastScopeCurrent: mocks.current,
  tapWindowBroadcast: mocks.tap,
}));
vi.mock('../../client/current', () => ({ getDbClient: () => ({}) }));
vi.mock('../projectAliasesCore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../projectAliasesCore')>(),
  listProjectAliases: async () => [],
}));
vi.mock('../../../projectCreation', () => ({ projectCreationRootDetails: async () => ({ path: '/Projects' }) }));
vi.mock('../../../projectDirectoryStore', () => ({ readProjectDirectories: () => ({}) }));
vi.mock('../../../projectIconStore', () => ({ readProjectIcons: () => ({}) }));
vi.mock('../../../projectNotificationMuteStore', () => ({
  readMutedProjects: mocks.read, setProjectNotificationsMuted: mocks.write,
}));

const owner = { dataOwnerId: 'a', generation: 2 };
const change = { ...owner, projectKey: 'local:/work', muted: true };
const update = (input: unknown) => mocks.handlers.get('local-db:project-aliases:inbox-mutes')!({}, input);
beforeEach(() => {
  vi.resetAllMocks();
  registerProjectAliasesIpc();
  mocks.read.mockReturnValue(['local:/work']);
  mocks.current.mockReturnValue(true);
});

it('仅受信任的本机窗口可按当前账号更新静音，设备链接只读快照', async () => {
  expect(await update(change)).toMatchObject({ mutedProjects: ['local:/work'] });
  expect(mocks.write).toHaveBeenCalledExactlyOnceWith(change.projectKey, true, expect.any(Function));
  expect(mocks.tap).toHaveBeenCalledExactlyOnceWith('local-db:project-aliases:changed', {}, {
    dataOwnerId: 'a', ownerGeneration: 2,
  });
  mocks.remote.mockReturnValue(true);
  expect(await mocks.handlers.get('sidebar-settings:get-project-aliases')!({}, null))
    .toMatchObject({ aliases: [], mutedProjects: ['local:/work'] });
  await expect(update(change)).rejects.toThrow();
  expect(mocks.write).toHaveBeenCalledTimes(1);
});

it('拒绝旧窗口、旧账号和提交前已切换账号的写入，不广播陈旧快照', async () => {
  mocks.trust.mockImplementationOnce(() => { throw new Error('untrusted'); });
  await expect(update(change)).rejects.toThrow('untrusted');
  await expect(update({ ...change, generation: 1 })).rejects.toThrow();
  await expect(update({ ...change, dataOwnerId: 'b' })).rejects.toThrow();
  expect(mocks.write).not.toHaveBeenCalled();
  mocks.write.mockImplementationOnce(async (_key: string, _muted: boolean, check: () => void) => {
    mocks.current.mockReturnValue(false);
    check();
  });
  await expect(update(change)).rejects.toThrow();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.tap).not.toHaveBeenCalled();
});
