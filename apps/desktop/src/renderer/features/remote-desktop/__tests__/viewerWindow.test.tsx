// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import i18n from '@/i18n';
import { RemoteDesktopViewerWindow } from '../RemoteDesktopViewerWindow';
import type { DesktopViewerController, ViewerSnapshot } from '../viewerController';
import { getToastSnapshot, toast } from '@/lib/toast';

const lifecycle = vi.hoisted(() => ({
  created: vi.fn(),
  disposed: vi.fn(),
  releaseInput: vi.fn(),
  setControl: vi.fn(),
  selectDisplay: vi.fn(),
  switchInputSource: vi.fn(async () => true),
  openShortcutPermission: vi.fn(async () => true),
  setFollowWindow: vi.fn<DesktopViewerController['setFollowWindow']>(),
  moveWindowHere: vi.fn<DesktopViewerController['moveWindowHere']>(async () => true),
  openDisplay: vi.fn<DesktopViewerController['openDisplay']>(async () => {}),
  detachDisplay: vi.fn<DesktopViewerController['detachDisplay']>(async () => {}),
  mergeDisplay: vi.fn<DesktopViewerController['mergeDisplay']>(async () => {}),
  mergeAllDisplays: vi.fn<DesktopViewerController['mergeAllDisplays']>(async () => {}),
  dragDisplayHover: vi.fn<DesktopViewerController['dragDisplayHover']>(async () => false),
  settings: vi.fn(),
  preference: vi.fn(),
  connectionRoute: vi.fn(),
  zoom: vi.fn(),
  fit: vi.fn(),
  actualSize: vi.fn(),
  keys: vi.fn(),
  workspaceAction: vi.fn(async () => {}),
  resolutionModes: vi.fn(async (): Promise<unknown[]> => []),
  fixedResolution: vi.fn(async () => {}),
  followWindow: vi.fn(async () => {}),
  restoreDisplay: vi.fn(async () => {}),
  resolution: vi.fn(async () => {}),
  clipboard: vi.fn<(action: 'copy' | 'paste') => Promise<void>>(async () => {}),
  update: null as ((state: ViewerSnapshot) => void) | null,
}));
vi.mock('../viewerController', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../viewerController')>()),
  DesktopViewerController: class {
    constructor(
      private _api: { close(generation: number): Promise<void> },
      _root: HTMLElement,
      update: typeof lifecycle.update,
    ) {
      lifecycle.created();
      lifecycle.update = update;
    }
    dispose = lifecycle.disposed;
    releaseInput = lifecycle.releaseInput;
    switchInputSource = lifecycle.switchInputSource;
    openShortcutPermission = lifecycle.openShortcutPermission;
    setControl = lifecycle.setControl;
    selectDisplay = lifecycle.selectDisplay;
    setFollowWindow = lifecycle.setFollowWindow;
    moveWindowHere = lifecycle.moveWindowHere;
    openDisplay = lifecycle.openDisplay;
    detachDisplay = lifecycle.detachDisplay;
    mergeDisplay = lifecycle.mergeDisplay;
    mergeAllDisplays = lifecycle.mergeAllDisplays;
    dragDisplayHover = lifecycle.dragDisplayHover;
    settings = lifecycle.settings;
    preference = lifecycle.preference;
    connectionRoute = lifecycle.connectionRoute;
    zoom = lifecycle.zoom;
    fit = lifecycle.fit;
    actualSize = lifecycle.actualSize;
    keys = lifecycle.keys;
    workspaceAction = lifecycle.workspaceAction;
    resolutionModes = lifecycle.resolutionModes;
    fixedResolution = lifecycle.fixedResolution;
    followWindow = lifecycle.followWindow;
    restoreDisplay = lifecycle.restoreDisplay;
    resolution = lifecycle.resolution;
    clipboard = lifecycle.clipboard;
    close = () => this._api.close(1);
  },
}));
const fullscreen = vi.hoisted(() => ({ value: false, isMac: true }));
vi.mock('@/hooks/useMacFullscreen', () => ({
  useMacFullscreen: () => ({ isMac: fullscreen.isMac, isFullscreen: fullscreen.value }),
}));
vi.mock('@/components/title-bar/WindowControls', () => ({
  WindowControls: ({ onClose, closeLabel }: { onClose?: () => void; closeLabel?: string }) => (
    <button type="button" aria-label={closeLabel ?? 'window-close'} onClick={() => onClose?.()} />
  ),
}));

afterEach(() => {
  fullscreen.value = false;
  fullscreen.isMac = true;
  cleanup();
  vi.clearAllMocks();
});

const clipboardNotices = ['clipboardSyncSkipped', 'clipboardSyncConflict'] as const;
it.each(clipboardNotices)('shows %s briefly without retry', async (notice) => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () => {});
  vi.useFakeTimers();
  const snapshot: ViewerSnapshot = {
    target: { deviceId: 'host', name: 'Mac' },
    status: 'live',
    error: null,
    ready: true,
    controlling: true,
    controlPending: false,
    closing: false,
    displayId: 'one',
    transport: 'direct',
    videoQuality: null,
    latency: null,
    receiveRate: null,
    settings: { fps: 30, quality: 'auto', audio: false },
    caps: null,
    turnAvailable: null,
    preferences: {
      audio: true,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: true,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    safety: { privacyActive: false, notice, clipboardProgress: null },
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
  };
  try {
    act(() => lifecycle.update?.(snapshot));
    const text = i18n.t(`remoteDesktop.${notice}`);
    expect(screen.getByText(text)).toBeDefined();
    expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.retry') })).toBeNull();
    expect(document.querySelector('.remote-viewer-feedback')).toBeNull();
    expect(getToastSnapshot()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    act(() => lifecycle.update?.({ ...snapshot }));
    await act(async () => vi.advanceTimersByTimeAsync(1400));
    expect(screen.queryByText(text)).toBeNull();
    act(() => lifecycle.update?.({ ...snapshot }));
    expect(getToastSnapshot()).toHaveLength(0);

    // A new item with the same failure is visible; idle polls still do not extend it.
    const next = { ...snapshot, safety: { ...snapshot.safety, clipboardNoticeVersion: 2 } };
    act(() => lifecycle.update?.(next));
    expect(screen.getByText(text)).toBeDefined();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    act(() => lifecycle.update?.({ ...next }));
    await act(async () => vi.advanceTimersByTimeAsync(1400));
    expect(getToastSnapshot()).toHaveLength(0);

    // A distinct size failure gets its own short notice; recovery removes it early.
    act(() =>
      lifecycle.update?.({
        ...snapshot,
        safety: { ...snapshot.safety, notice: 'clipboardSyncTooLarge' },
      }),
    );
    expect(screen.getByText(i18n.t('remoteDesktop.clipboardSyncTooLarge'))).toBeDefined();
    act(() => lifecycle.update?.({ ...snapshot, safety: { ...snapshot.safety, notice: null } }));
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(getToastSnapshot()).toHaveLength(0);

    act(() =>
      lifecycle.update?.({
        ...snapshot,
        safety: { ...snapshot.safety, notice: 'privacyFailed' },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole('button', { name: i18n.t('remoteDesktop.retry') })).toBeDefined();
    expect(document.querySelector('.remote-viewer-feedback')).not.toBeNull();
  } finally {
    cleanup();
    toast.dismissAll();
    await vi.advanceTimersByTimeAsync(400);
    vi.useRealTimers();
  }
});

it('confirms toolbar and native exits, keeps cancellation connected, and discards stale confirmations', async () => {
  await i18n.changeLanguage('zh-CN');
  const close = vi.fn(async () => {});
  let closeRequested!: (generation: number) => void;
  let active!: (state: { generation: number; active: boolean }) => void;
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: (listener: typeof active) => {
          active = listener;
          return () => {};
        },
        onLocale: () => () => {},
        onCloseRequested: (listener: typeof closeRequested) => {
          closeRequested = listener;
          return () => {};
        },
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
        close,
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () => {});
  // The window can be closed before the first controller snapshot arrives.
  act(() => closeRequested(1));
  expect(close).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  close.mockClear();
  const connected: ViewerSnapshot = {
    target: null,
    status: 'live',
    error: null,
    controlling: false,
    controlPending: false,
    caps: null,
    displayId: '',
    transport: 'direct',
    videoQuality: null,
    latency: null,
    settings: { fps: 30, quality: 'auto', audio: true },
    ready: true,
    turnAvailable: null,
    preferences: {
      audio: true,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
  };
  for (const status of ['connecting', 'reconnecting']) {
    act(() => lifecycle.update?.({ ...connected, ready: false, status }));
    expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.disconnect') })).toBeNull();
    act(() => closeRequested(1));
    expect(close).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    close.mockClear();
  }
  act(() => lifecycle.update?.(connected));
  expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.takeControl') })).toBeNull();
  expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.releaseControl') })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '放大' }));
  fireEvent.click(screen.getByRole('button', { name: '缩小' }));
  fireEvent.click(screen.getByRole('button', { name: '适应窗口' }));
  expect(lifecycle.zoom.mock.calls).toEqual([['in'], ['out']]);
  expect(lifecycle.fit).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '实际大小（1:1）' }));
  expect(lifecycle.actualSize).toHaveBeenCalledOnce();
  expect(
    screen.queryByRole('button', { name: i18n.t('remoteDesktop.viewer.fullscreen') }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.disconnect') })).toBeNull();
  act(() => closeRequested(1));
  expect(close).not.toHaveBeenCalled();
  expect(lifecycle.releaseInput).toHaveBeenCalled();
  const dialog = within(screen.getByRole('alertdialog'));
  const cancel = dialog.getByRole('button', { name: i18n.t('commonUi.confirmDialog.cancel') });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  act(() => {
    closeRequested(1);
    closeRequested(1);
  });
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: i18n.t('remoteDesktop.disconnect'),
    }),
  );
  expect(close).toHaveBeenCalledExactlyOnceWith(1);
  act(() => closeRequested(1));
  act(() => active({ generation: 2, active: false }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  act(() => closeRequested(1));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(close).toHaveBeenCalledOnce();
});

it('hides view-only controls and enables desktop actions only after control is confirmed', async () => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  const state: ViewerSnapshot = {
    turnAvailable: null,
    preferences: {
      audio: true,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
    target: { deviceId: 'host', name: 'Windows' },
    ready: true,
    controlling: false,
    controlPending: false,
    status: 'live',
    error: null,
    displayId: 'one',
    transport: 'direct',
    videoQuality: null,
    latency: null,
    settings: { fps: 30, quality: 'auto', audio: false },
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      clipboardText: true,
      platform: 'win32',
      displays: [],
    },
  };
  await act(async () => lifecycle.update?.(state));
  expect(screen.queryByText(i18n.t('remoteDesktop.viewOnly'))).toBeNull();
  const openPanel = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: label }));
    return within(screen.getByRole('dialog', { name: label }));
  };
  let panel = openPanel('剪贴板');
  expect(
    (
      panel.getByRole('switch', {
        name: i18n.t('remoteDesktop.clipboardSync'),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(panel.getByText(i18n.t('remoteDesktop.settingUnsupported'))).toBeDefined();
  expect(panel.queryByRole('button', { name: i18n.t('remoteDesktop.takeControl') })).toBeNull();
  const desktop = screen.getByRole('button', {
    name: i18n.t('remoteDesktop.showDesktop'),
  }) as HTMLButtonElement;
  expect(desktop.disabled).toBe(true);
  await act(async () => lifecycle.update?.({ ...state, controlPending: true }));
  expect(panel.queryByRole('button', { name: i18n.t('remoteDesktop.takeControl') })).toBeNull();
  const supported = {
    ...state,
    controlling: true,
    caps: {
      ...state.caps!,
      privacyScreen: true,
      hostMute: true,
      clipboardSync: true,
      lockOnExit: true,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
  };
  await act(async () => lifecycle.update?.(supported));
  expect(desktop.disabled).toBe(false);
  fireEvent.click(desktop);
  expect(lifecycle.keys).toHaveBeenLastCalledWith(['MetaLeft', 'KeyD']);
  // A synthesized Cmd+F3 never reaches Mission Control; F11 is the macOS default.
  await act(async () =>
    lifecycle.update?.({ ...supported, caps: { ...supported.caps, platform: 'darwin' } }),
  );
  fireEvent.click(desktop);
  expect(lifecycle.keys).toHaveBeenLastCalledWith(['F11']);
  // Linux workspace hosts swap the shortcut buttons for host-side window actions, as on Mobile.
  await act(async () =>
    lifecycle.update?.({
      ...supported,
      caps: { ...supported.caps, platform: 'linux', workspaceNavigation: true, omarchyMenu: true },
    }),
  );
  expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.showDesktop') })).toBeNull();
  expect(screen.queryByRole('button', { name: i18n.t('remoteDesktop.allWindows') })).toBeNull();
  for (const action of ['workspaceLeft', 'workspaceRight', 'omarchyMenu'] as const) {
    fireEvent.click(screen.getByRole('button', { name: i18n.t(`remoteDesktop.${action}`) }));
    expect(lifecycle.workspaceAction).toHaveBeenLastCalledWith(action);
  }
  lifecycle.workspaceAction.mockRejectedValueOnce(new Error('DESKTOP_INPUT_UNSUPPORTED'));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteDesktop.workspaceLeft') }));
  expect(await screen.findByText(i18n.t('remoteDesktop.viewer.actionFailed'))).toBeDefined();
  expect(lifecycle.keys).toHaveBeenCalledTimes(2);
  await act(async () => lifecycle.update?.(supported));
  expect(
    (
      panel.getByRole('switch', {
        name: i18n.t('remoteDesktop.clipboardSync'),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  panel = openPanel('安全');
  expect(screen.queryByRole('dialog', { name: '剪贴板' })).toBeNull();
  expect(panel.queryByRole('switch', { name: i18n.t('remoteDesktop.clipboardSync') })).toBeNull();
  expect(
    (
      panel.getByRole('switch', {
        name: i18n.t('remoteDesktop.privacyScreen'),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  expect(lifecycle.releaseInput).toHaveBeenCalled();
  await act(async () => lifecycle.update?.({ ...supported, ready: false }));
  panel = within(screen.getByRole('dialog', { name: '安全' }));
  expect(
    (
      panel.getByRole('switch', {
        name: i18n.t('remoteDesktop.privacyScreen'),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(panel.getAllByText(i18n.t('remoteDesktop.loadingSettings'))).toHaveLength(2);
  fireEvent.keyDown(screen.getByRole('dialog', { name: '安全' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '安全' })),
  );
  openPanel('安全');
  const remotePointer = vi.fn();
  const stage = document.getElementById('stage')!;
  stage.addEventListener('pointerdown', remotePointer);
  fireEvent.pointerDown(stage);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(remotePointer).not.toHaveBeenCalled();
  stage.removeEventListener('pointerdown', remotePointer);
  expect(lifecycle.disposed).not.toHaveBeenCalled();
});

it.each([
  ['direct', '电脑直连', false, true, 12.4],
  ['relay', '服务器视频中转', true, false, 0],
  ['screenshots', '服务器截图中转', true, false, null],
] as const)('toggles the picture overlay for %s without changing the panel or session', async (transport, label, isFullscreen, controlling, latency) => {
  const storageKey = 'remoteDesktop.viewer.showConnectionInfo';
  onTestFinished(() => localStorage.removeItem(storageKey));
  if (transport === 'relay') localStorage.setItem(storageKey, 'invalid');
  fullscreen.value = isFullscreen;
  await i18n.changeLanguage('zh-CN');
  let changeLocale!: (locale: string) => void;
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: (listener: typeof changeLocale) => {
          changeLocale = listener;
          return () => {};
        },
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  const view = render(<RemoteDesktopViewerWindow />);
  await act(async () =>
    lifecycle.update?.({
      turnAvailable: null,
      preferences: {
        audio: true,
        privacyScreen: false,
        hostMute: false,
        clipboardSync: false,
        lockOnExit: false,
        localIme: false,
        smartKeyMapping: true,
        captureSystemShortcuts: false,
        connectionRoute: 'auto',
      },
      safety: { privacyActive: false, notice: null, clipboardProgress: null },
      receiveRate: 142_000,
      videoQuality: transport === 'screenshots' ? null : { decodedFps: 1.4, packetLossPercent: 0.4 },
      closing: false,
      credential: null,
      credentialBusy: false,
      credentialNotice: null,
      fittedDisplay: null,
      target: null,
      ready: true,
      controlling,
      controlPending: false,
      status: transport === 'screenshots' ? 'compatibility' : 'live',
      error: null,
      caps: null,
      displayId: 'one',
      transport,
      latency,
      settings: { fps: 30, quality: 'auto', audio: false },
    }),
  );
  const toolbar = within(view.container.querySelector('header')!);
  const overlay = () => view.container.querySelector<HTMLElement>('.remote-viewer-network-overlay');
  const display = toolbar.getByRole('button', { name: '影音' });
  const checkConnectionText = (surface: HTMLElement | null) => {
    const text = surface?.textContent?.replace(/\s+/g, ' ');
    expect(text).toContain(`${label} · 142 KB/s`);
    if (transport === 'screenshots') {
      expect(text).not.toMatch(/网络往返|\d+ ms|FPS|丢包/);
    } else {
      const roundTrip = transport === 'direct' ? '12 ms' : '0 ms';
      expect(text).toContain(`142 KB/s · 网络往返 ${roundTrip} · 1.4 FPS · 丢包 0.4%`);
    }
  };

  if (controlling) expect(toolbar.getByText('正在控制')).toBeDefined();
  expect(toolbar.getByText(label)).toBeDefined();
  expect(overlay()).toBeNull();
  fireEvent.click(display);
  const panel = screen.getByRole('dialog', { name: '影音' });
  const toggle = within(panel).getByRole('switch', { name: '在画面上显示连接信息' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  checkConnectionText(panel);

  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(localStorage.getItem(storageKey)).toBe('true');
  checkConnectionText(overlay());
  if (transport === 'direct') {
    for (const [locale, name, roundTrip, previousLabel] of [
      ['en', 'Display & Sound', 'Round trip 12 ms', '网络往返'],
      ['zh-CN', '影音', '网络往返 12 ms', 'Round trip'],
    ] as const) {
      await act(async () => changeLocale(locale));
      for (const surface of [screen.getByRole('dialog', { name }), overlay()!]) {
        expect(within(surface).getByText(`· ${roundTrip}`)).toBeDefined();
        expect(surface.textContent).not.toContain(previousLabel);
      }
    }
  }
  fireEvent.keyDown(panel, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '影音' })).toBeNull();
  checkConnectionText(overlay());
  expect(toolbar.getByText(label)).toBeDefined();

  fireEvent.click(display);
  const reopened = screen.getByRole('dialog', { name: '影音' });
  fireEvent.click(within(reopened).getByRole('switch', { name: '在画面上显示连接信息' }));
  expect(overlay()).toBeNull();
  expect(localStorage.getItem(storageKey)).toBeNull();
  checkConnectionText(reopened);
  expect(lifecycle.created).toHaveBeenCalledTimes(1);
  expect(lifecycle.disposed).not.toHaveBeenCalled();
  expect(lifecycle.settings).not.toHaveBeenCalled();
  expect(lifecycle.preference).not.toHaveBeenCalled();
});

it('announces an active privacy screen without a banner or toolbar setting markers', async () => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () =>
    lifecycle.update?.({
      turnAvailable: null,
      preferences: {
        audio: true,
        privacyScreen: true,
        hostMute: false,
        clipboardSync: true,
        lockOnExit: false,
        localIme: false,
        smartKeyMapping: true,
        captureSystemShortcuts: false,
        connectionRoute: 'auto',
      },
      safety: { privacyActive: true, notice: null, clipboardProgress: null },
      receiveRate: null,
      closing: false,
      credential: null,
      credentialBusy: false,
      credentialNotice: null,
      fittedDisplay: null,
      target: null,
      ready: true,
      controlling: true,
      controlPending: false,
      status: 'live',
      error: null,
      caps: null,
      displayId: 'one',
      transport: 'direct',
      videoQuality: null,
      latency: null,
      settings: { fps: 30, quality: 'auto', audio: false },
    }),
  );
  expect(document.querySelector('.remote-viewer-feedback')).toBeNull();
  const announcement = screen.getByText(i18n.t('remoteDesktop.privacyActive'));
  expect(announcement.getAttribute('role')).toBe('status');
  expect(announcement.classList.contains('sr-only')).toBe(true);
  for (const name of ['剪贴板', '安全']) {
    expect(screen.getByRole('button', { name }).querySelector('span')).toBeNull();
  }
});

it('updates translated controls without ending or recreating the viewer connection', async () => {
  await i18n.changeLanguage('en');
  const listeners = new Set<(locale: string) => void>();
  const rendererReady = vi.fn(async () => {});
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onCloseRequested: () => () => {},
        onLocale: (listener: (locale: string) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        state: async () => ({ generation: 1 }),
        rendererReady,
        presentationReady: async () => {},
      },
    },
  });
  const view = render(<RemoteDesktopViewerWindow />);
  expect(lifecycle.created).toHaveBeenCalledOnce();
  await act(async () => {
    for (const listener of [...listeners]) listener('zh-CN');
  });
  const display = screen.getByRole('button', { name: '影音' });
  expect(display.textContent).toBe('');
  expect(screen.getByRole('button', { name: '剪贴板' }).textContent).toBe('');
  expect(screen.getByRole('button', { name: '安全' }).textContent).toBe('');
  expect(lifecycle.disposed).not.toHaveBeenCalled();
  expect(lifecycle.created).toHaveBeenCalledOnce();
  expect(rendererReady).toHaveBeenCalledOnce();
  expect(listeners.size).toBe(1);
  view.unmount();
  expect(lifecycle.disposed).toHaveBeenCalledOnce();
  expect(listeners.size).toBe(0);
});

it('reveals the fullscreen toolbar from the top edge and keeps it while macOS covers the edge', async () => {
  fullscreen.value = true;
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
        close: async () => {},
      },
    },
  });
  const { container } = render(<RemoteDesktopViewerWindow />);
  await act(async () => {});
  const toolbar = container.querySelector('.remote-viewer-toolbar')!;
  Object.defineProperty(toolbar, 'offsetHeight', { value: 60 });
  const move = (clientY: number) => fireEvent.pointerMove(window, { clientY });
  expect(toolbar.hasAttribute('data-revealed')).toBe(false);
  move(4);
  expect(toolbar.getAttribute('data-revealed')).toBe('true');
  // The pointer is still over the toolbar (or has left to the macOS menu bar).
  move(70);
  expect(toolbar.getAttribute('data-revealed')).toBe('true');
  move(200);
  expect(toolbar.hasAttribute('data-revealed')).toBe(false);
});
it('releases shortcut capture when the picture input loses focus programmatically', async () => {
  const inputFocus = vi.fn(async () => {});
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus,
      },
    },
  });
  const view = render(<RemoteDesktopViewerWindow />);
  await act(async () => {});
  const stage = view.container.querySelector<HTMLDivElement>('#stage')!;
  const input = view.container.querySelector<HTMLTextAreaElement>('#keyboard-input')!;
  act(() => stage.focus());
  expect(inputFocus).toHaveBeenLastCalledWith(1, true);
  act(() => input.focus());
  expect(inputFocus).toHaveBeenLastCalledWith(1, true);
  act(() => input.blur());
  expect(inputFocus).toHaveBeenLastCalledWith(1, false);
  act(() => stage.focus());
  expect(inputFocus).toHaveBeenLastCalledWith(1, true);
  act(() => stage.blur());
  expect(inputFocus).toHaveBeenLastCalledWith(1, false);
});

it('offers native and follow window with confirmed dimensions and no separate mode list', async () => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  lifecycle.resolutionModes.mockResolvedValue([
    { id: 'hd', width: 1920, height: 1080, current: false },
    { id: 'qhd', width: 2560, height: 1440, current: true, native: true },
  ]);
  render(<RemoteDesktopViewerWindow />);
  const state: ViewerSnapshot = {
    target: { deviceId: 'host', name: 'Mac' },
    status: 'live',
    error: null,
    controlling: true,
    controlPending: false,
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      platform: 'darwin',
      displays: [{ id: 'one', name: 'Display', width: 2560, height: 1440 }],
      displayModes: true,
      viewerDisplay: true,
      viewerDisplayRestore: true,
    },
    displayId: 'one',
    transport: 'direct',
    latency: null,
    settings: { fps: 30, quality: 'auto', audio: false },
    ready: true,
    preferences: {
      audio: false,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    turnAvailable: null,
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
  };
  await act(async () => lifecycle.update?.(state));
  fireEvent.click(screen.getByRole('button', { name: '影音' }));
  const panel = within(screen.getByRole('dialog', { name: '影音' }));
  expect(panel.queryByRole('combobox', { name: '画面比例' })).toBeNull();
  expect(panel.queryByRole('combobox', { name: '电脑分辨率' })).toBeNull();
  expect(lifecycle.resolutionModes).not.toHaveBeenCalled();
  const native = panel.getByRole('radio', { name: '远端原生' });
  const follow = panel.getByRole('radio', { name: '跟随窗口' });
  expect(native.getAttribute('aria-checked')).toBe('true');
  expect(panel.getByText('2560 × 1440')).toBeTruthy();
  fireEvent.click(follow);
  expect(lifecycle.followWindow).toHaveBeenCalledOnce();
  await act(async () => lifecycle.update?.({ ...state, fittedDisplay: { width: 1512, height: 982 } }));
  expect(follow.getAttribute('aria-checked')).toBe('true');
  expect(panel.getByText('1512 × 982')).toBeTruthy();
  const button = (name: string) => panel.getByRole('button', { name });
  expect(panel.queryByRole('switch', { name: '声音' })).toBeNull();
  expect(panel.queryByRole('switch', { name: '被控端静音' })).toBeNull();
  fireEvent.click(button('自定义分辨率'));
  expect(panel.queryByRole('radio', { name: '跟随窗口' })).toBeNull();
  fireEvent.click(button('1920 × 1080'));
  fireEvent.click(button('返回'));
  expect(document.activeElement).toBe(button('自定义分辨率'));
  expect(lifecycle.fixedResolution).not.toHaveBeenCalled();
  fireEvent.click(button('自定义分辨率'));
  fireEvent.click(panel.getByRole('radio', { name: '16:9' }));
  fireEvent.click(button('1920 × 1080'));
  const width = panel.getByRole('textbox', { name: '宽度' }) as HTMLInputElement;
  const height = panel.getByRole('textbox', { name: '高度' }) as HTMLInputElement;
  fireEvent.change(width, { target: { value: '1600' } });
  expect(height.value).toBe('900');
  fireEvent.click(button('切换竖屏'));
  expect(width.value).toBe('900');
  expect(height.value).toBe('1600');
  fireEvent.click(button('锁定比例'));
  fireEvent.change(height, { target: { value: '2561' } });
  expect(button('应用分辨率').hasAttribute('disabled')).toBe(true);
  fireEvent.change(height, { target: { value: '1513' } });
  expect(lifecycle.fixedResolution).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(button('应用分辨率')));
  expect(lifecycle.fixedResolution).toHaveBeenCalledExactlyOnceWith({ width: 900, height: 1513 });
  await act(async () =>
    lifecycle.update?.({
      ...state,
      fittedDisplay: { fixed: true, width: 900, height: 1513 },
    }),
  );
  expect(button('自定义 · 900 × 1513').getAttribute('aria-pressed')).toBe('true');
  expect(panel.queryByRole('textbox', { name: '宽度' })).toBeNull();
  expect(panel.getByText('900 × 1513')).toBeTruthy();
  expect(panel.getByRole('radio', { name: '跟随窗口' }).getAttribute('aria-checked')).toBe('false');
  const original = panel.getByRole('radio', { name: '远端原生' });
  expect(original.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(original);
  expect(lifecycle.restoreDisplay).toHaveBeenCalledOnce();
  fireEvent.click(button('自定义 · 900 × 1513'));
  expect(panel.getByRole('textbox', { name: '宽度' })).toBeTruthy();
  await act(async () => lifecycle.update?.({ ...state, ready: false, controlling: false }));
  expect(panel.queryByRole('textbox', { name: '宽度' })).toBeNull();
  await act(async () =>
    lifecycle.update?.({
      ...state,
      caps: { ...state.caps!, systemAudio: true, hostMute: true },
    }),
  );
  expect(panel.getByRole('switch', { name: '声音' }).hasAttribute('disabled')).toBe(false);
  expect(panel.getByRole('switch', { name: '被控端静音' }).hasAttribute('disabled')).toBe(false);
  await act(async () => lifecycle.update?.({ ...state, controlling: false }));
  expect(panel.getByRole('radio', { name: '跟随窗口' }).hasAttribute('disabled')).toBe(true);
  await act(async () => lifecycle.update?.({ ...state, caps: { ...state.caps!, viewerDisplayRestore: false, resolutionRestore: true } }));
  expect(panel.queryByRole('radio', { name: '跟随窗口' })).toBeNull();
  const resolution = await panel.findByRole('combobox', { name: '电脑分辨率' });
  expect(resolution.textContent).toBe('2560 × 1440 · 原生');
});

it('explains why a manual clipboard transfer failed and clears it on the next attempt', async () => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () =>
    lifecycle.update?.({
      turnAvailable: null,
      preferences: {
        audio: true,
        privacyScreen: false,
        hostMute: false,
        clipboardSync: false,
        lockOnExit: false,
        localIme: false,
        smartKeyMapping: true,
        captureSystemShortcuts: false,
        connectionRoute: 'auto',
      },
      safety: { privacyActive: false, notice: null, clipboardProgress: null },
      receiveRate: null,
      closing: false,
      credential: null,
      credentialBusy: false,
      credentialNotice: null,
      fittedDisplay: null,
      target: { deviceId: 'host', name: 'Mac' },
      ready: true,
      controlling: true,
      controlPending: false,
      status: 'live',
      error: null,
      displayId: 'one',
      transport: 'direct',
      videoQuality: null,
      latency: null,
      settings: { fps: 30, quality: 'auto', audio: false },
      caps: {
        version: 1,
        enabled: true,
        canControl: true,
        clipboardContent: true,
        platform: 'darwin',
        displays: [],
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '剪贴板' }));
  const panel = within(screen.getByRole('dialog', { name: '剪贴板' }));
  expect(panel.getByText(i18n.t('remoteDesktop.viewer.clipboardShortcutHint'))).toBeDefined();
  const paste = panel.getByRole('button', { name: i18n.t('remoteDesktop.paste') });
  lifecycle.clipboard.mockRejectedValueOnce(new Error('CLIPBOARD_UNSUPPORTED'));
  fireEvent.click(paste);
  expect(lifecycle.clipboard).toHaveBeenCalledWith('paste');
  const unsupported = i18n.t('remoteDesktop.viewer.clipboardUnsupported');
  await waitFor(() => expect(screen.getByText(unsupported)).toBeDefined());
  fireEvent.click(paste);
  await waitFor(() => expect(screen.queryByText(unsupported)).toBeNull());
  // An earlier queued transfer failing late must not overwrite the latest result.
  let failEarlier!: (error: Error) => void;
  lifecycle.clipboard.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        failEarlier = reject;
      }),
  );
  fireEvent.click(paste);
  fireEvent.click(panel.getByRole('button', { name: i18n.t('remoteDesktop.copy') }));
  await act(async () => failEarlier(new Error('CLIPBOARD_UNSUPPORTED')));
  expect(screen.queryByText(unsupported)).toBeNull();
  // A stopped connection reports itself; no clipboard notice.
  lifecycle.clipboard.mockRejectedValueOnce(new Error('DESKTOP_STOPPED'));
  await act(async () => fireEvent.click(paste));
  expect(screen.queryByText(i18n.t('remoteDesktop.viewer.clipboardPasteFailed'))).toBeNull();
});

async function mountMultiDisplayViewer() {
  await i18n.changeLanguage('zh-CN');
  const prevScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  onTestFinished(() => {
    Element.prototype.scrollIntoView = prevScrollIntoView;
  });
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  const multi: ViewerSnapshot = {
    target: { deviceId: 'host', name: 'Office PC' },
    ready: true,
    controlling: true,
    controlPending: false,
    status: 'live',
    error: null,
    displayId: 'd1',
    transport: 'direct',
    latency: 12,
    settings: { fps: 30, quality: 'auto', audio: false },
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      platform: 'win32',
      displays: [
        { id: 'd1', name: 'Main 4K', width: 3840, height: 2160 },
        { id: 'd2', name: '', width: 1920, height: 1080 },
      ],
    },
    turnAvailable: null,
    preferences: {
      audio: false,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
  };
  return multi;
}

it('shows smart key mapping, fullscreen capture, permission prompt, and platform system shortcuts in the keyboard panel', async () => {
  await i18n.changeLanguage('en');
  fullscreen.isMac = true;
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: {
      platform: 'darwin',
      onFullscreenChange: () => () => {},
      getFullscreenState: async () => false,
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
        close: vi.fn(async () => {}),
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () => {});

  const makeSnapshot = (
    platform: 'win32' | 'darwin',
    shortcutCaptureStatus: ViewerSnapshot['shortcutCaptureStatus'] = 'idle',
  ): ViewerSnapshot => ({
    target: { deviceId: 'host-kb', name: 'Office-PC' },
    ready: true,
    controlling: true,
    controlPending: false,
    status: 'live',
    error: null,
    displayId: 'd1',
    transport: 'direct',
    latency: 5,
    settings: { fps: 30, quality: 'auto', audio: true },
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      platform,
      displays: [{ id: 'd1', name: 'Main', width: 1920, height: 1080 }],
    },
    preferences: {
      audio: true,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      connectionRoute: 'auto',
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: true,
    },
    shortcutCaptureStatus,
    turnAvailable: null,
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
    composition: null,
  });

  act(() => lifecycle.update?.(makeSnapshot('win32', 'permission')));

  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('remoteDesktop.viewer.keyboardPanel') }),
  );
  const smartToggle = await screen.findByLabelText(
    i18n.t('remoteDesktop.viewer.smartKeyMapping'),
  );
  fireEvent.click(smartToggle);
  expect(lifecycle.preference).toHaveBeenCalledWith({ smartKeyMapping: false });

  const captureToggle = screen.getByLabelText(
    i18n.t('remoteDesktop.viewer.captureSystemShortcuts'),
  );
  fireEvent.click(captureToggle);
  expect(lifecycle.preference).toHaveBeenCalledWith({ captureSystemShortcuts: false });

  const permButton = screen.getByRole('button', {
    name: i18n.t('remoteDesktop.viewer.openAccessibilitySettings'),
  });
  fireEvent.click(permButton);
  expect(lifecycle.openShortcutPermission).toHaveBeenCalledOnce();

  const cadButton = screen.getByRole('button', {
    name: /Windows Security/i,
  });
  fireEvent.click(cadButton);
  expect(lifecycle.keys).toHaveBeenCalledWith(['ControlLeft', 'AltLeft', 'Delete']);

  act(() => lifecycle.update?.(makeSnapshot('darwin', 'idle')));
  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('remoteDesktop.viewer.keyboardPanel') }),
  );
  expect(await screen.findByRole('button', { name: /Spotlight Search/i })).toBeTruthy();
  expect(screen.queryByLabelText(i18n.t('remoteDesktop.viewer.smartKeyMapping'))).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: i18n.t('remoteDesktop.viewer.openAccessibilitySettings'),
    }),
  ).toBeNull();
});

it('offers window following only on supported hosts and uses the same fallback display label as the tabs', async () => {
  const multi = await mountMultiDisplayViewer();
  const active: ViewerSnapshot = {
    ...multi,
    caps: { ...multi.caps!, platform: 'darwin', windowDisplay: true },
    windowTarget: 'd2',
  };
  const follow = () => screen.queryByRole('switch', { name: '自动跟随窗口切屏' });
  const move = () => screen.queryByRole('button', { name: '将当前窗口移到此屏幕' });
  const hint = () => screen.queryByRole('button', { name: '窗口在 显示屏 2 · 切换过去' });
  await act(async () => lifecycle.update?.(multi));
  fireEvent.click(screen.getByRole('button', { name: '影音' }));
  expect(follow()).toBeNull();
  expect(move()).toBeNull();
  act(() => lifecycle.update?.({ ...active, controlling: false }));
  expect(follow()?.hasAttribute('disabled')).toBe(true);
  expect(move()?.hasAttribute('disabled')).toBe(true);
  expect(hint()).toBeNull();
  act(() => lifecycle.update?.({ ...active, hasSiblingWindows: true }));
  expect(follow()).toBeNull();
  expect(move()).toBeNull();
  expect(hint()).toBeNull();
  act(() => lifecycle.update?.({ ...active, window: { app: 'Editor' } }));
  expect(follow()).toBeNull();
  expect(move()).toBeNull();
  expect(hint()).toBeNull();
  act(() => lifecycle.update?.(active));
  expect(follow()?.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(follow()!);
  expect(lifecycle.setFollowWindow).toHaveBeenCalledWith(false);
  fireEvent.click(hint()!);
  expect(lifecycle.selectDisplay).toHaveBeenCalledWith('d2');
  await act(async () => fireEvent.click(move()!));
  expect(lifecycle.moveWindowHere).toHaveBeenCalledOnce();
});

it('shows a quick display switcher in the toolbar for multi-display desktop sessions and hides it otherwise', async () => {
  const multi = await mountMultiDisplayViewer();
  act(() => lifecycle.update?.(multi));
  const toolbar = document.querySelector('.remote-viewer-toolbar')!;
  const tablist = within(toolbar as HTMLElement).getByRole('tablist', {
    name: i18n.t('remoteDesktop.display'),
  });
  const firstTab = within(tablist).getByRole('tab', {
    name: i18n.t('remoteDesktop.displayNamed', { number: 1, name: 'Main 4K' }),
  }) as HTMLButtonElement;
  const secondTab = within(tablist).getByRole('tab', {
    name: i18n.t('remoteDesktop.displayNumber', { number: 2 }),
  }) as HTMLButtonElement;
  expect(firstTab.getAttribute('aria-selected')).toBe('true');
  expect(secondTab.getAttribute('aria-selected')).toBe('false');
  expect(secondTab.disabled).toBe(false);
  expect(secondTab.textContent).toBe(i18n.t('remoteDesktop.displayNumber', { number: 2 }));
  fireEvent.click(secondTab);
  expect(lifecycle.selectDisplay).toHaveBeenCalledExactlyOnceWith('d2');

  act(() => lifecycle.update?.({ ...multi, controlPending: true }));
  expect(
    (
      within(tablist).getByRole('tab', {
        name: i18n.t('remoteDesktop.displayNumber', { number: 2 }),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);

  act(() =>
    lifecycle.update?.({
      ...multi,
      caps: { ...multi.caps!, displays: [multi.caps!.displays[0]] },
    }),
  );
  expect(
    within(toolbar as HTMLElement).queryByRole('tablist', {
      name: i18n.t('remoteDesktop.display'),
    }),
  ).toBeNull();

  act(() => lifecycle.update?.({ ...multi, status: 'stopped', ready: false }));
  expect(
    within(toolbar as HTMLElement).queryByRole('tablist', {
      name: i18n.t('remoteDesktop.display'),
    }),
  ).toBeNull();

  act(() =>
    lifecycle.update?.({
      ...multi,
      target: { deviceId: 'host', name: 'Office PC', handoff: 'req1' },
    }),
  );
  expect(
    within(toolbar as HTMLElement).queryByRole('tablist', {
      name: i18n.t('remoteDesktop.display'),
    }),
  ).toBeNull();
});

it('keeps fullscreen toolbar select tracking intact when display tabs unmount without disturbing panel selects', async () => {
  fullscreen.value = true;
  await i18n.changeLanguage('zh-CN');
  const prevScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  onTestFinished(() => {
    Element.prototype.scrollIntoView = prevScrollIntoView;
  });
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  lifecycle.resolutionModes.mockResolvedValue([
    { id: 'hd', width: 1920, height: 1080, current: false },
    { id: '4k', width: 3840, height: 2160, current: true, native: true },
  ]);
  render(<RemoteDesktopViewerWindow />);
  const multi: ViewerSnapshot = {
    target: { deviceId: 'host', name: 'Office PC' },
    ready: true,
    controlling: true,
    controlPending: false,
    status: 'live',
    error: null,
    displayId: 'd1',
    transport: 'direct',
    latency: 12,
    settings: { fps: 30, quality: 'auto', audio: false },
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      platform: 'win32',
      displayModes: true,
      resolutionRestore: true,
      displays: [
        { id: 'd1', name: 'Main 4K', width: 3840, height: 2160 },
        { id: 'd2', name: 'Side HD', width: 1920, height: 1080 },
      ],
    },
    turnAvailable: null,
    preferences: {
      audio: false,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
  };
  const single: ViewerSnapshot = {
    ...multi,
    caps: { ...multi.caps!, displays: [multi.caps!.displays[0]] },
  };
  await act(async () => lifecycle.update?.(multi));

  const toolbar = document.querySelector('.remote-viewer-toolbar')!;
  fireEvent.pointerMove(window, { clientY: 0 });
  expect(toolbar.getAttribute('data-revealed')).toBe('true');

  expect(
    within(toolbar as HTMLElement).getByRole('tablist', {
      name: i18n.t('remoteDesktop.display'),
    }),
  ).toBeTruthy();

  fireEvent.click(
    within(toolbar as HTMLElement).getByRole('button', {
      name: i18n.t('remoteDesktop.viewer.displayPanel'),
    }),
  );
  fireEvent.click(
    await screen.findByRole('combobox', {
      name: i18n.t('remoteDesktop.viewer.resolution'),
    }),
  );
  expect(toolbar.getAttribute('data-select-open')).toBe('true');

  act(() => lifecycle.update?.(single));
  expect(
    within(toolbar as HTMLElement).queryByRole('tablist', {
      name: i18n.t('remoteDesktop.display'),
    }),
  ).toBeNull();
  expect(toolbar.getAttribute('data-select-open')).toBe('true');

  act(() =>
    lifecycle.update?.({
      ...single,
      caps: { ...single.caps!, resolutionRestore: false },
    }),
  );
  expect(toolbar.getAttribute('data-select-open')).toBeNull();
});

it('shows one-click multi-display window action only when host supports multiDisplay and reflects open sibling windows', async () => {
  await i18n.changeLanguage('en');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
        openDisplay: vi.fn(async () => {}),
        mergeDisplay: vi.fn(async () => {}),
        mergeAllDisplays: vi.fn(async () => {}),
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () => {});

  const baseSnapshot: ViewerSnapshot = {
    target: { deviceId: 'host-1', name: 'XD-PC' },
    ready: true,
    controlling: true,
    controlPending: false,
    status: 'live',
    error: null,
    displayId: 'd1',
    siblingDisplays: [],
    audioOwner: true,
    transport: 'direct',
    latency: 8,
    settings: { fps: 30, quality: 'auto', audio: true },
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      platform: 'win32',
      systemAudio: true,
      displays: [
        { id: 'd1', name: 'Display 1', width: 1920, height: 1080 },
        { id: 'd2', name: 'Display 2', width: 1920, height: 1080 },
      ],
    },
    turnAvailable: null,
    preferences: {
      audio: true,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
  };

  act(() => lifecycle.update?.(baseSnapshot));
  const tablist = screen.getByRole('tablist', { name: i18n.t('remoteDesktop.display') });
  expect(within(tablist).getByRole('tab', { name: 'Display 1' }).getAttribute('aria-selected')).toBe('true');
  const tab2 = within(tablist).getByRole('tab', { name: 'Display 2' });
  expect(tab2.getAttribute('aria-selected')).toBe('false');
  fireEvent.click(tab2);
  expect(lifecycle.selectDisplay).toHaveBeenCalledWith('d2');
  expect(
    screen.queryByRole('button', {
      name: i18n.t('remoteDesktop.viewer.detachDisplayWindow', { display: 'Display 2' }),
    }),
  ).toBeNull();

  act(() =>
    lifecycle.update?.({
      ...baseSnapshot,
      caps: { ...baseSnapshot.caps!, multiDisplay: true },
    }),
  );
  expect(within(tablist).getAllByRole('tab')).toHaveLength(2);
  for (const tabButton of within(tablist).getAllByRole('tab')) {
    expect(tabButton.getAttribute('title')).toBeNull();
    expect(tabButton.getAttribute('data-state')).toBe('closed');
  }
  expect(document.querySelectorAll('[title]')).toHaveLength(0);

  const keyboardInput = document.getElementById('keyboard-input') as HTMLElement;
  keyboardInput.focus();
  fireEvent.keyDown(window, { code: 'Digit2', metaKey: true });
  expect(lifecycle.selectDisplay).toHaveBeenCalledTimes(1);

  (document.activeElement as HTMLElement | null)?.blur();
  fireEvent.keyDown(window, { code: 'Digit2', metaKey: true });
  expect(lifecycle.selectDisplay).toHaveBeenCalledTimes(2);
  expect(lifecycle.selectDisplay).toHaveBeenLastCalledWith('d2');

  const detachActiveBtn = screen.getByRole('button', {
    name: i18n.t('remoteDesktop.viewer.detachDisplayWindow', { display: 'Display 1' }),
  });
  fireEvent.click(detachActiveBtn);
  expect(lifecycle.detachDisplay).toHaveBeenCalledWith('d1', 'd2', undefined);

  const detachBtn = screen.getByRole('button', {
    name: i18n.t('remoteDesktop.viewer.detachDisplayWindow', { display: 'Display 2' }),
  });
  fireEvent.click(detachBtn);
  expect(lifecycle.openDisplay).toHaveBeenCalledWith('d2', undefined);

  const tab2Button = within(tablist).getByRole('tab', { name: 'Display 2' });
  const tab2Container = tab2Button.closest('.remote-viewer-tab') as HTMLElement;
  const captureSpy = vi.fn();
  tab2Container.setPointerCapture = captureSpy;
  fireEvent.pointerDown(tab2Button, { button: 0, pointerId: 7, clientX: 200, clientY: 20 });
  expect(captureSpy).not.toHaveBeenCalled();
  fireEvent.pointerUp(window, { button: 0, pointerId: 7, clientX: 200, clientY: 20 });
  fireEvent.click(tab2Button);
  expect(lifecycle.selectDisplay).toHaveBeenCalledTimes(3);

  fireEvent.pointerDown(tab2Button, { button: 0, pointerId: 8, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(window, { pointerId: 8, clientX: 200, clientY: 80, screenX: 400, screenY: 160 });
  expect(captureSpy).toHaveBeenCalledWith(8);
  expect(document.querySelector('.remote-viewer-drag-ghost')?.textContent).toContain(
    i18n.t('remoteDesktop.viewer.dragToDetachHint', { display: 'Display 2' }),
  );
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(document.querySelector('.remote-viewer-drag-ghost')).toBeNull();

  fireEvent.pointerDown(tab2Button, { button: 0, pointerId: 9, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(window, { pointerId: 9, clientX: 200, clientY: 90, screenX: 420, screenY: 180 });
  fireEvent.pointerUp(window, { button: 0, pointerId: 9, clientX: 200, clientY: 90, screenX: 420, screenY: 180 });
  expect(lifecycle.openDisplay).toHaveBeenLastCalledWith('d2', { screenX: 420, screenY: 180 });
  await Promise.resolve();
  fireEvent.click(tab2Button);
  expect(lifecycle.selectDisplay).toHaveBeenCalledTimes(3);

  fireEvent.contextMenu(tab2Button);
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: i18n.t('remoteDesktop.viewer.detachToNewWindow'),
    }),
  );
  expect(lifecycle.openDisplay).toHaveBeenCalledTimes(3);

  act(() =>
    lifecycle.update?.({
      ...baseSnapshot,
      caps: {
        ...baseSnapshot.caps!,
        multiDisplay: true,
        displays: [
          { id: 'd1', name: 'DELL U2719D (1)', width: 2560, height: 1440 },
          { id: 'd2', name: 'DELL U2719D (2)', width: 2560, height: 1440 },
        ],
      },
      siblingDisplays: ['d2'],
      hasSiblingWindows: true,
      windowRole: 'primary',
      dropTarget: true,
      audioOwner: false,
    }),
  );
  const window1Tabs = within(tablist).getAllByRole('tab');
  expect(window1Tabs).toHaveLength(1);
  expect(window1Tabs[0]!.textContent).toBe(
    i18n.t('remoteDesktop.displayNamed', { number: 1, name: 'DELL U2719D' }),
  );
  expect(window1Tabs[0]!.getAttribute('title')).toBeNull();
  expect(window1Tabs[0]!.getAttribute('data-state')).toBe('closed');
  expect(document.querySelectorAll('[title]')).toHaveLength(0);
  expect(screen.getByText(i18n.t('remoteDesktop.viewer.dropToMergeSlot'))).toBeTruthy();

  act(() =>
    lifecycle.update?.({
      ...baseSnapshot,
      displayId: 'd2',
      caps: {
        ...baseSnapshot.caps!,
        multiDisplay: true,
        displays: [
          { id: 'd1', name: 'DELL U2719D (1)', width: 2560, height: 1440 },
          { id: 'd2', name: 'DELL U2719D (2)', width: 2560, height: 1440 },
        ],
      },
      ownedDisplays: ['d2'],
      siblingDisplays: ['d1'],
      hasSiblingWindows: true,
      windowRole: 'child',
      dropTarget: false,
      audioOwner: false,
    }),
  );
  const window2Tabs = within(tablist).getAllByRole('tab');
  expect(window2Tabs).toHaveLength(1);
  expect(window2Tabs[0]!.getAttribute('data-display-number')).toBe('2');
  expect(window2Tabs[0]!.getAttribute('aria-label')).toBe(
    i18n.t('remoteDesktop.displayNamed', { number: 2, name: 'DELL U2719D' }),
  );
  expect(window2Tabs[0]!.textContent).toBe(
    i18n.t('remoteDesktop.displayNamed', { number: 2, name: 'DELL U2719D' }),
  );
  expect(window2Tabs[0]!.getAttribute('title')).toBeNull();
  expect(window2Tabs[0]!.getAttribute('data-state')).toBe('closed');
  expect(document.querySelectorAll('[title]')).toHaveLength(0);
  expect(window2Tabs[0]!.closest('.remote-viewer-tab')?.getAttribute('data-draggable')).toBe('true');

  fireEvent.pointerDown(window2Tabs[0]!, { button: 0, pointerId: 10, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(window, { pointerId: 10, clientX: 250, clientY: 20, screenX: 450, screenY: 60 });
  expect(document.querySelector('.remote-viewer-drag-ghost')?.textContent).toContain(
    i18n.t('remoteDesktop.viewer.dragChildToMergeHint', {
      display: i18n.t('remoteDesktop.displayNamed', { number: 2, name: 'DELL U2719D' }),
    }),
  );
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(document.querySelector('.remote-viewer-drag-ghost')).toBeNull();

  fireEvent.contextMenu(window2Tabs[0]!);
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: i18n.t('remoteDesktop.viewer.returnToMainWindow'),
    }),
  );
  expect(lifecycle.mergeDisplay).toHaveBeenCalledWith('d2', true);

  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('remoteDesktop.viewer.displayPanel') }),
  );
  expect(await screen.findByText(i18n.t('remoteDesktop.viewer.audioInOtherWindow'))).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: i18n.t('remoteDesktop.viewer.mergeIntoWindow') }),
  ).toBeNull();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteDesktop.viewer.returnToMainWindow') }),
  ).toBeTruthy();
  expect(document.querySelectorAll('[title]')).toHaveLength(0);
});

it('closes a Windows child display window directly back to main without disconnect dialog', async () => {
  fullscreen.isMac = false;
  const closeSpy = vi.fn(async () => {});
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      platform: 'win32',
      windowMinimize: vi.fn(),
      windowMaximize: vi.fn(),
      windowClose: vi.fn(),
      onWindowMaximizedChange: () => () => {},
      getWindowMaximizedState: async () => false,
      onFullscreenChange: () => () => {},
      getFullscreenState: async () => false,
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
        close: closeSpy,
        openDisplay: vi.fn(async () => {}),
        mergeDisplay: vi.fn(async () => {}),
        mergeAllDisplays: vi.fn(async () => {}),
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  await act(async () => {});

  act(() =>
    lifecycle.update?.({
      target: { deviceId: 'host-1', name: 'XD-PC', displayId: 'd2' },
      ready: true,
      controlling: true,
      controlPending: false,
      status: 'live',
      error: null,
      displayId: 'd2',
      ownedDisplays: ['d2'],
      siblingDisplays: ['d1'],
      hasSiblingWindows: true,
      windowRole: 'child',
      audioOwner: false,
      transport: 'direct',
      latency: 4,
      settings: { fps: 30, quality: 'auto', audio: true },
      caps: {
        version: 1,
        enabled: true,
        canControl: true,
        platform: 'win32',
        multiDisplay: true,
        displays: [
          { id: 'd1', name: 'DELL U2719D (1)', width: 2560, height: 1440 },
          { id: 'd2', name: 'DELL U2719D (2)', width: 2560, height: 1440 },
        ],
      },
      turnAvailable: null,
      preferences: {
        audio: true,
        privacyScreen: false,
        hostMute: false,
        clipboardSync: false,
        lockOnExit: false,
        localIme: false,
        smartKeyMapping: true,
        captureSystemShortcuts: false,
        connectionRoute: 'auto',
      },
      safety: { privacyActive: false, notice: null, clipboardProgress: null },
      receiveRate: null,
      videoQuality: null,
      closing: false,
      credential: null,
      credentialBusy: false,
      credentialNotice: null,
      fittedDisplay: null,
    }),
  );

  const returnCloseBtn = screen.getByRole('button', {
    name: i18n.t('remoteDesktop.viewer.returnToMainWindow'),
  });
  fireEvent.click(returnCloseBtn);
  expect(closeSpy).toHaveBeenCalledWith(1);
  expect(screen.queryByText(i18n.t('remoteDesktop.viewer.confirmDisconnect'))).toBeNull();
});

it('switches connection route from Display & Sound and explains when relay has no TURN server', async () => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  render(<RemoteDesktopViewerWindow />);
  const base: ViewerSnapshot = {
    preferences: {
      audio: true,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
      connectionRoute: 'auto',
    },
    turnAvailable: null,
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
    target: { deviceId: 'host', name: 'Mac' },
    ready: true,
    controlling: false,
    controlPending: false,
    status: 'live',
    error: null,
    displayId: 'one',
    transport: 'direct',
    latency: null,
    settings: { fps: 30, quality: 'auto', audio: false },
    caps: null,
  };
  await act(async () => lifecycle.update?.(base));
  fireEvent.click(screen.getByRole('button', { name: '影音' }));
  const panel = within(screen.getByRole('dialog', { name: '影音' }));
  expect(
    panel.getByRole('button', { name: i18n.t('remoteDesktop.viewer.connectionRouteHint') }),
  ).toBeDefined();
  fireEvent.click(panel.getByRole('radio', { name: i18n.t('remoteDesktop.viewer.routeRelay') }));
  expect(lifecycle.connectionRoute).toHaveBeenCalledExactlyOnceWith('relay');
  await act(async () =>
    lifecycle.update?.({
      ...base,
      preferences: { ...base.preferences, connectionRoute: 'relay' },
      turnAvailable: false,
    }),
  );
  expect(
    panel.getByText(i18n.t('remoteDesktop.viewer.connectionRouteRelayUnavailable')),
  ).toBeDefined();
});

it('exposes the remote input source switcher, local IME toggle, and visible composition preedit bar', async () => {
  await i18n.changeLanguage('zh-CN');
  Object.assign(window, {
    electronAPI: {
      remoteDesktopViewer: {
        onActive: () => () => {},
        onLocale: () => () => {},
        onCloseRequested: () => () => {},
        state: async () => ({ generation: 1 }),
        rendererReady: async () => {},
        presentationReady: async () => {},
        inputFocus: async () => {},
      },
    },
  });
  const view = render(<RemoteDesktopViewerWindow />);
  const snapshot: ViewerSnapshot = {
    target: { deviceId: 'host', name: 'Mac' },
    status: 'live',
    error: null,
    controlling: true,
    controlPending: false,
    caps: {
      version: 1,
      enabled: true,
      canControl: true,
      platform: 'darwin',
      displays: [{ id: 'one', name: 'Display', width: 1920, height: 1080 }],
      extendedKeys: true,
      switchInputSource: true,
    },
    displayId: 'one',
    transport: 'direct',
    latency: null,
    settings: { fps: 30, quality: 'auto', audio: false },
    ready: true,
    preferences: {
      audio: false,
      privacyScreen: false,
      hostMute: false,
      clipboardSync: false,
      lockOnExit: false,
      connectionRoute: 'auto',
      localIme: false,
      smartKeyMapping: true,
      captureSystemShortcuts: false,
    },
    turnAvailable: null,
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    videoQuality: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
    composition: null,
  };
  await act(async () => lifecycle.update?.(snapshot));
  const switcher = screen.getByRole('button', {
    name: i18n.t('remoteDesktop.viewer.switchInputSource'),
  });
  expect((switcher as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(switcher);
  expect(lifecycle.switchInputSource).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteDesktop.viewer.displayPanel') }));
  const panel = within(screen.getByRole('dialog', { name: i18n.t('remoteDesktop.viewer.displayPanel') }));
  const toggle = panel.getByRole('switch', { name: i18n.t('remoteDesktop.viewer.localIme') });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(lifecycle.preference).toHaveBeenCalledWith({ localIme: true });

  await act(async () =>
    lifecycle.update?.({
      ...snapshot,
      preferences: { ...snapshot.preferences, localIme: true },
      composition: { active: true, text: 'fang dong' },
    }),
  );
  expect((switcher as HTMLButtonElement).disabled).toBe(true);
  const imeBar = view.container.querySelector<HTMLDivElement>('.remote-viewer-ime-bar')!;
  expect(imeBar.getAttribute('data-composing')).toBe('true');
  expect(imeBar.textContent).toContain('fang dong');
});
