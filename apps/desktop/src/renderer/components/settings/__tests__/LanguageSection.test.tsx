// @vitest-environment jsdom
// Unit · 9c010f3c24. The settings shell tests stub this section. Here a delayed
// or rejected profile save must not publish a new menu locale or change the UI.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LocaleProvider } from '@/hooks/useLocale';
import { toast } from '@/lib/toast';
import { LanguageSection } from '../LanguageSection';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

const menu = vi.fn();
const save = vi.fn();

const prototypeKeys = ['scrollIntoView', 'hasPointerCapture', 'releasePointerCapture'] as const;
beforeEach(() => {
  vi.clearAllMocks();
  menu.mockResolvedValue({ ok: true });
  localStorage.clear();
  window.electronAPI = {
    preferredSystemLocale: 'en', setApplicationMenuLocale: menu, saveDisplayLanguage: save,
  } as unknown as typeof window.electronAPI;
  const previous = prototypeKeys.map(key => Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
  for (const key of prototypeKeys) Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value: vi.fn() });
  return () => prototypeKeys.forEach((key, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, key);
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it.each([true, false])('only applies a language selection after the profile store confirms it (%s)', async confirmed => {
  let finishSave!: (saved: boolean) => void;
  save.mockImplementationOnce(() => new Promise<boolean>(resolve => { finishSave = resolve; }));
  render(<LocaleProvider syncHostOnMount><LanguageSection /></LocaleProvider>);
  expect(menu).toHaveBeenCalledWith('en');
  menu.mockClear();
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  const option = await screen.findByRole('option', { name: '日本語' });
  fireEvent.click(option);
  expect(save).toHaveBeenCalledWith('ja', false);
  expect(localStorage.getItem('language')).toBeNull();
  expect(document.documentElement.lang).toBe('en');
  expect(menu).not.toHaveBeenCalled();
  await act(async () => finishSave(confirmed));
  if (confirmed) {
    expect(localStorage.getItem('language')).toBe('ja');
    expect(document.documentElement.lang).toBe('ja');
    expect(menu).toHaveBeenCalledWith('ja');
    expect(toast.error).not.toHaveBeenCalled();
  } else {
    expect(localStorage.getItem('language')).toBeNull();
    expect(document.documentElement.lang).toBe('en');
    expect(menu).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
  }
});

it('loads the desktop entry only after the saved profile choice supersedes the stale renderer mirror', async () => {
  localStorage.setItem('language', 'en');
  let restore!: (language: 'zh-CN') => void;
  const restoreDisplayLanguage = vi.fn(() => new Promise<'zh-CN'>(resolve => { restore = resolve; }));
  window.electronAPI.restoreDisplayLanguage = restoreDisplayLanguage;
  const observed = vi.fn();
  const entry = new Promise<void>(resolve => {
    vi.doMock('../../../main-entry', () => {
      observed(localStorage.getItem('language'));
      resolve();
      return {};
    });
  });
  try {
    await import('../../../index');
    expect(restoreDisplayLanguage).toHaveBeenCalledWith('en');
    expect(observed).not.toHaveBeenCalled();
    restore('zh-CN');
    await entry;
    expect(observed).toHaveBeenCalledWith('zh-CN');
  } finally {
    vi.doUnmock('../../../main-entry');
  }
});
