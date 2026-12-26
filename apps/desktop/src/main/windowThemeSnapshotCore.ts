// Copyright 2026 XD Inc. Apache-2.0。复用 makecindy/cindy v0.1.198 window-theme-mode-store.ts 的标准化与系统主题解析。
// 本机 CLI 与桌面共用纯读取入口，不能依赖 Electron 的全局路径。
import { readAttachedWindowThemeJson, type AttachedClientDataLayout } from './attachedClientDataCore.js';
import { isAppThemeMode, type AppThemeMode } from './resolved-app-theme.js';

export interface WindowThemeSnapshot {
  mode: AppThemeMode;
  resolvedIsDark?: boolean;
  systemIsDark?: boolean;
  familyId?: string;
  systemModeFollowsSystem?: boolean;
  needsTransparentWindow?: boolean;
}

export const DEFAULTS: WindowThemeSnapshot = { mode: 'system' };
export const MAX_FAMILY_ID_LENGTH = 512;

export function normalize(raw: unknown): WindowThemeSnapshot {
  if (!raw || typeof raw !== 'object') return { ...DEFAULTS };
  const value = raw as Record<string, unknown>;
  const normalized: WindowThemeSnapshot = {
    mode: isAppThemeMode(value.mode) ? value.mode : DEFAULTS.mode,
  };
  if (typeof value.resolvedIsDark === 'boolean') {
    normalized.resolvedIsDark = value.resolvedIsDark;
  }
  if (typeof value.systemIsDark === 'boolean') {
    normalized.systemIsDark = value.systemIsDark;
  }
  if (
    typeof value.familyId === 'string'
    && value.familyId.trim().length > 0
    && value.familyId.length <= MAX_FAMILY_ID_LENGTH
  ) {
    normalized.familyId = value.familyId;
  }
  if (typeof value.systemModeFollowsSystem === 'boolean') {
    normalized.systemModeFollowsSystem = value.systemModeFollowsSystem;
  }
  if (typeof value.needsTransparentWindow === 'boolean') {
    normalized.needsTransparentWindow = value.needsTransparentWindow;
  }
  return normalized;
}

export function resolveSnapshotForSystem(
  snapshot: WindowThemeSnapshot,
  currentSystemIsDark: boolean,
): WindowThemeSnapshot {
  if (snapshot.mode !== 'system') return snapshot;
  if (
    snapshot.resolvedIsDark !== undefined
    && (
      snapshot.systemModeFollowsSystem === false
      || snapshot.systemIsDark === currentSystemIsDark
    )
  ) {
    return {
      ...snapshot,
      mode: snapshot.resolvedIsDark ? 'dark' : 'light',
    };
  }
  const currentSystemSnapshot = { ...snapshot };
  delete currentSystemSnapshot.resolvedIsDark;
  return currentSystemSnapshot;
}

export function readAttachedWindowThemeSnapshot(
  layout: AttachedClientDataLayout | null,
  systemIsDark: boolean,
): WindowThemeSnapshot {
  if (!layout) return { ...DEFAULTS };
  return resolveSnapshotForSystem(normalize(readAttachedWindowThemeJson(layout)), systemIsDark);
}
