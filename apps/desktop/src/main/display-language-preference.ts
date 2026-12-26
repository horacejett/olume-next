import path from 'node:path';
import { app, ipcMain } from 'electron';
import { activeOwnerScopeKey } from './appSessionState.js';
import { isHostClientMode } from './host-client-mode.js';
import { isLocalePreference, type LocalePreference } from '../shared/locale';
import { createLogger } from './logger';
import { createOverrideSettingsFile, portableOverrideSettings } from './maker-host/override-settings-file';
import { isTrustedAppRendererEvent } from './security/trustedAppRenderer';
import { throwIpcError } from './utils/ipcValidate';

const log = createLogger('display-language');
const store = createOverrideSettingsFile<{ language: LocalePreference | null }>({
  filePath: () => {
    // OLUME's isolated Host uses a separate preload and owns its own profile.
    if (isHostClientMode()) throw new Error('Host owns display language');
    return path.join(app.getPath('userData'), 'display-language.json');
  },
  defaults: { language: null },
  normalize: raw => {
    const language = raw && typeof raw === 'object' && 'language' in raw ? raw.language : null;
    return { language: isLocalePreference(language) ? language : null };
  },
  label: 'display-language',
  log,
  maxBytes: 1024,
  preserveUnreadableFile: true,
});

export function readDisplayLanguagePreference(): LocalePreference | null {
  store.invalidateIfChanged();
  return store.read().language;
}

export function registerDisplayLanguagePreference(): void {
  let pending: Promise<unknown> = Promise.resolve();
  ipcMain.handle('app-locale:preference', (event, operation: unknown, value: unknown) => {
    if (!isTrustedAppRendererEvent(event)) return null;
    const profile = app.getPath('userData');
    const result = pending.then(() => {
      if (profile !== app.getPath('userData') || !isTrustedAppRendererEvent(event)) return null;
      return applyPreference(operation, value);
    }).catch(() => {
      log.warn('Could not persist the display language preference');
      throwIpcError('INTERNAL', 'Could not persist the display language preference');
    });
    pending = result.catch(() => undefined);
    return result;
  });
}

async function applyPreference(operation: unknown, value: unknown): Promise<LocalePreference | null> {
  const saved = readDisplayLanguagePreference();
  if (operation === 'restore' && saved !== null) return saved;
  if (!isLocalePreference(value)) return null;
  if (operation === 'restore' || operation === 'import') {
    let imported = false;
    const result = await store.updateAtomic(({ value: current }) => {
      if (current.language !== null) return null;
      imported = true;
      return { language: value };
    });
    return operation === 'restore' || imported ? result.language : null;
  }
  if (operation !== 'set') return null;
  if (saved !== value) await store.writePatchAtomic({ language: value });
  return value;
}

const portable = portableOverrideSettings(store, {
  filter: values => isLocalePreference(values.language) ? { language: values.language } : {},
});

// The preference belongs to this desktop profile. Only an account-bound setup
// transaction must abort when the signed-in account changes before publication.
export const displayLanguagePortableSettings: typeof portable = {
  readCustomized: portable.readCustomized,
  applyPatch(select, assertWritable, publishLocked) {
    const owner = activeOwnerScopeKey();
    return portable.applyPatch(select, () => {
      assertWritable?.();
      if (activeOwnerScopeKey() !== owner) throw new Error('Display language settings scope changed');
    }, publishLocked);
  },
};
