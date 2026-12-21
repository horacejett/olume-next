// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.198。
// 移植 attachedAppearanceCore.ts、appearance/definition.ts、appearanceSettingsCore.ts 的本地偏好分支。
// 沿用 OLUME 桌面现有的字体、缩放和办公背景，不引入媒体导入、图标或插件资源。
import {
  DEFAULT_APPEARANCE_SETTINGS as desktopDefaults, normalizeAppearanceSettings as normalizeDesktop,
  SELECTABLE_WALLPAPER_IDS, clampAppearanceWallpaperVisibility, type AppearanceSettings as DesktopAppearance,
} from '../../desktop/src/shared/appearanceSettings.js';
import { requireObject, throwIpcError } from '../../desktop/src/main/utils/ipcValidate.js';

interface AppearanceSettings extends DesktopAppearance {
  density: number;
  motion: number;
  terminalSize: number;
  terminalFamily: string;
  desktopVisibility?: number;
}

const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  ...desktopDefaults, density: 1, motion: 1, terminalSize: 13, terminalFamily: '',
};
const resetKeys: Record<string, readonly string[]> = {
  uiFont: ['uiFamily', 'uiSize'], codeFont: ['codeFamily', 'codeSize'],
  terminalFont: ['terminalFamily', 'terminalSize'],
  wallpaper: ['wallpaperId', 'wallpaperOverlay', 'wallpaperMotion', 'wallpaperVisibility', 'wallpaperBlur'],
  density: ['density'], motion: ['motion'],
};
const APPEARANCE_RESET_FIELDS = [...new Set([...Object.keys(resetKeys), ...Object.values(resetKeys).flat(), 'desktopVisibility'])];
const SYNTHETIC_KEYS = new Set([
  'customWallpaperUrl', 'customWallpaperFallbackUrl', 'customizedKeys', 'singleWallpaperUrlDuringPlaylist',
]);

function normalizeAppearanceSettings(value: Record<string, unknown>): AppearanceSettings {
  const desktop = normalizeDesktop(value);
  return {
    ...desktop,
    wallpaperId: desktop.wallpaperId === 'custom' ? 'none' : desktop.wallpaperId,
    customWallpaperUrl: '',
    density: typeof value.density === 'number' && Number.isFinite(value.density) ? Math.min(1.25, Math.max(0.75, value.density)) : 1,
    motion: typeof value.motion === 'number' && Number.isFinite(value.motion) ? Math.min(2, Math.max(0, value.motion)) : 1,
    terminalFamily: typeof value.terminalFamily === 'string' ? value.terminalFamily.trim().slice(0, 256) : '',
    terminalSize: typeof value.terminalSize === 'number' && Number.isFinite(value.terminalSize)
      ? Math.min(24, Math.max(10, Math.round(value.terminalSize))) : 13,
    ...(typeof value.desktopVisibility === 'number' && Number.isFinite(value.desktopVisibility)
      ? { desktopVisibility: clampAppearanceWallpaperVisibility(value.desktopVisibility) } : {}),
  };
}

function parseAppearanceResetFields(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > APPEARANCE_RESET_FIELDS.length
    || raw.some(field => typeof field !== 'string' || !APPEARANCE_RESET_FIELDS.includes(field))) {
    throwIpcError('INVALID_PARAMS', '外观重置字段无效');
  }
  return raw as string[];
}

function stripSyntheticAppearanceKeys(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!SYNTHETIC_KEYS.has(key) && value !== undefined) clean[key] = value;
  }
  return clean;
}

function isFullAppearanceResetPatch(patch: Record<string, unknown>): boolean {
  return (Object.keys(DEFAULT_APPEARANCE_SETTINGS) as Array<keyof AppearanceSettings>).every(
    key => Object.hasOwn(patch, key) && JSON.stringify(patch[key]) === JSON.stringify(DEFAULT_APPEARANCE_SETTINGS[key]),
  );
}

function mergeAppearanceOverrides(
  currentOverrides: Record<string, unknown>,
  patch: Record<string, unknown>,
  hasThemeDefaults: boolean,
): { overrides: Record<string, unknown>; isFullReset: boolean } {
  if (isFullAppearanceResetPatch(patch)) return { overrides: {}, isFullReset: true };
  const cleanCurrent = stripSyntheticAppearanceKeys(currentOverrides);
  const mergedInput: Record<string, unknown> = { ...DEFAULT_APPEARANCE_SETTINGS, ...cleanCurrent };
  for (const [key, value] of Object.entries(patch)) {
    if (SYNTHETIC_KEYS.has(key)) continue;
    if (value === undefined) delete mergedInput[key];
    else mergedInput[key] = value;
  }
  const next = normalizeAppearanceSettings(mergedInput);
  const result: Record<string, unknown> = { ...cleanCurrent };
  for (const key of Object.keys(patch) as Array<keyof AppearanceSettings>) {
    if (SYNTHETIC_KEYS.has(key)) continue;
    const rawValue = patch[key];
    if (rawValue === undefined || rawValue === null || next[key] === undefined) delete result[key];
    else if (!hasThemeDefaults && key !== 'wallpaperId'
      && JSON.stringify(next[key]) === JSON.stringify(DEFAULT_APPEARANCE_SETTINGS[key])) delete result[key];
    else result[key] = next[key];
  }
  return { overrides: result, isFullReset: false };
}

export function appearanceSnapshot(raw: unknown) {
  return normalizeAppearanceSettings(stripSyntheticAppearanceKeys(raw));
}

export function applyAppearancePatch(existing: Record<string, unknown>, raw: unknown) {
  const patch = requireObject(raw);
  if (Array.isArray(raw) || !Object.keys(patch).length) throwIpcError('INVALID_PARAMS', '需要外观设置');
  for (const [key, value] of Object.entries(patch)) {
    if (SYNTHETIC_KEYS.has(key)) continue;
    if (key === 'wallpaperId' && SELECTABLE_WALLPAPER_IDS.some(id => id !== 'custom' && id === value)) continue;
    if (key === 'wallpaperMotion' && (value === 'static' || value === 'dynamic')) continue;
    if (['uiFamily', 'codeFamily', 'terminalFamily'].includes(key) &&
        typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f]/.test(value)) continue;
    if (['wallpaperVisibility', 'wallpaperBlur', 'desktopVisibility'].includes(key) && value === null) continue;
    if (['uiSize', 'codeSize', 'terminalSize', 'windowZoom', 'density', 'motion', 'wallpaperOverlay',
      'wallpaperVisibility', 'wallpaperBlur', 'desktopVisibility'].includes(key) && Number.isFinite(value)) continue;
    throwIpcError('INVALID_PARAMS', '外观字段或取值不受支持');
  }
  return mergeAppearanceOverrides(existing, patch, false).overrides;
}

export function resetAppearanceFields(current: Record<string, unknown>, fields: unknown) {
  if (fields === undefined) return {};
  const next = stripSyntheticAppearanceKeys(current);
  for (const field of parseAppearanceResetFields(fields)) {
    for (const key of resetKeys[field] ?? [field]) delete next[key];
  }
  return next;
}
