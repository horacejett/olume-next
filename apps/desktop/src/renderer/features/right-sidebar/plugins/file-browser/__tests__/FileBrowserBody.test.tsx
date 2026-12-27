// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { i18n } from '@/i18n';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { FileBrowserBody } from '../FileBrowserBody';

vi.mock('@/components/chat/ImageLightbox', () => ({ ImageLightbox: () => null }));
vi.mock('@/features/cc-agent/workdir-browse/hooks/useConfirmSwitchAwayIfDirty', () => ({
  useConfirmSwitchAwayIfDirty: () => async () => true,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([null, 'ssh'])('pauses the video on hide and keeps its position on return (remote=%s)', async remoteHostId => {
  const relPath = 'recording.mp4';
  let mtimeMs = 1;
  const readFile = vi.fn(async () => ({ ok: false, code: 'BINARY_FILE' }));
  const onEvent = vi.fn((_listener: (event: { workdir: string; relPath: string; type: string }) => void) => () => {});
  const fetchRemote = vi.fn(async () => ({ ok: true, cachePath: '/cache/video.mp4' }));
  vi.stubGlobal('electronAPI', {
    fileBrowser: { listDir: async () => [], startWatch: vi.fn(), stopWatch: vi.fn(), onEvent,
      readFile, stat: async () => ({ type: 'file', relPath, size: 1024, mtimeMs }),
      fetchRemote,
      onTransferProgress: () => () => {} },
    search: { onEvent: () => () => {} },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const ctx = { sessionId: 'video', tabId: 'file', remoteHostId, deviceLinkDeviceId: null, workdir: '/videos',
    patchState: vi.fn(), onVisibilityChange: vi.fn(), setCloseInterceptor: () => () => {} };
  const tab = (active: boolean, shellVisible: boolean) =>
    <FileBrowserBody ctx={ctx} state={{ selectedFilePath: relPath }} active={active} shellVisible={shellVisible} />;
  const view = render(tab(true, true));
  const video = await waitFor(() => {
    const player = view.container.querySelector('video');
    expect(player).not.toBeNull();
    return player!;
  });
  let paused = false;
  Object.defineProperty(video, 'paused', { get: () => paused });
  vi.spyOn(video, 'pause').mockImplementation(() => { paused = true; });
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  video.currentTime = 14;
  for (const hidden of [tab(false, true), tab(true, false)]) {
    paused = false;
    view.rerender(hidden);
    expect(video.paused).toBe(true);
    paused = false;
    fireEvent.play(video);
    expect(video.paused).toBe(true);
    await act(async () => { view.rerender(tab(true, true)); });
    expect(view.container.querySelector('video')).toBe(video);
    expect(video.currentTime).toBe(14);
    expect(play).not.toHaveBeenCalled();
  }
  view.rerender(tab(false, true));
  mtimeMs++;
  await act(async () => { view.rerender(tab(true, true)); });
  const replacement = view.container.querySelector('video')!;
  expect(replacement).not.toBe(video);
  expect(replacement.currentTime).toBe(0);
  const notify = () => {
    for (const [listener] of onEvent.mock.calls) listener({ workdir: ctx.workdir, relPath, type: 'change' });
  };
  replacement.currentTime = 9;
  const previousSrc = replacement.src;
  fetchRemote.mockClear();
  await act(async () => { notify(); });
  expect(view.container.querySelector('video')).toBe(replacement);
  expect(replacement.currentTime).toBe(9);
  expect(fetchRemote).not.toHaveBeenCalled();
  mtimeMs++;
  await act(async () => { notify(); notify(); });
  const regenerated = view.container.querySelector('video')!;
  expect(regenerated).not.toBe(replacement);
  expect(regenerated.currentTime).toBe(0);
  expect(regenerated.src).not.toBe(previousSrc);
  expect(fetchRemote).toHaveBeenCalledTimes(remoteHostId ? 1 : 0);
  view.unmount();
});

it.each(['ssh', 'device'])('shows only the replacement transfer beside the playing %s video', async source => {
  const workdir = '/progress-' + source;
  const relPath = 'recording.mp4';
  const deviceId = source === 'device' ? 'video-peer' : null;
  const owner = getDataOwnerGeneration();
  setDataOwnerGeneration('preview-test');
  let mtimeMs = 1;
  const stat = () => ({ type: 'file', relPath, size: 8 * 1024 * 1024, mtimeMs });
  const binary = { ok: false, code: 'BINARY_FILE' };
  const change = { workdir, relPath, type: 'change' };
  const onEvent = vi.fn((_cb: (event: typeof change) => void) => () => {});
  const push = { deviceId, channel: 'maker:file-browser:event', payload: change };
  const onRemotePush = vi.fn((_cb: (event: typeof push) => void) => () => {});
  type Progress = { requestId: string; received: number; total: number; phase: 'upload' | 'download' };
  const listeners = new Set<(event: Progress) => void>();
  const emit = (event: Progress) => listeners.forEach(listener => listener(event));
  const copy = { ok: true, cachePath: '/cache/recording.mp4' };
  const initial = Promise.withResolvers<typeof copy>();
  const replacement = Promise.withResolvers<typeof copy>();
  const upload = { received: stat().size / 2, total: stat().size, phase: 'upload' as const };
  const fetchRemote = vi.fn(async ({ requestId }: { requestId: string }) => {
    if (mtimeMs === 1) {
      emit({ ...upload, phase: 'download', requestId });
      return initial.promise;
    }
    emit({ ...upload, requestId });
    return replacement.promise;
  });
  vi.stubGlobal('electronAPI', {
    fileBrowser: { listDir: async () => [], startWatch: vi.fn(), stopWatch: vi.fn(), onEvent,
      readFile: async () => binary, stat, fetchRemote, onTransferProgress: (cb: (event: Progress) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      } },
    deviceLink: { subscribe: vi.fn(), unsubscribe: vi.fn(), onRemotePush,
      onPresenceChanged: () => () => {}, onStatusChanged: () => () => {},
      invoke: async (_id: string, _channel: string, [{ op }]: [{ op: string }]) => {
        if (op === 'readFile') return binary;
        if (op === 'stat') return stat();
        return [];
      } },
    search: { onEvent: () => () => {} },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const ctx = { sessionId: '', tabId: 'video', remoteHostId: deviceId ? null : 'ssh', deviceLinkDeviceId: deviceId,
    workdir, patchState: vi.fn(), onVisibilityChange: vi.fn(), setCloseInterceptor: () => () => {} };
  const view = render(<FileBrowserBody ctx={ctx} state={{ selectedFilePath: relPath }} active />);
  const notify = () => {
    if (deviceId) onRemotePush.mock.calls.forEach(([cb]) => cb(push));
    else onEvent.mock.calls.forEach(([cb]) => cb(change));
  };
  try {
    await view.findByText(i18n.t('ccAgent.workdirBrowse.fileBody.fetchingRemote', {
      percent: 50, received: '4.0 MB', total: '8.0 MB', speed: '—',
    }));
    expect(view.container.querySelector('video')).toBeNull();
    await act(async () => { initial.resolve(copy); });
    const player = await waitFor(() => {
      const node = view.container.querySelector('video');
      expect(node).not.toBeNull();
      return node!;
    });
    player.currentTime = 9;
    mtimeMs++;
    await act(async () => { notify(); });
    const meter = view.getByRole('progressbar');
    expect(meter.getAttribute('aria-valuenow')).toBe('50');
    const firstId = fetchRemote.mock.calls[0][0].requestId;
    const newId = fetchRemote.mock.lastCall![0].requestId;
    expect(newId).toBeTruthy();
    expect(newId).not.toBe(firstId);
    act(() => emit({ ...upload, received: 0, requestId: firstId }));
    expect(meter.getAttribute('aria-valuenow')).toBe('50');
    await act(async () => { notify(); });
    act(() => emit({ requestId: newId, phase: 'download', received: 4096, total: 0 }));
    expect(meter.hasAttribute('aria-valuenow')).toBe(false);
    expect(meter.textContent).toContain('4.0 KB');
    expect(view.container.querySelector('video')).toBe(player);
    expect(player.currentTime).toBe(9);
    await act(async () => { replacement.resolve(copy); });
    expect(view.queryByRole('progressbar')).toBeNull();
    expect(view.container.querySelector('video')).not.toBe(player);
    expect(listeners.size).toBe(0);
    const lastGood = view.container.querySelector('video');
    fetchRemote.mockRejectedValueOnce(new Error('offline'));
    mtimeMs++;
    await act(async () => { notify(); });
    expect(view.getByText(i18n.t('ccAgent.workdirBrowse.fileBody.cachedStaleNotice'))).toBeTruthy();
    expect(view.queryByRole('progressbar')).toBeNull();
    expect(view.container.querySelector('video')).toBe(lastGood);
    expect(listeners.size).toBe(0);
    fetchRemote.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { notify(); });
    expect(listeners.size).toBe(1);
    view.rerender(<FileBrowserBody ctx={ctx} state={{ selectedFilePath: relPath }} active={false} />);
    expect(listeners.size).toBe(0);
  } finally {
    view.unmount();
    setDataOwnerGeneration(owner.dataOwnerId, owner.generation);
  }
  expect(listeners.size).toBe(0);
});

function setupPreview() {
  const ctx = {
    sessionId: '', tabId: 'preview', remoteHostId: null, deviceLinkDeviceId: null, workdir: '/project',
    patchState: vi.fn(), onVisibilityChange: vi.fn(), setCloseInterceptor: () => () => {},
  };
  const readSpreadsheetPreview = vi.fn(async () => ({
    sheetNames: ['表一'], sheetIndex: 0, sheetName: '表一', rows: [['已就绪']],
    totalRows: 1, totalColumns: 1, truncatedRows: false, truncatedColumns: false,
  }));
  const fileBrowser = {
    listDir: vi.fn(async () => []), startWatch: vi.fn(), stopWatch: vi.fn(), onEvent: () => () => {},
    readFile: vi.fn(async ({ relPath }: { relPath: string }) => relPath.endsWith('.tsv')
      ? { ok: true, data: { relPath, size: 10, mtimeMs: 42, truncated: false, content: '名称\t数量\n样本\t5' } }
      : { ok: false, code: 'BINARY_FILE' }),
    stat: async ({ relPath }: { relPath: string }) => ({ type: 'file', relPath, size: 1024, mtimeMs: 42 }),
    writeFile: vi.fn(),
    fetchRemote: vi.fn(async () => ({ ok: true, cachePath: '/cache/sheet.xlsx' })),
    onTransferProgress: () => () => {},
  };
  vi.stubGlobal('electronAPI', {
    fileBrowser, readSpreadsheetPreview, search: { onEvent: () => () => {} },
    getFilePath: (file: File) => '/external/' + file.name,
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  return { ctx, fileBrowser, readSpreadsheetPreview };
}

it('waits for ownership before reading and only previews the local cache of an SSH workbook', async () => {
  const { ctx, fileBrowser, readSpreadsheetPreview } = setupPreview();
  const state = { selectedFilePath: 'sheet.xlsx' };
  const view = render(<FileBrowserBody ctx={{ ...ctx, deviceLinkDeviceId: undefined }} state={state} />);
  expect(fileBrowser.listDir).not.toHaveBeenCalled();
  expect(fileBrowser.readFile).not.toHaveBeenCalled();
  expect(readSpreadsheetPreview).not.toHaveBeenCalled();
  view.rerender(<FileBrowserBody ctx={{ ...ctx, remoteHostId: 'ssh' }} state={state} />);
  await view.findByRole('cell', { name: '已就绪' });
  expect(readSpreadsheetPreview.mock.calls).toEqual([[{ filePath: '/cache/sheet.xlsx', sheetIndex: 0 }]]);
});

it.each(['报表.XLSX', '只读.tsv', '片段 #1.WEBM'])('opens a native external drop as a read-only preview (%s)', async name => {
  const { ctx, fileBrowser, readSpreadsheetPreview } = setupPreview();
  const view = render(<FileBrowserBody ctx={ctx} state={{ selectedFilePath: null }} />);
  fireEvent.drop(view.container.firstElementChild!, {
    dataTransfer: { types: ['Files'], items: [], files: [new File([], name)] },
  });
  if (name.endsWith('.XLSX')) {
    await view.findByRole('cell', { name: '已就绪' });
    expect(readSpreadsheetPreview.mock.calls).toEqual([[{ filePath: '/external/' + name, sheetIndex: 0 }]]);
  } else if (name.endsWith('.tsv')) {
    await view.findByRole('cell', { name: '样本' });
    expect(view.getByRole('cell', { name: '5' })).toBeTruthy();
    fireEvent.click(view.getAllByRole('radio')[1]);
    expect(view.container.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false');
  } else {
    await waitFor(() => expect(view.container.querySelector('video')).not.toBeNull());
    const video = view.container.querySelector('video')!;
    expect(video.src).toBe('xdt-file://local/?path=' + encodeURIComponent('/external/' + name) + '&v=42-1024');
    expect(video.autoplay).toBe(false);
    fireEvent.error(video);
    expect(view.container.querySelector('video')).toBeNull();
    expect(view.getByText(i18n.t('ccAgent.workdirBrowse.unrenderable.openInSystem'))).toBeTruthy();
  }
  expect(fileBrowser.readFile).toHaveBeenCalledWith({ workdir: '/external', relPath: name, remoteHostId: null });
  expect(fileBrowser.writeFile).not.toHaveBeenCalled();
});
