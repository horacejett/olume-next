import { beforeEach, expect, it, vi } from 'vitest';
import { REMOTE_VIEWER, type RemoteDesktopViewerApi } from '../../shared/remoteDesktopViewer';

const adapter = vi.hoisted(() => ({
  on: vi.fn(),
  removeListener: vi.fn(),
  invoke: vi.fn(async (..._args: unknown[]) => true),
  getPathForFile: vi.fn<(file: File) => string>(),
  viewer: undefined as RemoteDesktopViewerApi | undefined,
}));
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld(_name: string, api: { remoteDesktopViewer: RemoteDesktopViewerApi }) {
      adapter.viewer = api.remoteDesktopViewer;
    },
  },
  ipcRenderer: { invoke: adapter.invoke, sendSync: vi.fn(), on: adapter.on, removeListener: adapter.removeListener },
  webUtils: { getPathForFile: adapter.getPathForFile },
}));
import '../remoteDesktopViewerPreload';

beforeEach(() => {
  adapter.invoke.mockClear();
  adapter.getPathForFile.mockReset();
});

it('uses only native file paths in a file drop and keeps the position', async () => {
  const file = { name: 'example.txt', path: '/ignored' } as unknown as File;
  const point = { x: 0.6, y: 0.4 };
  adapter.getPathForFile.mockReturnValue('/synthetic/example.txt');
  await adapter.viewer!.files!(7, { files: [file], point });
  expect(adapter.getPathForFile).toHaveBeenCalledExactlyOnceWith(file);
  expect(adapter.invoke).toHaveBeenCalledExactlyOnceWith(REMOTE_VIEWER.CLIPBOARD, 7, {
    kind: 'files', value: { paths: ['/synthetic/example.txt'], point },
  });
});

it('cannot pass a file action through the plain clipboard bridge', () => {
  expect(() => adapter.viewer!.clipboard(7, {
    kind: 'files', value: { paths: ['/ignored'] },
  } as unknown as 'copy')).toThrow('INVALID_REQUEST');
  expect(adapter.invoke).not.toHaveBeenCalled();
});

it('does not submit a drop if Electron cannot resolve a file', () => {
  adapter.getPathForFile.mockImplementation(() => { throw new TypeError('invalid file'); });
  expect(() => adapter.viewer!.files!(7, {
    files: [{} as File], point: { x: 0.1, y: 0.2 },
  })).toThrow('invalid file');
  expect(adapter.invoke).not.toHaveBeenCalled();
});

it('queries only the link of the current viewer generation', async () => {
  await adapter.viewer!.linkDirect!(7);
  expect(adapter.invoke).toHaveBeenCalledExactlyOnceWith(REMOTE_VIEWER.LINK, 7);
});

it('bridges only the viewer shortcut event and explicit permission command', async () => {
  const receive = vi.fn();
  const dispose = adapter.viewer!.onSystemKey!(receive);
  expect(adapter.on).toHaveBeenCalledExactlyOnceWith(REMOTE_VIEWER.SYSTEM_KEY, expect.any(Function));
  const listener = adapter.on.mock.calls[0][1];
  listener({ sender: 'synthetic' }, { kind: 'escape' });
  expect(receive).toHaveBeenCalledExactlyOnceWith({ kind: 'escape' });
  expect(adapter.invoke).not.toHaveBeenCalled();
  dispose();
  expect(adapter.removeListener).toHaveBeenCalledExactlyOnceWith(REMOTE_VIEWER.SYSTEM_KEY, listener);
  await adapter.viewer!.openShortcutPermission!();
  expect(adapter.invoke).toHaveBeenCalledExactlyOnceWith(REMOTE_VIEWER.SHORTCUT_PERMISSION);
});
