import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppShortcutOverrides, getEffectiveAppShortcuts } from '../../../shared/appShortcuts';
import { getAppShortcutStore, registerAppShortcutIpc } from '../index';
import { registerGlobalAppShortcuts } from '../registerGlobalAppShortcuts';
import { withPendingVoiceShortcutCandidate } from '../../voice-input/shortcutRegistrationEvents';

const native = vi.hoisted(() => ({
  keys: new Map<string, () => void>(),
  carbonKeys: new Set<string>(),
  focusedWindow: { webContents: { id: 1, send: vi.fn() } },
  invoke: vi.fn(),
  on: vi.fn(),
  directory: '',
}));
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => native.directory, on: vi.fn(), once: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => native.focusedWindow },
  ipcMain: { handle: native.invoke, on: native.on },
  globalShortcut: {
    register(key: string, callback: () => void) {
      if (native.keys.has(key) || native.carbonKeys.has(key)) return false;
      native.keys.set(key, callback);
      return true;
    },
    unregister: (key: string) => native.keys.delete(key),
  },
}));

vi.mock('../../appSessionState.js', () => ({ onAppSessionCommitted: () => () => {} }));
vi.mock('../../remote-desktop/awayGuardShortcut.js', () => ({ takeAwayGuardShortcut: vi.fn() }));
vi.mock('../../voice-input/VoiceInputDataStore.js', () => ({
  voiceInputDataStore: { getSettings: () => ({ shortcut: null }), subscribeShortcut: () => () => {} },
}));
vi.mock('../../linuxX11Session.js', () => ({ isLinuxX11Session: () => true }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));

function key(code: string) {
  return { code, ctrl: false, alt: false, meta: false, shift: false };
}
let setBinding: (event: object, id: string, combo: ReturnType<typeof key> | null) => Promise<unknown>;
let setRecording: (event: object, active: boolean) => void;
let getBindings: (event: object) => void;
async function setOverride(id: string, code: string | null) {
  return setBinding({}, id, code === null ? null : key(code));
}
function record(active: boolean) {
  setRecording({ sender: { once: vi.fn() } }, active);
}
function snapshot(): { overrides: AppShortcutOverrides; globalFailures: string[] } {
  const event = { returnValue: undefined };
  getBindings(event);
  return event.returnValue!;
}
function disk() {
  return JSON.parse(fs.readFileSync(path.join(native.directory, 'app-shortcuts.v1.json'), 'utf8')).overrides;
}


describe('desktop global shortcuts', () => {
  const showMainWindow = vi.fn();
  let stop: (() => void) | undefined;
  beforeAll(() => {
    registerAppShortcutIpc();
    setBinding = native.invoke.mock.calls.find(([channel]) => channel === 'app-shortcuts:set-override')![1];
    setRecording = native.on.mock.calls.find(([channel]) => channel === 'app-shortcuts:set-recording')![1];
    getBindings = native.on.mock.calls.find(([channel]) => channel === 'app-shortcuts:get')![1];
  });
  beforeEach(() => {
    vi.stubEnv('XDT_DISABLE_GLOBAL_SHORTCUTS', '');
    native.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-shortcut-'));
    native.keys.clear();
    native.carbonKeys.clear();
    showMainWindow.mockClear();
    getAppShortcutStore().resetAll();
    getAppShortcutStore().setOverride('region-screenshot', null);
  });
  afterEach(() => {
    record(false);
    stop?.();
    stop = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(native.directory, { recursive: true, force: true });
  });

  it('不注册已禁用的系统快捷键，退出时不碰其他程序占用的按键', async () => {
    vi.stubEnv('XDT_DISABLE_GLOBAL_SHORTCUTS', '1');
    await setOverride('show-main-window', 'F17');
    stop = registerGlobalAppShortcuts({ showMainWindow, captureRegion: vi.fn() });
    expect(native.keys.size).toBe(0);
  });

  it('用户既有按键和语音优先，全局唤起在 X11 下需要显式设置', () => {
    for (const platform of ['darwin', 'win32']) {
      const combo = getEffectiveAppShortcuts({}, platform).get('show-main-window')![0];
      expect(combo).toMatchObject({ code: 'KeyC', alt: true });
      expect(getEffectiveAppShortcuts({ 'copy-session-link': combo }, platform).get('show-main-window')).toEqual([]);
      expect(getEffectiveAppShortcuts({}, platform, [combo]).get('show-main-window')).toEqual([]);
    }
    const overrides = { 'show-main-window': key('F17') };
    expect(getEffectiveAppShortcuts(overrides, 'linux').has('show-main-window')).toBe(false);
    expect(getEffectiveAppShortcuts({}, 'linux', [], true).get('show-main-window')).toEqual([]);
    expect(getEffectiveAppShortcuts(overrides, 'linux', [], true).get('show-main-window')).toEqual([key('F17')]);
  });

  it('语音改绑、失败回退、录制和退出时只释放当前持有的注册', async () => {
    await setOverride('show-main-window', 'F17');
    stop = registerGlobalAppShortcuts({ showMainWindow, captureRegion: vi.fn() });
    const voice = {
      code: 'F17', key: 'F17',
      modifiers: { alt: false, ctrl: false, meta: false, shift: false, fn: false },
    };
    await withPendingVoiceShortcutCandidate(voice, async () => {
      expect(native.keys.has('F17')).toBe(false);
    });
    expect(native.keys.has('F17')).toBe(true);
    const other = vi.fn();
    native.keys.set('F18', other);
    await expect(setOverride('show-main-window', 'F18')).rejects.toThrow('APP_SHORTCUT_UNAVAILABLE');
    native.keys.get('F17')!();
    expect(showMainWindow).toHaveBeenCalledTimes(1);
    expect(disk()['show-main-window']).toEqual(key('F17'));
    stop();
    stop = undefined;
    expect([...native.keys.values()]).toEqual([other]);
  });

  it('系统截图只在明确触发时运行，录制和退出时释放绑定', async () => {
    const captureRegion = vi.fn();
    await setOverride('region-screenshot', 'F17');
    stop = registerGlobalAppShortcuts({ showMainWindow, captureRegion });
    expect(captureRegion).not.toHaveBeenCalled();
    native.keys.get('F17')!();
    expect(captureRegion).toHaveBeenCalledOnce();
    expect(showMainWindow).not.toHaveBeenCalled();
    record(true);
    expect(native.keys.has('F17')).toBe(false);
    record(false);
    native.keys.get('F17')!();
    expect(captureRegion).toHaveBeenCalledTimes(2);
    stop();
    stop = undefined;
    expect(native.keys.has('F17')).toBe(false);
  });

  it('reports occupied saved keys independently without releasing another owner', async () => {
    const otherApp = vi.fn();
    await setOverride('show-main-window', 'F17');
    native.keys.set('F17', otherApp);
    native.keys.set('F18', otherApp);
    stop = registerGlobalAppShortcuts({ showMainWindow, captureRegion: vi.fn() });
    expect(snapshot().globalFailures).toEqual(['show-main-window']);
    await setOverride('copy-session-link', 'F19');
    expect(disk()['copy-session-link']).toEqual(key('F19'));
    await setOverride('show-main-window', null);
    expect(snapshot().globalFailures).toEqual([]);
    expect([...native.keys.values()]).toEqual([otherApp, otherApp]);
  });

  it('releases a tentative key on disk failure and gives the recorder the saved key until cleanup', async () => {
    stop = registerGlobalAppShortcuts({ showMainWindow, captureRegion: vi.fn() });
    await setOverride('show-main-window', 'F17');
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk full'); });
    await expect(setOverride('show-main-window', 'F19')).rejects.toThrow('APP_SHORTCUTS_WRITE_FAILED');
    expect(disk()['show-main-window']).toEqual(key('F17'));
    expect(native.keys.has('F19')).toBe(false);
    native.keys.get('F17')!();
    record(true);
    await setOverride('show-main-window', 'F19');
    expect(native.keys.has('F19')).toBe(false);
    expect(showMainWindow).toHaveBeenCalledTimes(1);
    record(false);
    native.keys.get('F19')!();
    expect(showMainWindow).toHaveBeenCalledTimes(2);
    expect(native.keys.has('F17')).toBe(false);
  });
});
