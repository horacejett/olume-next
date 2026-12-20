import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { sharedTaskHostPeer } from '@cindy/device-link';
import type { fetchRemoteFileToCache } from '../remote-file-cache.js';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => {
  const registered: string[] = [];
  const ipcMain = {
    _invokeHandlers: new Map<string, Listener>(),
    removeHandler(channel: string) { this._invokeHandlers.delete(channel); },
    handle(channel: string, listener: Listener) {
      if (this._invokeHandlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
      registered.push(channel);
      this._invokeHandlers.set(channel, listener);
    },
  };
  return {
    ipcMain,
    registered,
    window: { id: 7, isDestroyed: () => false, webContents: { send: () => undefined } },
  };
});

const spies = vi.hoisted(() => ({
  assertTrusted: vi.fn(),
  remoteInvoke: vi.fn(),
  invalidated: vi.fn(),
  scope: 'a:1',
  getRemoteFileBrowser: vi.fn(),
  getRemoteSshPool: vi.fn(),
  ensureRemoteHostReady: vi.fn(),
  getRemoteWatchRegistry: vi.fn(),
  fetchRemoteFileToCache: vi.fn<typeof fetchRemoteFileToCache>(async () => '/cache/device-copy'),
  putCachedContent: vi.fn(async (_identity: unknown, ..._rest: unknown[]) => undefined),
  watcherStart: vi.fn(async () => undefined),
  watcherStop: vi.fn(async () => undefined),
}));

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), once: vi.fn() },
  ipcMain: fake.ipcMain,
  BrowserWindow: { fromWebContents: () => fake.window, getAllWindows: () => [] },
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: (event: unknown) => spies.assertTrusted(event),
}));
vi.mock('../../maker-host/runtime-configs.js', () => ({ getRipgrepBinaryPath: () => '/nonexistent/rg' }));
vi.mock('../../device-link/index.js', () => ({ remoteInvoke: spies.remoteInvoke }));
vi.mock('../../device-link/filePeer', () => ({ tryPeerFile: vi.fn() }));
vi.mock('../../device-link/remoteMediaPersistentCache', () => ({ captureRemoteMediaCacheValidity: () => () => {} }));
vi.mock('../../device-link/broadcast-tap', () => ({
  captureDataOwnerBroadcastScope: () => ({ ownerScopeKey: 'guest' }),
  isDataOwnerBroadcastScopeCurrent: () => true,
}));
vi.mock('../../localDb/client/current.js', () => ({ getDbClient: () => ({ drizzle: {} }) }));
vi.mock('../../cindy-media/ingest.js', () => ({ ingestMedia: vi.fn() }));
vi.mock('../../device-link/mediaTransfer.js', () => ({ downloadToFile: vi.fn(), removeRemote: vi.fn() }));
vi.mock('../../device-link/peerAttachmentStore.js', () => ({ discardPeerAttachment: vi.fn(), takePeerAttachment: vi.fn() }));
vi.mock('../../device-link/remoteAttachment.js', () => ({ parseRemoteAttachmentRef: vi.fn() }));
vi.mock('../../remote-ssh/index.js', () => ({
  getRemoteSshPool: (...args: unknown[]) => spies.getRemoteSshPool(...args),
  ensureRemoteHostReady: (...args: unknown[]) => spies.ensureRemoteHostReady(...args),
}));
vi.mock('../remote-deps.js', () => ({
  getRemoteFileBrowser: (...args: unknown[]) => spies.getRemoteFileBrowser(...args),
  disposeRemoteFileBrowser: vi.fn(),
}));
vi.mock('../remote-watch.js', () => ({
  getRemoteWatchRegistry: (...args: unknown[]) => spies.getRemoteWatchRegistry(...args),
}));
vi.mock('../remote-file-cache.js', () => ({
  fetchRemoteFileToCache: spies.fetchRemoteFileToCache,
  findStaleCached: vi.fn(async () => null),
  isInsideCacheDir: () => false,
  putCachedContent: (identity: unknown, ...rest: unknown[]) => spies.putCachedContent(identity, ...rest),
  sweepCacheOnStartup: vi.fn(async () => undefined),
  stageLocalFileToCache: vi.fn(),
  cleanupOwnedUnpersistedStagedChatAttachments: vi.fn(),
}));
vi.mock('../watcher.js', () => ({
  watcherManager: { start: spies.watcherStart, stop: spies.watcherStop },
}));
vi.mock('../chat-download.js', () => ({ downloadChatEntry: vi.fn() }));
vi.mock('../chat-folder-transfer.js', () => ({ uploadChatFolder: vi.fn() }));
vi.mock('../ssh-media.js', () => ({ makeSshAbsChunkExecutor: vi.fn(), makeSshChunkExecutor: vi.fn() }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => spies.scope,
  onAppSessionInvalidated: (listener: () => void) => { spies.invalidated.mockImplementation(listener); },
  getActiveAppSession: () => ({ dataOwnerId: 'owner-a' }),
  isAppSessionBoundaryPending: () => false,
}));

import { registerFileBrowserIpc } from '../index.js';

function sender() {
  return { id: 1, isDestroyed: () => false, send: vi.fn(), on: vi.fn(), once: vi.fn(), removeListener: vi.fn() };
}

function invoke(channel: string, args: unknown): Promise<unknown> {
  const handler = fake.ipcMain._invokeHandlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  return Promise.resolve().then(() => handler({ sender: sender(), senderFrame: {} } as unknown as IpcMainInvokeEvent, args));
}

let workdir: string;

beforeEach(async () => {
  fake.ipcMain._invokeHandlers = new Map();
  fake.registered.length = 0;
  vi.clearAllMocks();
  spies.assertTrusted.mockImplementation(() => undefined);
  spies.getRemoteFileBrowser.mockImplementation(() => ({ request: vi.fn(async () => ({ entries: [] })) }));
  workdir = await mkdtemp(path.join(os.tmpdir(), 'fb-client-mode-'));
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

describe('device HTML preview IPC', () => {
  const guest = sharedTaskHostPeer('shared', 'host');
  const open = (task: string, absPath: string, deviceId = guest) =>
    invoke('maker:html-preview:open', {
      requestId: 'preview', origin: { kind: 'device', deviceId }, workdir: task, absPath,
    }) as Promise<{ url: string }>;

  beforeEach(() => {
    registerFileBrowserIpc();
    spies.fetchRemoteFileToCache.mockImplementation(async (_identity, execute, progress, signal, options) => {
      expect(options?.revalidate).toBe(true);
      const dest = path.join(workdir, 'download');
      await execute(dest, progress, signal);
      return dest;
    });
  });

  afterEach(async () => {
    await invoke('maker:html-preview:cancel', 'preview');
    spies.fetchRemoteFileToCache.mockResolvedValue('/cache/device-copy');
  });

  it.each([
    ['/task', '', true, guest],
    ['/task', 'demo/', true, guest],
    ['/task', '演示/site/', false, guest],
    ['C:/task', 'demo/', false, guest],
    ['C:/task', '演示/site/', true, guest],
    ['/task', 'demo/', true, 'ordinary'],
  ] as const)('loads %s/%sindex.html and its assets (fileRead=%s, %s)', async (task, sub, fileRead, device) => {
    const root = (task + '/' + sub).replace(/\/$/, '');
    const files = new Map([
      ['index.html', '<link href="assets/site.css"><script src="app.js"></script>'],
      ['assets/site.css', 'body { color: green }'],
      ['app.js', 'window.ready = true'],
    ]);
    let revoked = false;
    const reads: string[] = [];
    spies.remoteInvoke.mockImplementation(async (_device, channel, [request]) => {
      if (revoked) throw new Error('[PERMISSION_DENIED]');
      if (channel === 'file-browser:remote-op') {
        if (request.workdir !== (device === guest ? task : root)) throw new Error('[PERMISSION_DENIED]');
        if (request.op === 'caps') return { ok: true, result: { fileRead } };
        const abs = request.workdir + '/' + request.relPath;
        const body = files.get(abs.slice(root.length + 1));
        if (!abs.startsWith(root + '/') || !body) throw new Error('NOT_FOUND');
        if (request.op === 'stat') return { ok: true, result: {
          relPath: request.relPath, type: 'file', size: body.length, mtimeMs: 1,
        } };
        if (request.op === 'fileUrl') return { ok: true, result: {
          ok: true, url: 'xdt-file://open?' + new URLSearchParams({ path: abs, baseDir: request.workdir }),
        } };
      }
      if (channel !== 'device-link:media:fetch') throw new Error('unexpected transfer');
      const params = new URL(request.url).searchParams;
      const absolute = params.get('path')!.replace(/\\/g, '/');
      expect(params.get('baseDir')!.replace(/\\/g, '/')).toBe(root);
      const body = files.get(absolute.slice(root.length + 1))!;
      reads.push(absolute);
      return { ok: true, result: { ossKey: '', size: body.length, inlineBase64: Buffer.from(body).toString('base64') } };
    });
    const { url } = await open(task, root + '/index.html', device);
    const response = await fetch(url, { redirect: 'manual' });
    const headers = { Cookie: response.headers.get('set-cookie')!.split(';')[0] };
    const get = (name: string) => fetch(new URL('/' + name, url), { headers });
    for (const [name, text] of files) expect(await (await get(name)).text()).toContain(text);
    expect(reads).toEqual([...files.keys()].map(name => root + '/' + name));
    expect((await get('..%2fother.html')).status).toBe(404);
    revoked = true;
    expect((await get('late.js')).status).toBe(502);
    for (const [name, text] of files) {
      const repeated = await get(name);
      if (device === guest) {
        expect(repeated.status).toBe(502);
        expect(await repeated.text()).not.toContain(text);
      } else {
        expect(await repeated.text()).toContain(text);
      }
    }
    expect(reads).toHaveLength(3);
  });

  it('rejects paths outside the shared task before sending and rejects mismatched metadata', async () => {
    spies.remoteInvoke.mockResolvedValue({ ok: true, result: {
      relPath: 'other/index.html', type: 'file', size: 1, mtimeMs: 1,
    } });
    await expect(open('/task', '/task-other/index.html')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(spies.remoteInvoke).not.toHaveBeenCalled();
    await expect(open('/task', '/task/site/index.html')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(spies.fetchRemoteFileToCache).not.toHaveBeenCalled();
  });
});
