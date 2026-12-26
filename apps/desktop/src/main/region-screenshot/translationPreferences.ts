// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.206.
import { app } from 'electron';
import path from 'node:path';
import {
  createOverrideSettingsFile,
  portableOverrideSettings,
  type PortableOverrideSettings,
} from '../maker-host/override-settings-file';
import { activeOwnerScopeKey } from '../appSessionState.js';
import { isHostClientMode } from '../host-client-mode.js';
import { createLogger } from '../logger';
import { throwIpcError } from '../utils/ipcValidate';
import { isScreenshotTranslationLanguage, isScreenshotTranslationPreference, type ScreenshotTranslationPreference } from '../../shared/screenshotTranslation';

const log = createLogger('screenshot-translation');
const listeners = new Set<(preference: ScreenshotTranslationPreference) => void>();

export function onScreenshotTranslationPreferenceChanged(listener: (preference: ScreenshotTranslationPreference) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const store = createOverrideSettingsFile<{ targetLanguage: ScreenshotTranslationPreference }>({
  filePath: () => {
    if (isHostClientMode()) throw new Error('Host owns screenshot translation settings');
    return path.join(app.getPath('userData'), 'screenshot-translation-settings.json');
  },
  scopeKey: activeOwnerScopeKey,
  defaults: { targetLanguage: 'ui' },
  normalize: (raw) => {
    const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).targetLanguage : undefined;
    return { targetLanguage: isScreenshotTranslationPreference(value) ? value : 'ui' };
  },
  log,
  label: 'screenshot-translation',
  preserveUnreadableFile: true,
});

export function readScreenshotTranslationPreference(): ScreenshotTranslationPreference {
  store.invalidateIfChanged();
  return store.read().targetLanguage;
}

export async function writeScreenshotTranslationPreference(value: unknown): Promise<ScreenshotTranslationPreference> {
  if (!isScreenshotTranslationPreference(value)) throwIpcError('INVALID_PARAMS', 'Invalid translation language');
  try {
    await store.writePatchAtomic({ targetLanguage: value });
  } catch {
    log.warn('translation language preference write failed');
    throwIpcError('INTERNAL', 'Failed to save translation language');
  }
  for (const listener of listeners) {
    try { listener(value); }
    catch { log.warn('translation language listener failed'); }
  }
  return value;
}

// Following the UI is the absence of an override. Only an explicit language
// travels between desktops, never other data from the settings file.
const basePortableSettings = portableOverrideSettings(store, {
  filter: values => isScreenshotTranslationLanguage(values.targetLanguage)
    ? { targetLanguage: values.targetLanguage } : {},
});

export const screenshotTranslationPortableSettings: PortableOverrideSettings = {
  readCustomized: () => basePortableSettings.readCustomized(),
  async applyPatch(...args) {
    const written = await basePortableSettings.applyPatch(...args);
    if (written) {
      const value = readScreenshotTranslationPreference();
      for (const listener of listeners) {
        try { listener(value); }
        catch { log.warn('translation language listener failed'); }
      }
    }
    return written;
  },
};
