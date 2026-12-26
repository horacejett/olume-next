import * as appSession from '../../appSessionState.js';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { agentNetMediaDestination, withAgentNetMediaTarget, installAgentNetMediaBackend } from '../agentNetMediaRouting.js';
/**
 * mediaFetch.test.ts — 被控端入方向媒体取件:原始媒体 URL → 本地路径解析 → 上传 OSS。
 * mock cache-store resolver + mediaTransfer + fs,验 scheme 路由 / 路径解析 / 上传委托,
 * 以及图片上传去重缓存(命中复用 / skipCache / 源文件变化 / TTL / 非图片不缓存)。
 */
import os from 'node:os';
import { deliverFiles } from '../../mcp-integrations/deliverFilesCore.js';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const imageResolve = vi.hoisted(() => vi.fn());
const videoResolve = vi.hoisted(() => vi.fn());
const blobResolve = vi.hoisted(() => vi.fn());
vi.mock('../../imageCacheStore.js', () => ({ resolveSafe: imageResolve }));
vi.mock('../../videoCacheStore.js', () => ({ resolveSafe: videoResolve }));
vi.mock('../../cindy-media/blobStore.js', () => ({ resolveSafe: blobResolve }));

const removeRemote = vi.hoisted(() => vi.fn());
const access = vi.hoisted(() => ({ revoked: false, revoke: (() => {}) as (scope: 'all' | { deviceId: string }) => void }));
vi.mock('../remoteControlAccess.js', () => ({
  deviceAccessGeneration: () => 0,
  remoteControlAccessGeneration: () => 0,
  isControllerAccessAllowed: () => !access.revoked,
  onRemoteControlAccessChanged: (listener: typeof access.revoke) => {
    access.revoke = listener;
    return () => { access.revoke = () => {}; };
  },
}));
const uploadLocalFile = vi.hoisted(() => vi.fn());
vi.mock('../mediaTransfer.js', async () => ({
  uploadLocalFile, removeRemote,
  mimeOf: (await import('../mediaMime.js')).mimeOf,
}));

const materializeSshRemoteMedia = vi.hoisted(() => vi.fn());
vi.mock('../../file-browser/ssh-media.js', () => ({ materializeSshRemoteMedia }));

const getSessionFsSnapshot = vi.hoisted(() => vi.fn());
vi.mock('../../localDb/ipc/sessions.js', () => ({ getSessionFsSnapshot }));

const logDebug = vi.hoisted(() => vi.fn());
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), debug: logDebug, warn: vi.fn(), error: vi.fn() }),
}));

const statMock = vi.hoisted(() => vi.fn());
const realpathMock = vi.hoisted(() => vi.fn());
const openMock = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', () => ({ stat: statMock, realpath: realpathMock, open: openMock }));

const assertSharedTaskMedia = vi.hoisted(() => vi.fn());
vi.mock('../sharedTaskMediaAccess.js', () => ({ assertSharedTaskMedia }));

import { fetchLocalMediaToOss, resolveAuthorizedMedia, __testing } from '../mediaFetch.js';
import { runDeviceLinkInvokeContext } from '../invoke-context.js';
import { sharedTaskMediaId } from '../sharedTaskMediaContext.js';
import type { SharedTaskPeerCapture } from '../sharedTaskDispatch.js';

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return 'NO_THROW';
  } catch (e) {
    return (e as Error).message;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  assertSharedTaskMedia.mockReset();
  openMock.mockImplementation(async () => ({
    stat: () => statMock(),
    read: async (bytes: Buffer) => { bytes.fill(7); return { bytesRead: bytes.length }; },
    close: vi.fn(),
  }));
  __testing.uploadCache.clear();
  statMock.mockResolvedValue({ isFile: () => true, size: 42, mtimeMs: 1000 });
  realpathMock.mockImplementation(async (p: string) => p);
  // 默认上传回显 contentType,便于断言 result.mimeType 来源
  uploadLocalFile.mockImplementation(async (_p: string, opts?: { contentType?: string }) => ({
    key: 'cindy/device-link/u/uuid.ext',
    size: 42,
    contentType: opts?.contentType ?? 'application/octet-stream',
  }));
  materializeSshRemoteMedia.mockResolvedValue({
    ok: true,
    cachePath: '/cache/ssh/plot.png',
    sourceVersion: 'ssh-source-a',
    size: 42,
    mime: 'image/png',
    relPath: 'artifacts/plot.png',
  });
  getSessionFsSnapshot.mockResolvedValue({
    workingDir: '/home/u/proj',
    permissionMode: 'default',
    planModeEnabled: false,
    remoteHostId: 'host-1',
  });
});

describe('same-account absolute file export', () => {
  const url = 'xdt-file://open?path=' + encodeURIComponent(path.resolve('work/video.mp4'));
  const size = Math.round(162.92 * 1024 * 1024);
  const file = { size, key: 'video', contentType: 'video/mp4' };
  const invoke = (arg: unknown, peer = 'phone') => withAgentNetMediaTarget(peer, () => fetchLocalMediaToOss(arg));
  const control = (transferId: string, action = 'status', peer?: string) => invoke({ fileExport: { action, transferId } }, peer);
  const start = async () => {
    const metadata = await invoke({ url, prepareOnly: true, metadataOnly: true });
    expect(metadata.supportsFileExport).toBe(true);
    const job = await invoke({ url, fileExport: { action: 'start', version: metadata.version } });
    expect(job.transferId).toBeTruthy();
    return { id: job.transferId!, metadata };
  };
  beforeEach(() => {
    vi.useFakeTimers();
    access.revoked = false;
    statMock.mockResolvedValue({ isFile: () => true, size, mtimeMs: 1000 });
    uploadLocalFile.mockResolvedValue(file);
  });
  it('holds each poll briefly and transfers ownership once, only to the initiating device', async () => {
    uploadLocalFile.mockImplementationOnce(async (_, options) => {
      for (let i = 1; i <= 7; i++) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        options.onProgress(Math.floor(size * i / 7));
      }
      return file;
    });
    const { id, metadata } = await start();
    await expect(control(id, 'status', 'other')).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
    for (let i = 1; i <= 6; i++) {
      const pending = control(id);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toMatchObject({ transferId: id, uploaded: Math.floor(size * i / 7), ossKey: '' });
    }
    const pending = control(id);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toMatchObject({ size, version: metadata.version, ossKey: file.key, mimeType: 'video/mp4' });
    await control(id, 'accept');
    await expect(control(id)).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
    expect(uploadLocalFile).toHaveBeenCalledOnce();
    expect(removeRemote).not.toHaveBeenCalled();
  });
  it.each(['cancel', 'expire', 'revoke', 'switch', 'logout', 'disable', 'stall'])('aborts outstanding work on %s', async reason => {
    uploadLocalFile.mockImplementationOnce(async (_, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const { id } = await start();
    const { signal } = uploadLocalFile.mock.calls[0][1];
    if (reason === 'cancel') await control(id, 'cancel');
    if (reason === 'expire') await vi.advanceTimersByTimeAsync(60_000);
    if (reason === 'revoke') {
      access.revoke({ deviceId: 'unrelated' });
      expect(signal.aborted).toBe(false);
      access.revoke({ deviceId: 'phone' });
    }
    if (reason === 'logout') {
      const end = appSession.beginAppSessionBoundary();
      end();
    }
    if (reason === 'disable') access.revoke('all');
    if (reason === 'switch') {
      const owner = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('other');
      try { await expect(control(id)).rejects.toThrow('DEVICE_LINK_SCOPE_CHANGED'); }
      finally { owner.mockRestore(); }
    }
    if (reason === 'stall') {
      for (let i = 0; i < 17; i++) {
        const pending = control(id);
        await vi.advanceTimersByTimeAsync(5000);
        await pending;
      }
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(signal.aborted).toBe(true);
    await expect(control(id)).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
  });
  it('discards a late result after the session boundary before any new poll', async () => {
    let finish!: (result: typeof file) => void;
    uploadLocalFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { id } = await start();
    const end = appSession.beginAppSessionBoundary();
    try {
      expect(uploadLocalFile.mock.calls[0][1].signal.aborted).toBe(true);
      finish(file);
      await vi.advanceTimersByTimeAsync(0);
      expect(removeRemote).toHaveBeenCalledExactlyOnceWith(file.key, expect.any(Function));
    } finally {
      end();
    }
    await expect(control(id)).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
  });

  it('keeps ordinary, shared and out-of-range prepares out of the export protocol', async () => {
    const prepare = { url, prepareOnly: true, metadataOnly: true };
    expect(await fetchLocalMediaToOss(prepare)).not.toHaveProperty('supportsFileExport');
    expect(await invoke(prepare, sharedTaskHostPeer('task', 'phone'))).not.toHaveProperty('supportsFileExport');
    expect(await invoke({ ...prepare, url: url.replace('open?', 'local?') })).not.toHaveProperty('supportsFileExport');
    statMock.mockResolvedValue({ isFile: () => true, size: 2 * 1024 ** 3 + 1, mtimeMs: 1000 });
    expect(await invoke(prepare)).not.toHaveProperty('supportsFileExport');
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('revalidates the authorized version at acceptance even after a successful poll', async () => {
    const { id } = await start();
    expect((await control(id)).ossKey).toBe(file.key);
    statMock.mockResolvedValue({ isFile: () => true, size, mtimeMs: 2000 });
    await expect(control(id, 'accept')).rejects.toThrow('FILE_PEER_CHANGED');
    expect(removeRemote).toHaveBeenCalledOnce();
  });
  it.each(['changed', 'redirected', 'truncated', 'unclaimed', 'revoked'])('discards %s objects before handoff', async reason => {
    if (reason === 'truncated') uploadLocalFile.mockResolvedValueOnce({ ...file, size: size - 1 });
    const { id } = await start();
    if (reason === 'changed') statMock.mockResolvedValue({ isFile: () => true, size, mtimeMs: 2000 });
    if (reason === 'redirected') realpathMock.mockResolvedValue(path.resolve('work/other.mp4'));
    if (reason === 'revoked') access.revoked = true;
    if (reason === 'unclaimed') {
      expect((await control(id)).ossKey).toBe(file.key);
      await vi.advanceTimersByTimeAsync(60_000);
    } else await expect(control(id)).rejects.toThrow(/FILE_PEER_CHANGED|ACCESS_REVOKED/);
    expect(removeRemote).toHaveBeenCalledExactlyOnceWith(file.key, expect.any(Function));
  });
  it('does not start for SSH, shared guests, videoCompat, changed versions or undersized files', async () => {
    const fileExport = { action: 'start', version: '0'.repeat(64) };
    await expect(invoke({ url: url + '&sessionId=s&remoteHostId=h&workdir=w', fileExport })).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
    await expect(invoke({ url, fileExport }, sharedTaskHostPeer('shared', 'phone'))).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
    await expect(invoke({ url, videoCompat: 'mp4', fileExport })).rejects.toThrow('FILE_EXPORT_UNAVAILABLE');
    expect(await invoke({ url, prepareOnly: true, metadataOnly: true, videoCompat: 'mp4' })).not.toHaveProperty('supportsFileExport');
    await expect(invoke({ url, fileExport })).rejects.toThrow('FILE_PEER_CHANGED');
    statMock.mockResolvedValue({ isFile: () => true, size: 42, mtimeMs: 1000 });
    expect(await invoke({ url, prepareOnly: true })).not.toHaveProperty('supportsFileExport');
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });
});

it('reports a missing Host source without uploading or exposing its filesystem path', async () => {
  imageResolve.mockReturnValue({ absPath: '/private/missing.png', mimeType: 'image/png' });
  statMock.mockRejectedValueOnce(Object.assign(new Error('ENOENT /private/missing.png'), { code: 'ENOENT' }));
  await expect(fetchLocalMediaToOss({ url: 'xdt-image://s/missing.png' })).rejects.toThrow('[MEDIA_SOURCE_MISSING] Media source is missing on this Host');
  expect(uploadLocalFile).not.toHaveBeenCalled();
});

afterEach(() => {
  __testing.setThumbnailRenderer(null);
  vi.useRealTimers();
});

it.each(['metadata', 'content'])('does not cache an OSS upload when source %s changed during upload', async (change) => {
  const url = 'xdt-file://local?path=' + encodeURIComponent(path.resolve('work/report.pdf'));
  let content = 7;
  openMock.mockImplementation(async () => ({
    stat: () => statMock(),
    read: async (bytes: Buffer) => { bytes.fill(content); return { bytesRead: bytes.length }; },
    close: vi.fn(),
  }));
  uploadLocalFile.mockImplementation(async () => {
    if (change === 'metadata') statMock.mockResolvedValue({ isFile: () => true, size: 42, mtimeMs: 2000 });
    else content = 9;
    return { key: 'changed-source', size: 42, contentType: 'application/pdf' };
  });
  const result = await fetchLocalMediaToOss({ url });
  expect(result.ossKey).toBe('changed-source');
  expect(result.version).toBeUndefined();
});

describe('fetchLocalMediaToOss — scheme 路由', () => {
  const sharedTask: SharedTaskPeerCapture = {
    author: { sharedTaskId: 'shared', sessionId: 'task', memberId: 'guest', accountId: 'user', displayName: 'Guest' },
    isCurrent: () => true,
    authorize: () => true,
  };
  const shared = <T>(work: () => T) => runDeviceLinkInvokeContext({
    controllerDeviceId: 'guest-device', channel: 'device-link:media:fetch', sharedTask,
  }, work);

  it('checks task authorization in the shared resolver before inline reads or file transfer', async () => {
    assertSharedTaskMedia.mockRejectedValue(new Error('[PERMISSION_DENIED] Outside shared task'));
    const arg = { url: 'xdt-image://other/a.png', prepareOnly: true };
    await expect(shared(() => resolveAuthorizedMedia(arg, 1024))).rejects.toThrow('PERMISSION_DENIED');
    await expect(shared(() => fetchLocalMediaToOss(arg))).rejects.toThrow('PERMISSION_DENIED');
    expect(imageResolve).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  // Regression: the outside-file exception must survive materialization, while
  // still pinning a single canonical file rather than opening its whole directory.
  it('materializes exactly the referenced outside file and rejects a changed target', async () => {
    const file = path.resolve('deliveries/report.pdf');
    const arg = { url: 'xdt-file://local?path=' + encodeURIComponent(file) };
    assertSharedTaskMedia.mockResolvedValue({ file });
    await expect(shared(() => resolveAuthorizedMedia(arg))).resolves.toMatchObject({ absPath: file });
    realpathMock.mockResolvedValue(path.resolve('deliveries/private.pdf'));
    await expect(shared(() => fetchLocalMediaToOss(arg))).rejects.toThrow('PERMISSION_DENIED');
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('preserves upload size limits and isolates shared-task upload cache', async () => {
    const url = 'xdt-file://local?path=' + encodeURIComponent(path.resolve('work/a.png')) + '&maxBytes=100';
    let scope: string | undefined;
    uploadLocalFile.mockImplementation(async () => {
      scope = sharedTaskMediaId();
      return { key: 'shared-key', size: 42, contentType: 'image/png' };
    });
    await shared(() => fetchLocalMediaToOss({ url }));
    expect(scope).toBe('shared');
    expect(uploadLocalFile).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ maxBytes: 100 }));
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    const image = { url: 'xdt-image://task/a.png' };
    await fetchLocalMediaToOss(image);
    await shared(() => fetchLocalMediaToOss(image));
    await shared(() => fetchLocalMediaToOss(image));
    expect(uploadLocalFile).toHaveBeenCalledTimes(3);
    expect(scope).toBe('shared');
  });

  it.each([0, 65_536, 65_537])(
    'prepares %s bytes inline only within the shared limit',
    async (size) => {
      const read = vi.fn(async (buffer: Buffer) => {
        buffer.fill(7);
        return { bytesRead: buffer.length };
      });
      const close = vi.fn();
      openMock.mockResolvedValue({
        stat: async () => ({ isFile: () => true, size, mtimeMs: 1 }),
        read,
        close,
      });
      imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
      const result = await fetchLocalMediaToOss({
        url: 'xdt-image://sess/a.png',
        prepareOnly: true,
      });
      if (size <= 65_536)
        expect(Buffer.from(result.inlineBase64!, 'base64')).toEqual(Buffer.alloc(size, 7));
      else {
        expect(result.transferRequired).toBe(true);
        expect(read).not.toHaveBeenCalled();
      }
      expect(uploadLocalFile).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
      expect(logDebug.mock.calls.flat().join('\n')).not.toMatch(/xdt-|path=|\/cache\//);
    },
  );
  it('returns only authorized metadata for small files when requested', async () => {
    const read = vi.fn(), close = vi.fn();
    openMock.mockResolvedValue({ stat: async () => ({ isFile: () => true, size: 5, mtimeMs: 1 }), read, close });
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    const result = await fetchLocalMediaToOss({ url: 'xdt-image://sess/a.png', prepareOnly: true, metadataOnly: true });
    expect(result).toMatchObject({ size: 5, transferRequired: true, version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(result.inlineBase64).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(uploadLocalFile).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
  it('revalidates source identity without reading/uploading bytes, including restored mtime', async () => {
    let ctimeMs = 1;
    const read = vi.fn();
    openMock.mockResolvedValue({
      stat: async () => ({ isFile: () => true, size: 100_000, mtimeMs: 1, ctimeMs, ino: 2, dev: 3 }),
      read, close: vi.fn(),
    });
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    const args = { url: 'xdt-image://sess/a.png', prepareOnly: true };
    const first = await fetchLocalMediaToOss(args);
    expect(first.version).toMatch(/^[a-f0-9]{64}$/);
    expect((await fetchLocalMediaToOss(args)).version).toBe(first.version);
    ctimeMs++;
    expect((await fetchLocalMediaToOss(args)).version).not.toBe(first.version);
    expect(read).not.toHaveBeenCalled(); expect(uploadLocalFile).not.toHaveBeenCalled();
  });
  it('xdt-image:// → imageCacheStore.resolveSafe,mime 透传给上传', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    const r = await fetchLocalMediaToOss({ url: 'xdt-image://sess/a.png' });
    expect(imageResolve).toHaveBeenCalledWith('xdt-image://sess/a.png');
    expect(uploadLocalFile).toHaveBeenCalledWith('/cache/a.png', { contentType: 'image/png' });
    expect(r).toEqual({ ossKey: 'cindy/device-link/u/uuid.ext', mimeType: 'image/png', size: 42 });
  });

  it.each([5, 100_000])('keeps SSH version stable across LRU touches and cache relocation (%s bytes)', async (size) => {
    let clock = 1;
    let sourceVersion = 'remote-version-a';
    let cachePath = path.join(os.tmpdir(), 'ssh-version-a.png');
    materializeSshRemoteMedia.mockImplementation(async () => ({
      ok: true, cachePath, sourceVersion, size, mime: 'image/png', relPath: 'artifacts/plot.png',
    }));
    openMock.mockResolvedValue({
      stat: async () => ({ isFile: () => true, size, mtimeMs: clock++, ctimeMs: clock++, ino: clock++, dev: 1 }),
      read: async (bytes: Buffer) => { bytes.fill(7); return { bytesRead: bytes.length }; },
      close: vi.fn(),
    });
    const args = { url: 'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fartifacts%2Fplot.png&sessionId=session-ssh&remoteHostId=host-1&workdir=%2Fhome%2Fu%2Fproj', prepareOnly: true };
    const first = await fetchLocalMediaToOss(args);
    expect(first.version).toMatch(/^[a-f0-9]{64}$/);
    expect((await fetchLocalMediaToOss(args)).version).toBe(first.version);
    cachePath = path.join(os.tmpdir(), 'ssh-version-b.png');
    expect((await fetchLocalMediaToOss(args)).version).toBe(first.version);
    sourceVersion = 'remote-version-b';
    expect((await fetchLocalMediaToOss(args)).version).not.toBe(first.version);
  });

  it('xdt-video:// → videoCacheStore.resolveSafe', async () => {
    videoResolve.mockReturnValue({ absPath: '/cache/v.mp4', mimeType: 'video/mp4' });
    const r = await fetchLocalMediaToOss({ url: 'xdt-video://sess/v.mp4' });
    expect(videoResolve).toHaveBeenCalledWith('xdt-video://sess/v.mp4');
    expect(r.mimeType).toBe('video/mp4');
  });

  it('xdt-file://local/?path= → 绝对路径,mime 由上传按 ext 推断(extHint 取请求扩展名)', async () => {
    const filePath = path.resolve('/tmp/x.pdf');
    await fetchLocalMediaToOss({ url: 'xdt-file://local/?path=%2Ftmp%2Fx.pdf' });
    expect(uploadLocalFile).toHaveBeenCalledWith(filePath, { extHint: '.pdf' });
    expect(imageResolve).not.toHaveBeenCalled();
    expect(videoResolve).not.toHaveBeenCalled();
  });

  it('xdt-audio://local/?path= → 同 file', async () => {
    const audioPath = path.resolve('/tmp/s.mp3');
    await fetchLocalMediaToOss({ url: 'xdt-audio://local/?path=%2Ftmp%2Fs.mp3' });
    expect(uploadLocalFile).toHaveBeenCalledWith(audioPath, { extHint: '.mp3' });
  });

  it('SSH xdt-file → 远程磁盘缓存→上传，不触发本机 realpath', async () => {
    const url =
      'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fartifacts%2Fplot.png' +
      '&sessionId=session-ssh&remoteHostId=host-1&workdir=%2Fhome%2Fu%2Fproj&v=message-1';
    const result = await fetchLocalMediaToOss({ url });

    expect(getSessionFsSnapshot).toHaveBeenCalledWith('session-ssh');
    // 不带 baseDir / maxBytes 的普通媒体取件:limits 必须是 undefined,
    // 不能凑一个空对象出来(那会让 materialize 侧分不清"没要求"与"要求为空")。
    expect(materializeSshRemoteMedia).toHaveBeenCalledWith(
      { remoteHostId: 'host-1', workdir: '/home/u/proj' },
      url,
      undefined,
      undefined,
    );
    expect(realpathMock).not.toHaveBeenCalled();
    expect(uploadLocalFile).toHaveBeenCalledWith('/cache/ssh/plot.png', {
      contentType: 'image/png',
    });
    expect(result).toEqual({
      ossKey: 'cindy/device-link/u/uuid.ext',
      mimeType: 'image/png',
      size: 42,
      version: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('SSH 远程图片复用本地缓存文件生成 inline 缩略图', async () => {
    __testing.setThumbnailRenderer(async (p) => {
      expect(p).toBe('/cache/ssh/plot.png');
      return Buffer.from([7, 8]);
    });
    const url =
      'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fartifacts%2Fplot.png' +
      '&sessionId=session-ssh&remoteHostId=host-1&workdir=%2Fhome%2Fu%2Fproj';
    const result = await fetchLocalMediaToOss({ url, thumbnail: true });

    expect(result.inlineBase64).toBe(Buffer.from([7, 8]).toString('base64'));
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });
});

describe('fetchLocalMediaToOss — 校验', () => {
  it('缺 url → 抛错', async () => {
    expect(await codeOf(() => fetchLocalMediaToOss({}))).toMatch(/缺少 url/);
    expect(await codeOf(() => fetchLocalMediaToOss(null))).toMatch(/缺少 url/);
  });
  it('不支持的 scheme → 抛错', async () => {
    expect(await codeOf(() => fetchLocalMediaToOss({ url: 'https://x/y.png' }))).toMatch(/不支持/);
    expect(await codeOf(() => fetchLocalMediaToOss({ url: 'xdt-model://s/m.glb' }))).toMatch(
      /不支持/,
    );
  });
  it('file path 非绝对 → 抛错,不上传', async () => {
    expect(
      await codeOf(() => fetchLocalMediaToOss({ url: 'xdt-file://local/?path=rel.png' })),
    ).toMatch(/绝对路径/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });
  it('file 缺 path → 抛错', async () => {
    expect(await codeOf(() => fetchLocalMediaToOss({ url: 'xdt-file://local/' }))).toMatch(
      /缺少 path/,
    );
  });
  it.each([
    'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fa.png&remoteHostId=host-1',
    'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fa.png&workdir=%2Fhome%2Fu%2Fproj',
    'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fa.png&sessionId=session-ssh&remoteHostId=&workdir=',
    'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fa.png&remoteHostId=host-1&workdir=%2Fhome%2Fu%2Fproj',
  ])('SSH 参数缺失或为空 → 拒绝且不回落本机路径（%s）', async (url) => {
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/SSH 媒体参数不完整/);
    expect(materializeSshRemoteMedia).not.toHaveBeenCalled();
    expect(realpathMock).not.toHaveBeenCalled();
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });
  it('SSH session 不存在 → 拒绝且不触碰远端文件服务', async () => {
    getSessionFsSnapshot.mockResolvedValueOnce(null);
    const url =
      'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fa.png' +
      '&sessionId=missing&remoteHostId=host-1&workdir=%2Fhome%2Fu%2Fproj';
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/会话不存在/);
    expect(materializeSshRemoteMedia).not.toHaveBeenCalled();
  });
  it('本地 session 不能授权 SSH 媒体取件', async () => {
    getSessionFsSnapshot.mockResolvedValueOnce({
      workingDir: '/repo',
      permissionMode: 'default',
      planModeEnabled: false,
      remoteHostId: null,
    });
    const url =
      'xdt-file://open?path=%2Frepo%2Fa.png' +
      '&sessionId=session-local&remoteHostId=host-1&workdir=%2Frepo';
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/不是有效的 SSH 会话/);
    expect(materializeSshRemoteMedia).not.toHaveBeenCalled();
  });
  it.each([
    ['other-host', '/home/u/proj'],
    ['host-1', '/'],
  ])('SSH URL host/workdir 与会话记录不一致 → 拒绝（%s, %s）', async (remoteHostId, workdir) => {
    const url =
      'xdt-file://open?path=%2Fhome%2Fu%2Fproj%2Fa.png' +
      `&sessionId=session-ssh&remoteHostId=${encodeURIComponent(remoteHostId)}` +
      `&workdir=${encodeURIComponent(workdir)}`;
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/上下文与会话记录不一致/);
    expect(materializeSshRemoteMedia).not.toHaveBeenCalled();
  });
  it('SSH materialize 拒绝 → 保留状态语义且不上传', async () => {
    materializeSshRemoteMedia.mockResolvedValueOnce({
      ok: false,
      status: 403,
      message: '媒体路径不在 SSH 会话工作目录内',
    });
    const url =
      'xdt-file://open?path=%2Ftmp%2Fa.png' +
      '&sessionId=session-ssh&remoteHostId=host-1&workdir=%2Fhome%2Fu%2Fproj';
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/SSH 媒体取回失败（403）/);
    expect(realpathMock).not.toHaveBeenCalled();
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });
});

describe('fetchLocalMediaToOss — 敏感目录黑名单(与 xdt-file 协议同边界)', () => {
  const sshPng = path.join(os.homedir(), '.ssh', 'id_rsa.png');

  it('realpath 落在敏感目录 → 拒绝取件,不上传', async () => {
    const url = `xdt-file://local/?path=${encodeURIComponent(sshPng)}`;
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/敏感目录/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('symlink 逃逸进敏感目录(realpath 后命中)→ 拒绝', async () => {
    realpathMock.mockResolvedValue(sshPng); // /tmp/innocent.png 实为 ~/.ssh 内文件的 symlink
    const url = 'xdt-file://local/?path=%2Ftmp%2Finnocent.png';
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/敏感目录/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('字面路径命中敏感目录但 realpath 指向别处(后建 symlink 根)→ 仍拒绝', async () => {
    realpathMock.mockResolvedValue(path.resolve('/mnt/secrets/id_rsa.png'));
    const url = `xdt-file://local/?path=${encodeURIComponent(sshPng)}`;
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/敏感目录/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('文件不存在(realpath ENOENT)→ 拒绝', async () => {
    realpathMock.mockRejectedValue(new Error('ENOENT'));
    const url = 'xdt-file://local/?path=%2Ftmp%2Fmissing.png';
    expect(await codeOf(() => fetchLocalMediaToOss({ url }))).toMatch(/不存在或不可读/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('正常路径放行,上传使用 realpath 结果(关 TOCTOU 窗口),ext 取请求路径', async () => {
    const realTarget = path.resolve('/mnt/vol/real.pdf');
    realpathMock.mockResolvedValue(realTarget);
    await fetchLocalMediaToOss({ url: 'xdt-file://local/?path=%2Ftmp%2Fx.pdf' });
    // 字节读 realpath,但语义扩展名取请求路径(此处两者一致)
    expect(uploadLocalFile).toHaveBeenCalledWith(realTarget, { extHint: '.pdf' });
  });

  it('symlink 目标扩展名不同 → 上传按请求 URL 的扩展名(不因 realpath 目标退成 octet-stream)', async () => {
    // 请求 foo.mp3,realpath 落到无扩展名(或异扩展名)的真实目标
    realpathMock.mockResolvedValue(path.resolve('/mnt/blobstore/abc123'));
    await fetchLocalMediaToOss({ url: 'xdt-file://local/?path=%2Ftmp%2Ffoo.mp3' });
    expect(uploadLocalFile).toHaveBeenCalledWith(path.resolve('/mnt/blobstore/abc123'), {
      extHint: '.mp3',
    });
  });

  it('xdt-image://(app 缓存解析)不经黑名单 realpath 校验', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    await fetchLocalMediaToOss({ url: 'xdt-image://sess/a.png' });
    expect(realpathMock).not.toHaveBeenCalled();
  });
});

describe('fetchLocalMediaToOss — 图片上传去重', () => {
  const IMAGE_URL = 'xdt-image://sess/a.png';

  function nextUploadKey(key: string) {
    uploadLocalFile.mockImplementation(async (_p: string, opts?: { contentType?: string }) => ({
      key,
      size: 42,
      contentType: opts?.contentType ?? 'application/octet-stream',
    }));
  }

  beforeEach(() => {
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
  });

  it('mtime/size 未变、TTL 内 → 复用上次 ossKey,不重复上传', async () => {
    const first = await fetchLocalMediaToOss({ url: IMAGE_URL });
    nextUploadKey('key-2');
    const second = await fetchLocalMediaToOss({ url: IMAGE_URL });
    expect(second).toEqual({ ossKey: first.ossKey, mimeType: 'image/png', size: 42 });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('skipCache → 强制重传并刷新缓存', async () => {
    await fetchLocalMediaToOss({ url: IMAGE_URL });
    nextUploadKey('key-2');
    const forced = await fetchLocalMediaToOss({ url: IMAGE_URL, skipCache: true });
    expect(forced.ossKey).toBe('key-2');
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
    // 重传后的新 key 进缓存,后续正常请求直接命中
    nextUploadKey('key-3');
    const after = await fetchLocalMediaToOss({ url: IMAGE_URL });
    expect(after.ossKey).toBe('key-2');
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
  });

  it('源文件 mtime 变化 → 缓存失效重传', async () => {
    await fetchLocalMediaToOss({ url: IMAGE_URL });
    statMock.mockResolvedValue({ isFile: () => true, size: 42, mtimeMs: 2000 });
    nextUploadKey('key-2');
    const changed = await fetchLocalMediaToOss({ url: IMAGE_URL });
    expect(changed.ossKey).toBe('key-2');
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
  });

  it('TTL 过期 → 重传', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    await fetchLocalMediaToOss({ url: IMAGE_URL });
    vi.setSystemTime(__testing.UPLOAD_CACHE_TTL_MS + 1);
    nextUploadKey('key-2');
    const expired = await fetchLocalMediaToOss({ url: IMAGE_URL });
    expect(expired.ossKey).toBe('key-2');
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
  });

  it('非图片(xdt-video://)永不缓存', async () => {
    videoResolve.mockReturnValue({ absPath: '/cache/v.mp4', mimeType: 'video/mp4' });
    await fetchLocalMediaToOss({ url: 'xdt-video://sess/v.mp4' });
    await fetchLocalMediaToOss({ url: 'xdt-video://sess/v.mp4' });
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
    expect(__testing.uploadCache.size).toBe(0);
    expect(statMock).not.toHaveBeenCalled();
  });

  it.each([
    ['mp3', 'audio/mpeg'],
    ['mp4', 'video/mp4'],
  ])('uploads a fresh object when reopening managed %s', async (ext, mimeType) => {
    const url = `cindy-media://blobs/${'a'.repeat(64)}.${ext}`;
    blobResolve.mockReturnValue({ absPath: `/blobs/source.${ext}`, mimeType });
    nextUploadKey('first-key');
    await expect(fetchLocalMediaToOss({ url })).resolves.toMatchObject({ ossKey: 'first-key', mimeType });
    nextUploadKey('fresh-key');
    await expect(fetchLocalMediaToOss({ url })).resolves.toMatchObject({ ossKey: 'fresh-key', mimeType });
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
    expect(__testing.uploadCache.size).toBe(0);
  });

  it('reuses the uploaded object for a managed image', async () => {
    const url = `cindy-media://blobs/${'a'.repeat(64)}.png`;
    blobResolve.mockReturnValue({ absPath: '/blobs/source.png', mimeType: 'image/png' });
    nextUploadKey('image-key');
    await fetchLocalMediaToOss({ url });
    nextUploadKey('unused-key');
    await expect(fetchLocalMediaToOss({ url })).resolves.toMatchObject({ ossKey: 'image-key' });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('超出条目上限 FIFO 淘汰最旧', async () => {
    for (let i = 0; i < __testing.UPLOAD_CACHE_MAX + 1; i += 1) {
      imageResolve.mockReturnValue({ absPath: `/cache/${i}.png`, mimeType: 'image/png' });
      nextUploadKey(`key-${i}`);
      await fetchLocalMediaToOss({ url: `xdt-image://sess/${i}.png` });
    }
    expect(__testing.uploadCache.size).toBe(__testing.UPLOAD_CACHE_MAX);
    expect(__testing.uploadCache.has('xdt-image://sess/0.png')).toBe(false);
    expect(__testing.uploadCache.has(`xdt-image://sess/${__testing.UPLOAD_CACHE_MAX}.png`)).toBe(
      true,
    );
  });
});

it('retains the path budget at the uploader after authorization', async () => {
  await fetchLocalMediaToOss({ url: 'xdt-file://local/?path=%2Fabs%2Fx.pdf&maxBytes=100' });
  expect(uploadLocalFile).toHaveBeenCalledWith(
    path.resolve('/abs/x.pdf'),
    expect.objectContaining({ maxBytes: 100 }),
  );
});

describe('__testing.parsePathQuery', () => {
  it('POSIX / Windows 绝对路径放行', () => {
    expect(__testing.parsePathQuery('xdt-file://local/?path=%2Fabs%2Fx.pdf')).toBe(
      path.resolve('/abs/x.pdf'),
    );
    expect(__testing.parsePathQuery('xdt-file://local/?path=C%3A%5Cusers%5Cx.pdf')).toMatch(
      /x\.pdf$/,
    );
  });
});

describe('thumbnail inline 回包', () => {
  afterEach(() => {
    __testing.setThumbnailRenderer(null);
  });

  it('prepareOnly:true + thumbnail:true 缩略图超内联上限时返回 transferRequired 供 filePeer 预览传输而不提前上传 OSS', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/huge-thumb.png', mimeType: 'image/png' });
    statMock.mockResolvedValue({ isFile: () => true, size: 500_000, mtimeMs: 1000 });
    __testing.setThumbnailRenderer(async () => Buffer.alloc(__testing.THUMB_INLINE_MAX_BYTES + 1));
    const out = await fetchLocalMediaToOss({
      url: 'xdt-image://sess/huge-thumb.png',
      prepareOnly: true,
      thumbnail: true,
    });
    expect(out.transferRequired).toBe(true);
    expect(out.ossKey).toBe('');
    expect(out.size).toBe(500_000);
    expect(out.version).toMatch(/^[a-f0-9]{64}$/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('图片 + thumbnail:true → 缩略图 inline base64 回包,不上传 OSS', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    __testing.setThumbnailRenderer(async () => Buffer.from([1, 2, 3]));
    const out = await fetchLocalMediaToOss({ url: 'xdt-image://sess/a.png', thumbnail: true });
    expect(out).toEqual({
      ossKey: '',
      mimeType: 'image/webp',
      size: 3,
      inlineBase64: Buffer.from([1, 2, 3]).toString('base64'),
    });
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('渲染失败 / 放弃(null)/ 产物超限 → 回落原图上传路径', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });

    __testing.setThumbnailRenderer(async () => {
      throw new Error('sharp boom');
    });
    let out = await fetchLocalMediaToOss({ url: 'xdt-image://sess/a.png', thumbnail: true });
    expect(out.inlineBase64).toBeUndefined();
    expect(out.ossKey).not.toBe('');

    __testing.setThumbnailRenderer(async () => null);
    out = await fetchLocalMediaToOss({
      url: 'xdt-image://sess/a.png',
      thumbnail: true,
      skipCache: true,
    });
    expect(out.inlineBase64).toBeUndefined();

    __testing.setThumbnailRenderer(async () => Buffer.alloc(__testing.THUMB_INLINE_MAX_BYTES + 1));
    out = await fetchLocalMediaToOss({
      url: 'xdt-image://sess/a.png',
      thumbnail: true,
      skipCache: true,
    });
    expect(out.inlineBase64).toBeUndefined();
    expect(uploadLocalFile).toHaveBeenCalledTimes(3);
  });

  it('gif 动图不缩(静帧是语义损失),直接原图路径', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/anim.gif', mimeType: 'image/gif' });
    const renderer = vi.fn(async () => Buffer.from([1]));
    __testing.setThumbnailRenderer(renderer);
    const out = await fetchLocalMediaToOss({ url: 'xdt-image://sess/anim.gif', thumbnail: true });
    expect(renderer).not.toHaveBeenCalled();
    expect(out.inlineBase64).toBeUndefined();
  });

  it('xdt-file 无 mime 时按扩展名判定可缩', async () => {
    __testing.setThumbnailRenderer(async () => Buffer.from([9]));
    const out = await fetchLocalMediaToOss({
      url: 'xdt-file://local/?path=%2Fabs%2Fshot.PNG',
      thumbnail: true,
    });
    expect(out.inlineBase64).toBe(Buffer.from([9]).toString('base64'));
  });
});

describe('thumbnail 护栏(输入体量 + 渲染超时)', () => {
  afterEach(() => {
    __testing.setThumbnailRenderer(null);
    vi.useRealTimers();
  });

  it('输入超过 48MB 上限 → 不调渲染器,直接原图路径', async () => {
    imageResolve.mockReturnValue({ absPath: '/cache/huge.png', mimeType: 'image/png' });
    statMock.mockResolvedValue({ isFile: () => true, size: __testing.THUMB_INPUT_MAX_BYTES + 1, mtimeMs: 1 });
    const renderer = vi.fn(async () => Buffer.from([1]));
    __testing.setThumbnailRenderer(renderer);
    const out = await fetchLocalMediaToOss({ url: 'xdt-image://sess/huge.png', thumbnail: true });
    expect(renderer).not.toHaveBeenCalled();
    expect(out.inlineBase64).toBeUndefined();
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('渲染超时 → 回退原图路径,invoke 不被挂住', async () => {
    vi.useFakeTimers();
    imageResolve.mockReturnValue({ absPath: '/cache/slow.png', mimeType: 'image/png' });
    statMock.mockResolvedValue({ isFile: () => true, size: 1000, mtimeMs: 1 });
    __testing.setThumbnailRenderer(
      () =>
        new Promise(() => {
          /* 永不 resolve,模拟 sharp 卡死 */
        }),
    );
    const pending = fetchLocalMediaToOss({
      url: 'xdt-image://sess/slow.png',
      thumbnail: true,
      skipCache: true,
    });
    await vi.advanceTimersByTimeAsync(__testing.THUMB_RENDER_TIMEOUT_MS + 1);
    const out = await pending;
    expect(out.inlineBase64).toBeUndefined();
    expect(out.ossKey).not.toBe('');
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });
});

/**
 * HTML 资源透传带来的两道服务端强制约束(review P1 security / P2)。
 *
 * 为什么必须在被控端判:控制端的词法 `..` 校验只保证**词法**子树 —— 产物目录里若有指向
 * 目录外的软链,词法路径完全合法,而原实现 realpath 后只比对全局敏感目录 blocklist,于是
 * blocklist 之外的用户文件会被取回、内联进不可信页面;大小同理,控制端拿到 `media.size`
 * 时字节已经上传完 OSS(SSH 还先整份拉进 Desktop 缓存),流量已经花掉。
 */
describe('fetchLocalMediaToOss — baseDir / maxBytes 服务端强制约束', () => {
  const urlFor = (p: string, q = ''): string =>
    `xdt-file://local/?path=${encodeURIComponent(p)}${q}`;

  it('资源 realpath 落在 baseDir realpath 子树内 → 放行', async () => {
    realpathMock.mockImplementation(async (p: string) => p);
    await fetchLocalMediaToOss({
      url: urlFor('/proj/out/assets/a.png', `&baseDir=${encodeURIComponent('/proj/out')}`),
    });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('资源就是 baseDir 自己(相等)→ 放行', async () => {
    realpathMock.mockImplementation(async (p: string) => p);
    await fetchLocalMediaToOss({
      url: urlFor('/proj/out', `&baseDir=${encodeURIComponent('/proj/out')}`),
    });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('产物目录里的软链指向 baseDir 之外 → 拒绝,且不上传(词法校验挡不住的那条)', async () => {
    // 请求路径 /proj/out/leak.png 词法完全合法(无 `..`),realpath 却落在别的用户目录;
    // 该目录不在敏感目录 blocklist 里,所以只有 baseDir 包含判定能挡住。
    realpathMock.mockImplementation(async (p: string) =>
      p === path.resolve('/proj/out/leak.png') ? path.resolve('/Users/me/private/notes.png') : p,
    );
    const msg = await codeOf(() =>
      fetchLocalMediaToOss({
        url: urlFor('/proj/out/leak.png', `&baseDir=${encodeURIComponent('/proj/out')}`),
      }),
    );
    expect(msg).toMatch(/不在允许的基目录内/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('baseDir 自身是软链(/tmp → /private/tmp)时不误拒:两侧都取 realpath', async () => {
    realpathMock.mockImplementation(async (p: string) =>
      p.startsWith('/tmp') ? p.replace('/tmp', '/private/tmp') : p,
    );
    await fetchLocalMediaToOss({
      url: urlFor('/tmp/out/a.png', `&baseDir=${encodeURIComponent('/tmp/out')}`),
    });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('baseDir 解析不了 → fail-closed 拒绝,不上传', async () => {
    realpathMock.mockImplementation(async (p: string) => {
      if (p === path.resolve('/proj/gone')) throw new Error('ENOENT');
      return p;
    });
    const msg = await codeOf(() =>
      fetchLocalMediaToOss({
        url: urlFor('/proj/gone/a.png', `&baseDir=${encodeURIComponent('/proj/gone')}`),
      }),
    );
    expect(msg).toMatch(/基目录不存在或不可读/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('baseDir 畸形(非绝对 / 空)→ 抛错,不静默降级成"不约束"', async () => {
    expect(
      await codeOf(() =>
        fetchLocalMediaToOss({
          url: urlFor('/proj/out/a.png', '&baseDir=out'),
        }),
      ),
    ).toMatch(/baseDir 必须为绝对路径/);
    expect(
      await codeOf(() =>
        fetchLocalMediaToOss({
          url: urlFor('/proj/out/a.png', '&baseDir=%20'),
        }),
      ),
    ).toMatch(/baseDir 不能为空/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('maxBytes:stat 超限 → 上传之前就拒绝(流量一个字节都不花)', async () => {
    realpathMock.mockImplementation(async (p: string) => p);
    statMock.mockResolvedValue({ isFile: () => true, size: 5_000_000, mtimeMs: 1 });
    const msg = await codeOf(() =>
      fetchLocalMediaToOss({
        url: urlFor('/proj/out/big.css', '&maxBytes=2097152'),
      }),
    );
    expect(msg).toMatch(/超出取件大小上限/);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('maxBytes:上限内正常放行', async () => {
    realpathMock.mockImplementation(async (p: string) => p);
    statMock.mockResolvedValue({ isFile: () => true, size: 1024, mtimeMs: 1 });
    await fetchLocalMediaToOss({ url: urlFor('/proj/out/a.css', '&maxBytes=2097152') });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('maxBytes 畸形(非正整数)→ 抛错,不静默降级成"不约束"', async () => {
    for (const raw of ['0', '-1', 'abc', '1.5']) {
      expect(
        await codeOf(() =>
          fetchLocalMediaToOss({
            url: urlFor('/proj/out/a.png', `&maxBytes=${encodeURIComponent(raw)}`),
          }),
        ),
      ).toMatch(/maxBytes 必须为正整数/);
    }
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('两个参数都不带 → 行为不变(老控制端照旧取件)', async () => {
    realpathMock.mockImplementation(async (p: string) => p);
    statMock.mockResolvedValue({ isFile: () => true, size: 5_000_000, mtimeMs: 1 });
    await fetchLocalMediaToOss({ url: urlFor('/proj/out/big.css') });
    expect(uploadLocalFile).toHaveBeenCalledTimes(1);
  });

  it('SSH 分支:两项约束原样下发给 materializeSshRemoteMedia(它 stat 完就会拉整份文件)', async () => {
    const url =
      'xdt-file://local/?path=' +
      encodeURIComponent('/home/u/proj/out/a.png') +
      '&sessionId=s1&remoteHostId=host-1&workdir=' +
      encodeURIComponent('/home/u/proj') +
      '&baseDir=' +
      encodeURIComponent('/home/u/proj/out') +
      '&maxBytes=2097152';
    await fetchLocalMediaToOss({ url });
    expect(materializeSshRemoteMedia).toHaveBeenCalledWith(
      { remoteHostId: 'host-1', workdir: '/home/u/proj' },
      url,
      undefined,
      { baseDir: path.resolve('/home/u/proj/out'), maxBytes: 2097152 },
    );
    // SSH 分支不得再走本机 realpath / 本机 stat 门禁(缓存文件不是被约束对象)。
    expect(realpathMock).not.toHaveBeenCalled();
  });
});

describe('__testing.isInsideRealDir', () => {
  it('子树内 / 相等 → true;越界 / 兄弟前缀 → false', () => {
    const inside = __testing.isInsideRealDir;
    expect(inside(path.resolve('/a/b/c.png'), path.resolve('/a/b'))).toBe(true);
    expect(inside(path.resolve('/a/b'), path.resolve('/a/b'))).toBe(true);
    expect(inside(path.resolve('/a/c.png'), path.resolve('/a/b'))).toBe(false);
    // 兄弟目录靠字符串前缀会误判成"在内"(`/a/bb` 以 `/a/b` 开头),必须按路径段比。
    expect(inside(path.resolve('/a/bb/c.png'), path.resolve('/a/b'))).toBe(false);
  });
});

it('同一图片不向另一个加密接收端复用引用', async () => {
  let scope = 'one';
  installAgentNetMediaBackend({
    guard: () => () => {}, available: () => true, cacheScope: () => scope,
    upload: vi.fn(), open: vi.fn(), remove: vi.fn(),
  });
  try {
    imageResolve.mockReturnValue({ absPath: '/cache/a.png', mimeType: 'image/png' });
    uploadLocalFile.mockImplementation(async () => ({
      key: 'agent-net-v3/' + scope, size: 42, contentType: 'image/png',
    }));
    const arg = { url: 'xdt-image://task/a.png' };
    expect((await fetchLocalMediaToOss(arg)).ossKey).toBe('agent-net-v3/one');
    expect((await fetchLocalMediaToOss(arg)).ossKey).toBe('agent-net-v3/one');
    scope = 'two';
    expect((await fetchLocalMediaToOss(arg)).ossKey).toBe('agent-net-v3/two');
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);
  } finally {
    installAgentNetMediaBackend(null);
  }
});

describe('local reads for a requester without an encrypted relay recipient', () => {
  const url = 'xdt-image://sess/chat.png';
  const thumb = Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 tiny');
  const relay = { scope: null as string | null, ownerChanged: false, scopeLookups: 0 };
  const invoke = (arg: unknown) => withAgentNetMediaTarget('phone', () => fetchLocalMediaToOss(arg));
  beforeEach(() => {
    Object.assign(relay, { scope: null, ownerChanged: false, scopeLookups: 0 });
    installAgentNetMediaBackend({
      guard: () => () => { if (relay.ownerChanged) throw new Error('AGENT_NET_OWNER_CHANGED'); },
      available: () => relay.scope !== null,
      cacheScope: () => {
        agentNetMediaDestination();
        relay.scopeLookups++;
        if (relay.scope === null) throw new Error('AGENT_NET_MEDIA_PEER_UNAVAILABLE');
        return relay.scope;
      },
      upload: async () => null, open: async () => new Response(), remove: async () => {},
    });
    imageResolve.mockReturnValue({ absPath: '/cache/chat.png', mimeType: 'image/png' });
    __testing.setThumbnailRenderer(async () => thumb);
  });
  afterEach(() => installAgentNetMediaBackend(null));

  it('returns authorized inline thumbnails and local prepares before resolving a relay recipient', async () => {
    const inlineThumb = { ossKey: '', mimeType: 'image/webp', size: thumb.byteLength, inlineBase64: thumb.toString('base64') };
    expect(await invoke({ url, thumbnail: true })).toEqual(inlineThumb);
    expect(await invoke({ url, prepareOnly: true, thumbnail: true })).toEqual(inlineThumb);
    const prepared = await invoke({ url, prepareOnly: true });
    expect(prepared).toMatchObject({ ossKey: '', size: 42, mimeType: 'image/png', inlineBase64: Buffer.alloc(42, 7).toString('base64') });
    expect(prepared.version).toMatch(/^[a-f0-9]{64}$/);
    expect(await invoke({ url, prepareOnly: true, metadataOnly: true })).toMatchObject({ ossKey: '', transferRequired: true, version: prepared.version });
    expect(relay.scopeLookups).toBe(0);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('still requires the relay recipient before any upload cache lookup or upload', async () => {
    await expect(invoke({ url })).rejects.toThrow('AGENT_NET_MEDIA_PEER_UNAVAILABLE');
    __testing.setThumbnailRenderer(async () => null);
    await expect(invoke({ url, thumbnail: true })).rejects.toThrow('AGENT_NET_MEDIA_PEER_UNAVAILABLE');
    await expect(invoke({ url, thumbnail: true })).rejects.toThrow('AGENT_NET_MEDIA_PEER_UNAVAILABLE');
    const fileUrl = 'xdt-file://open?path=' + encodeURIComponent(path.resolve('work/clip.mp4'));
    statMock.mockResolvedValue({ isFile: () => true, size: 64 * 1024 * 1024, mtimeMs: 1000 });
    const metadata = await invoke({ url: fileUrl, prepareOnly: true, metadataOnly: true });
    expect(metadata.supportsFileExport).toBe(true);
    await expect(invoke({ url: fileUrl, fileExport: { action: 'start', version: metadata.version } }))
      .rejects.toThrow('AGENT_NET_MEDIA_PEER_UNAVAILABLE');
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('keeps upload cache entries isolated by relay recipient and cancels exports when it changes', async () => {
    relay.scope = 'relay-a';
    uploadLocalFile.mockResolvedValueOnce({ key: 'for-a', size: 42, contentType: 'image/png' })
      .mockResolvedValueOnce({ key: 'for-b', size: 42, contentType: 'image/png' });
    expect((await invoke({ url })).ossKey).toBe('for-a');
    relay.scope = 'relay-b';
    expect((await invoke({ url })).ossKey).toBe('for-b');
    relay.scope = 'relay-a';
    expect((await invoke({ url })).ossKey).toBe('for-a');
    expect(uploadLocalFile).toHaveBeenCalledTimes(2);

    const fileUrl = 'xdt-file://open?path=' + encodeURIComponent(path.resolve('work/clip.mp4'));
    const size = 64 * 1024 * 1024;
    statMock.mockResolvedValue({ isFile: () => true, size, mtimeMs: 1000 });
    uploadLocalFile.mockResolvedValueOnce({ key: 'exported', size, contentType: 'video/mp4' });
    const metadata = await invoke({ url: fileUrl, prepareOnly: true, metadataOnly: true });
    const job = await invoke({ url: fileUrl, fileExport: { action: 'start', version: metadata.version } });
    await vi.waitFor(() => expect(uploadLocalFile).toHaveBeenCalledTimes(3));
    relay.scope = 'relay-b';
    await expect(invoke({ fileExport: { action: 'status', transferId: job.transferId } })).rejects.toThrow('ACCESS_REVOKED');
    expect(removeRemote).toHaveBeenCalledExactlyOnceWith('exported', expect.any(Function));
  });

  it('rechecks the Agent-Net owner and file authorization before inline reads', async () => {
    imageResolve.mockImplementationOnce(() => { relay.ownerChanged = true; return { absPath: '/cache/chat.png', mimeType: 'image/png' }; });
    await expect(invoke({ url, thumbnail: true })).rejects.toThrow('AGENT_NET_OWNER_CHANGED');
    relay.ownerChanged = false;
    imageResolve.mockImplementationOnce(() => { relay.ownerChanged = true; return { absPath: '/cache/chat.png', mimeType: 'image/png' }; });
    await expect(invoke({ url, prepareOnly: true })).rejects.toThrow('AGENT_NET_OWNER_CHANGED');
    relay.ownerChanged = false;
    const sensitive = 'xdt-file://local/?path=' + encodeURIComponent(path.join(os.homedir(), '.ssh', 'id_rsa.png'));
    await expect(invoke({ url: sensitive, thumbnail: true })).rejects.toThrow(/敏感目录/);
    await expect(invoke({ url: sensitive, prepareOnly: true })).rejects.toThrow(/敏感目录/);
    expect(openMock).not.toHaveBeenCalled();
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });
});

describe('same-account media first response and versioned playback', () => {
  const url = 'xdt-file://open?path=' + encodeURIComponent(path.resolve('work/video.mp4'));
  const prepare = { url, prepareOnly: true, metadataOnly: true };
  const size = 3 * 1024 * 1024;
  const invoke = (arg: object, peer = 'phone') => withAgentNetMediaTarget(peer, () => fetchLocalMediaToOss({ ...prepare, ...arg }));
  beforeEach(() => {
    statMock.mockResolvedValue({ isFile: () => true, size, mtimeMs: 1000 });
  });

  it('同一份小文件经预检、内联和中转回退返回同一版本', async () => {
    const url = 'xdt-file://open?path=' + encodeURIComponent(path.resolve('work/report.pdf'));
    statMock.mockResolvedValue({ isFile: () => true, size: 5, mtimeMs: 1000 });
    uploadLocalFile.mockResolvedValue({ key: 'test-key', size: 5, contentType: 'application/pdf' });
    const { version } = await invoke({ url });
    expect(version).toMatch(/^[a-f0-9]{64}$/);
    expect((await invoke({ url, metadataOnly: false })).version).toBe(version);
    expect((await invoke({ url, prepareOnly: false })).version).toBe(version);
  });

  it.each([{}, { mediaStart: 'video' }])('关闭文件时发生账户切换则丢弃结果 %o', async request => {
    const owner = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('first');
    try {
      openMock.mockImplementationOnce(async () => ({
        stat: statMock,
        read: async (_bytes: Buffer, _offset: number, length: number) => ({ bytesRead: length }),
        close: async () => { owner.mockReturnValue('second'); },
      }));
      await expect(invoke(request)).rejects.toThrow('DEVICE_LINK_SCOPE_CHANGED');
      expect(uploadLocalFile).not.toHaveBeenCalled();
    } finally {
      owner.mockRestore();
    }
  });

  it('piggybacks only the requested prefix and honors the exact byte interval', async () => {
    const read = vi.fn(async (bytes: Buffer, offset: number, length: number, start: number) => {
      bytes.fill(start % 251, offset, offset + length);
      return { bytesRead: length };
    });
    const close = vi.fn();
    openMock.mockImplementation(async () => ({ stat: statMock, read, close }));
    const old = await invoke({});
    expect(old.playbackBase64).toBeUndefined();
    const first = await invoke({ mediaStart: 'video' });
    expect(first).toMatchObject({ transferRequired: true, version: old.version, size, playbackOffset: 0 });
    expect(Buffer.from(first.playbackBase64!, 'base64').length).toBe(128 * 1024);
    const start = size - 13;
    const tail = await invoke({ playbackRange: { start, end: size - 1, version: first.version } });
    expect(tail.playbackOffset).toBe(start);
    expect(Buffer.from(tail.playbackBase64!, 'base64')).toEqual(Buffer.alloc(13, start % 251));
    expect(read).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(3);
    expect(uploadLocalFile).not.toHaveBeenCalled();
  });

  it('rejects out-of-bounds ranges, oversized responses and version changes before or during reads', async () => {
    const { version } = await invoke({});
    for (const playbackRange of [
      { start: -1, end: 5, version }, { start: size - 1, end: size, version },
      { start: 0, end: 256 * 1024, version }, { start: 0, end: 1, version: 'a'.repeat(64) },
    ]) await expect(invoke({ playbackRange })).rejects.toThrow(/FILE_PEER_(RANGE|CHANGED)/);
    openMock.mockImplementationOnce(async () => ({
      stat: vi.fn().mockResolvedValueOnce({ isFile: () => true, size, mtimeMs: 1000 })
        .mockResolvedValueOnce({ isFile: () => true, size, mtimeMs: 2000 }),
      read: async () => ({ bytesRead: 12 }), close: vi.fn(),
    }));
    await expect(invoke({ playbackRange: { start: 0, end: 11, version } })).rejects.toThrow('FILE_PEER_CHANGED');
  });

  it('allows an explicitly requested original up to the mobile Base64 limit only on same-account reads', async () => {
    const request = { url: url.replace('mp4', 'png'), mediaStart: 'image', inlineOriginal: true };
    const size = 768 * 1024;
    statMock.mockResolvedValue({ isFile: () => true, size, mtimeMs: 1000 });
    expect((await invoke(request)).inlineBase64).toHaveLength(1024 * 1024);
    expect((await invoke(request, sharedTaskHostPeer('task', 'peer'))).inlineBase64).toBeUndefined();
    expect((await invoke({ ...request, inlineOriginal: 'true' })).inlineBase64).toBeUndefined();
    statMock.mockResolvedValue({ isFile: () => true, size: size + 1, mtimeMs: 1000 });
    expect(await invoke(request)).toMatchObject({ transferRequired: true });
  });

  it.each([112997, 152225, 386181, 508321, 524288])('sends a %i-byte image once and keeps validation and shared scope metadata-only', async bytes => {
    const request = { url: url.replace('mp4', 'png'), mediaStart: 'image' };
    statMock.mockResolvedValue({ isFile: () => true, size: bytes, mtimeMs: 1000 });
    const image = await invoke(request);
    expect(Buffer.from(image.inlineBase64!, 'base64').equals(Buffer.alloc(bytes, 7))).toBe(true);
    expect((await invoke({ url: request.url })).inlineBase64).toBeUndefined();
    expect((await invoke(request, sharedTaskHostPeer('task', 'peer'))).inlineBase64).toBeUndefined();
    statMock.mockResolvedValue({ isFile: () => true, size: 524289, mtimeMs: 1000 });
    expect(await invoke(request)).toMatchObject({ transferRequired: true });
  });
});

// Integration: a delivery receipt must survive the actual device-link path
// decoder and inline file reader. No object-storage request is necessary.
it('returns the original bytes for a delivered PDF with reserved characters', async () => {
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const { extractTurnFiles } = await import('@cindy/maker-shared/payload-summary');
  const { projectMobileToolResult } = await import('../mobileToolProjection.js');
  const workingDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'delivery-device-')));
  try {
    const name = '原件 (1) #2 + 3.pdf';
    const original = Buffer.from('%PDF-1.4\n%test\n%%EOF');
    await fs.writeFile(path.join(workingDir, name), original);
    statMock.mockImplementation(fs.stat);
    realpathMock.mockImplementation(fs.realpath);
    openMock.mockImplementation(fs.open);
    const receipt = await deliverFiles([{ path: name }], {
      workingDir, isCurrent: () => true, authorize: async () => ({ allowed: false, reason: 'denied' }),
    });
    const projected = projectMobileToolResult(JSON.stringify(receipt));
    const refs = extractTurnFiles('mcp:cindy:deliver_files', String(projected));
    expect(refs).toMatchObject([{ name, size: original.length }]);
    const result = await fetchLocalMediaToOss({ url: refs[0]!.url, prepareOnly: true });
    expect(Buffer.from(result.inlineBase64!, 'base64')).toEqual(original);
    expect(result.mimeType).toBe('application/pdf');
    expect(uploadLocalFile).not.toHaveBeenCalled();
    expect(materializeSshRemoteMedia).not.toHaveBeenCalled();
  } finally {
    await fs.rm(workingDir, { recursive: true, force: true });
  }
});
