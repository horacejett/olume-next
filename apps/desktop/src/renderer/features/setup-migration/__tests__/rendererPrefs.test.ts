// Copyright 2026 XD Inc. Apache-2.0. Renderer preference preview, with OLUME locale coverage.
import { describe, expect, it, vi } from 'vitest';

import { SUPPORTED_LOCALES } from '../../../../shared/locale';
import { getEffectiveLocale, readStoredLocale, restoreStoredLocale, writeStoredLocale } from '../../../lib/localePreference';
import { readPortableRendererPrefs, resolveRendererPrefsItem } from '../rendererPrefs';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

// Unit · #14433. Exercise the real renderer locale store, including an existing
// local choice and a source language that this version cannot activate.
describe('renderer setup preview', () => {
  it('reads only the whitelist and the signed-in account\'s own prompt', () => {
    const storage = new MemoryStorage();
    storage.setItem('theme', 'dark');
    storage.setItem('language', 'ja');
    storage.setItem('sidebar-collapsed', 'true');
    storage.setItem('experimental.lsp', '1');
    storage.setItem('userPrompt.value.owner-a', 'mine');
    storage.setItem('userPrompt.value.owner-b', 'not mine');
    storage.setItem('userPrompt.value', 'legacy');
    expect(readPortableRendererPrefs(storage, 'owner-a')).toEqual({
      theme: 'dark',
      language: 'ja',
      'experimental.lsp': '1',
      'userPrompt.value.owner-a': 'mine',
    });
    expect(readPortableRendererPrefs(storage, null)).not.toHaveProperty('userPrompt.value.owner-a');
  });

  it('does not offer an unsupported language from a newer source as an applicable preference', () => {
    const target = new MemoryStorage();
    const item = { key: 'renderer-prefs', state: 'ready', values: { language: 'fr' } } as const;
    expect(resolveRendererPrefsItem(item, target, 'owner-a').state).toBe('kept');
    expect(target.getItem('language')).toBeNull();
  });

  it.each([...SUPPORTED_LOCALES, 'system'] as const)('keeps the local choice when previewing %s', language => {
    const source = new MemoryStorage();
    const target = new MemoryStorage();
    vi.stubGlobal('localStorage', source);
    try {
      writeStoredLocale(language);
      const values = readPortableRendererPrefs(source, 'owner-a');
      expect(values).toEqual({ language });
      const item = { key: 'renderer-prefs', state: 'ready', values } as const;
      expect(resolveRendererPrefsItem(item, target, 'owner-a').state).toBe('ready');
      expect(target.getItem('language')).toBeNull();
      vi.stubGlobal('localStorage', target);
      writeStoredLocale(language === 'zh-CN' ? 'ja' : 'zh-CN');
      const before = readStoredLocale();
      expect(resolveRendererPrefsItem(item, target, 'owner-a').state).toBe('kept');
      expect(readStoredLocale()).toBe(before);
      writeStoredLocale(language);
      expect(resolveRendererPrefsItem(item, target, 'owner-a').state).toBe('present');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('restores the saved system preference before starting on a stale origin and preserves it on failed writes', async () => {
    const target = new MemoryStorage();
    target.setItem('language', 'ko');
    const restoreDisplayLanguage = vi.fn().mockResolvedValue('system');
    const saveDisplayLanguage = vi.fn().mockRejectedValue(new Error('write failed'));
    vi.stubGlobal('localStorage', target);
    vi.stubGlobal('window', { electronAPI: { restoreDisplayLanguage, saveDisplayLanguage, preferredSystemLocale: 'ja' } });
    try {
      await restoreStoredLocale();
      expect(restoreDisplayLanguage).toHaveBeenCalledWith('ko');
      expect(getEffectiveLocale()).toBe('ja');
      expect(await writeStoredLocale('en')).toBe(false);
      expect(readStoredLocale()).toBe('system');
      await expect(writeStoredLocale('en', target, true)).rejects.toThrow('write failed');
      expect(target.getItem('language')).toBe('system');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
