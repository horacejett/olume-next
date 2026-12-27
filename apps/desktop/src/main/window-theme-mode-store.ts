import { app, nativeTheme } from 'electron';
import { APPEARANCE_LIMITS } from '../shared/appearanceSettings';
import path from 'node:path';

import { desktopMakerLogger } from './maker-host/logger-adapter.js';
import { createOverrideSettingsFile } from './maker-host/override-settings-file.js';
import { isAppThemeMode, type AppThemeMode } from './resolved-app-theme.js';
import { WINDOW_THEME_FILE, WINDOW_THEME_MAX_BYTES, readAttachedWindowThemeJson, type AttachedClientDataLayout } from './attachedClientDataCore.js';
import {
  DEFAULTS, MAX_FAMILY_ID_LENGTH, normalize,
  resolveSnapshotForSystem, type WindowThemeSnapshot,
} from './windowThemeSnapshotCore.js';

const log = desktopMakerLogger.child('window-theme-mode-store');

export type { WindowThemeSnapshot } from './windowThemeSnapshotCore.js';

export interface WindowThemeVibrancyPayload {
  familyId: string;
  isDark: boolean;
  mode?: AppThemeMode;
  systemModeFollowsSystem?: boolean;
  wallpaperCovered?: boolean;
  desktopBlur?: number | null;
}

export function parseWindowThemeVibrancyPayload(raw: unknown): WindowThemeVibrancyPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.familyId !== 'string' ||
    value.familyId.trim().length === 0 ||
    value.familyId.length > MAX_FAMILY_ID_LENGTH ||
    typeof value.isDark !== 'boolean' ||
    (value.desktopBlur != null && (typeof value.desktopBlur !== 'number' ||
      !Number.isInteger(value.desktopBlur) ||
      value.desktopBlur < APPEARANCE_LIMITS.wallpaperBlur.min ||
      value.desktopBlur > APPEARANCE_LIMITS.wallpaperBlur.max)) ||
    (value.wallpaperCovered !== undefined && typeof value.wallpaperCovered !== 'boolean') ||
    (value.mode !== undefined && !isAppThemeMode(value.mode)) ||
    (value.systemModeFollowsSystem !== undefined &&
      typeof value.systemModeFollowsSystem !== 'boolean')
  )
    return null;
  return {
    ...(value.desktopBlur !== undefined ? { desktopBlur: value.desktopBlur as number | null } : {}),
    familyId: value.familyId,
    isDark: value.isDark,
    ...(typeof value.wallpaperCovered === 'boolean'
      ? { wallpaperCovered: value.wallpaperCovered }
      : {}),
    ...(isAppThemeMode(value.mode) ? { mode: value.mode } : {}),
    ...(typeof value.systemModeFollowsSystem === 'boolean'
      ? { systemModeFollowsSystem: value.systemModeFollowsSystem }
      : {}),
  };
}

function settingsFilePath(): string {
  return path.join(app.getPath('userData'), WINDOW_THEME_FILE);
}

const store = createOverrideSettingsFile<WindowThemeSnapshot>({
  filePath: settingsFilePath,
  defaults: DEFAULTS,
  normalize,
  log,
  label: 'window-theme-mode',
  maxBytes: WINDOW_THEME_MAX_BYTES,
  preserveUnreadableFile: true,
});

export function readWindowThemeSnapshot(
  layout?: AttachedClientDataLayout | null,
): WindowThemeSnapshot & { attachedMode?: 'light' | 'dark' } {
  if (layout === null) return { ...DEFAULTS };
  const snapshot = layout ? normalize(readAttachedWindowThemeJson(layout)) : store.read();
  const resolved = resolveSnapshotForSystem(snapshot, nativeTheme.shouldUseDarkColors);
  return layout && snapshot.mode !== 'system'
    ? { ...resolved, attachedMode: snapshot.mode }
    : resolved;
}

export function writeWindowThemeSnapshot(
  mode: AppThemeMode,
  resolvedIsDark: boolean,
  familyId: string,
  systemModeFollowsSystem: boolean,
): void {
  try {
    const systemIsDark = nativeTheme.shouldUseDarkColors;
    const current = store.read();
    if (
      current.mode === mode
      && current.resolvedIsDark === resolvedIsDark
      && current.systemIsDark === systemIsDark
      && current.familyId === familyId
      && current.systemModeFollowsSystem === systemModeFollowsSystem
    ) return;
    store.writePatch({
      mode,
      resolvedIsDark,
      systemIsDark,
      familyId,
      systemModeFollowsSystem,
    });
  } catch (error) {
    log.warn('window theme mode write failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function writeWindowTransparencyHint(needsTransparentWindow: boolean): void {
  try {
    if ((store.read().needsTransparentWindow ?? false) === needsTransparentWindow) return;
    store.writePatch({ needsTransparentWindow });
  } catch (error) {
    log.warn('window transparency hint write failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export const __testing = { normalize, resolveSnapshotForSystem };
