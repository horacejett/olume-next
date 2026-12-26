import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, ipcMain } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { registerDisplayLanguagePreference } from '../display-language-preference';
import { extractIpcError } from '../../shared/ipcError';
import type { LocalePreference } from '../../shared/locale';

const expose = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: expose },
  webUtils: { getPathForFile: vi.fn() },
  ipcRenderer: {
    sendSync: (channel: string) => channel === 'app-locale:get-preferred-system-locale-sync' ? 'zh-TW' : {},
    on: vi.fn(),
    invoke: (channel: string, ...args: unknown[]) => {
      const pair = vi.mocked(ipcMain.handle).mock.calls.find(([registered]) => registered === channel);
      if (!pair) throw new Error('Unexpected channel');
      return Promise.resolve(pair[1]({ trusted: true } as never, ...args));
    },
  },
  ipcMain: { handle: vi.fn() },
  app: { getPath: vi.fn() },
}));
vi.mock('../logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock('../security/trustedAppRenderer', () => ({
  isTrustedAppRendererEvent: (event: { trusted: boolean }) => event.trusted,
}));

registerDisplayLanguagePreference();
let profile: string;
beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-language-'));
  vi.mocked(app.getPath).mockReturnValue(profile);
});
afterEach(() => fs.rmSync(profile, { recursive: true, force: true }));

function request(operation: 'restore' | 'set' | 'import', language: unknown, trusted = true): Promise<LocalePreference | null> {
  const [channel, handler] = vi.mocked(ipcMain.handle).mock.calls[0];
  expect(channel).toBe('app-locale:preference');
  return Promise.resolve(handler({ trusted } as never, operation, language));
}

it('imports the old choice once, then restores the profile even on an empty or stale origin', async () => {
  expect(await request('restore', null)).toBeNull();
  expect(fs.readdirSync(profile)).toEqual([]);
  expect(await request('restore', 'zh-CN')).toBe('zh-CN');
  expect(await request('restore', null)).toBe('zh-CN');
  expect(await request('set', 'system')).toBe('system');
  expect(await request('restore', 'zh-CN')).toBe('system');
  expect(JSON.parse(fs.readFileSync(path.join(profile, 'display-language.json'), 'utf8'))).toEqual({ language: 'system' });
});

it('refuses untrusted and malformed choices while keeping the saved preference', async () => {
  expect(await request('restore', 'zh-CN', false)).toBeNull();
  expect(await request('set', 'ja')).toBe('ja');
  expect(await request('set', 'invalid')).toBeNull();
  expect(await request('set', 'system', false)).toBeNull();
  expect(await request('restore', null)).toBe('ja');
});

it('imports only into an unset profile and serializes later choices in request order', async () => {
  expect(await request('import', 'ja')).toBe('ja');
  const first = request('set', 'zh-CN');
  const second = request('set', 'system');
  const importIntoConfiguredProfile = request('import', 'en');
  expect(await Promise.all([first, second, importIntoConfiguredProfile])).toEqual(['zh-CN', 'system', null]);
  expect(await request('restore', null)).toBe('system');
});


it('returns a sanitized IPC error when the preference file cannot be updated', async () => {
  const file = path.join(profile, 'display-language.json');
  const damaged = 'unreadable preference';
  fs.writeFileSync(file, damaged);
  const result = request('set', 'zh-CN');

  await expect(result).rejects.toMatchObject({ message: '[INTERNAL] Could not persist the display language preference' });
  await result.catch(error => {
    const transported = new Error(`Error invoking remote method 'app-locale:preference': Error: ${error.message}`);
    expect(extractIpcError(transported)?.code).toBe('INTERNAL');
  });
  expect(fs.readFileSync(file, 'utf8')).toBe(damaged);
});

// Unit · #14433. Direct handler calls don't exercise the production preload's
// restore/import distinction, a second renderer origin, or the OS locale.
it('restores through the actual preload and keeps a user choice when importing from another device', async () => {
  await import('../../preload/preload');
  const api = expose.mock.calls.find(([name]) => name === 'electronAPI')![1];
  const { restoreStoredLocale, writeStoredLocale, getEffectiveLocale } = await import('../../renderer/lib/localePreference');
  const values = new Map([['language', 'zh-CN']]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  vi.stubGlobal('window', { electronAPI: api });
  vi.stubGlobal('localStorage', storage);
  try {
    await restoreStoredLocale();
    expect(await request('restore', null)).toBe('zh-CN');
    expect(await writeStoredLocale('system')).toBe(true);
    values.clear();
    await restoreStoredLocale();
    expect(values.get('language')).toBe('system');
    expect(getEffectiveLocale()).toBe('zh-TW');
    expect(await writeStoredLocale('ko', undefined, true)).toBe(false);
    expect(await request('restore', null)).toBe('system');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('drops a queued write if a different profile becomes active before it runs', async () => {
  const next = path.join(profile, 'different-profile');
  const result = request('set', 'ja');
  vi.mocked(app.getPath).mockReturnValue(next);
  expect(await result).toBeNull();
  expect(fs.readdirSync(profile)).toEqual([]);
});
