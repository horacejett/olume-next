// Copyright 2026 XD Inc. Apache-2.0。源自 v0.1.206 app-shortcuts-change.ts 和
// AppShortcutStore.ts。隔离 Host 只编辑当前桌面已定义的应用快捷键，不注册系统热键。
import {
  appShortcutOverridesOf, comboToElectronAccelerator, findAppShortcutConflict,
  getAppShortcutDefinition, getEffectiveAppShortcuts, isAppShortcutAvailableOnPlatform,
  isAppShortcutComboBindable, isAppShortcutId, normalizeAppShortcutCombo, normalizeAppShortcutOverrides,
  type AppShortcutId, type AppShortcutOverrides,
} from '../../desktop/src/shared/appShortcuts.js';
import { isSystemReservedShortcut } from '../../desktop/src/shared/keyboardReserved.js';
import { requireObject, throwIpcError } from '../../desktop/src/main/utils/ipcValidate.js';

const platform = process.platform;

function readOverrides(file: Record<string, unknown>) {
  if (file.version !== undefined && file.version !== 1) throwIpcError('PRECONDITION_FAILED', '快捷键配置版本不受支持');
  const overrides = appShortcutOverridesOf(file);
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
    throwIpcError('PRECONDITION_FAILED', '快捷键配置无效');
  return overrides as Record<string, unknown>;
}

export function appShortcutSnapshot(file: Record<string, unknown> = {}) {
  return { overrides: normalizeAppShortcutOverrides(readOverrides(file), platform), platform };
}

function platformFamily(platform: string): 'mac' | 'windows' | 'other' {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'windows';
  return 'other';
}

function validateOverride(id: unknown, combo: unknown, current: AppShortcutOverrides): string | null {
  if (!isAppShortcutId(id)) return 'unknown-id';
  const def = getAppShortcutDefinition(id);
  if (!def.rebindable) return 'not-rebindable';
  if (!isAppShortcutAvailableOnPlatform(id, platform)) return 'platform-unavailable';
  if (combo === null) {
    return null;
  }
  const normalized = normalizeAppShortcutCombo(combo);
  if (!normalized) return 'invalid-combo';
  if (!isAppShortcutComboBindable(normalized)) return 'not-bindable';
  if (isSystemReservedShortcut(normalized, platformFamily(platform))) {
    return 'system-reserved';
  }
  if (
    def.menuBacked &&
    platform === 'darwin' &&
    comboToElectronAccelerator(normalized, 'darwin') === null
  ) {
    return 'menu-inexpressible';
  }
  if (findAppShortcutConflict(id, normalized, current, platform)) {
    return 'conflict';
  }
  return null;
}

function restoredDefaultConflicts(overrides: AppShortcutOverrides, ids: readonly AppShortcutId[]): AppShortcutId[] {
  const effective = getEffectiveAppShortcuts(overrides, platform);
  return ids.filter(id => !Object.hasOwn(overrides, id) && (effective.get(id) ?? []).some(combo =>
    findAppShortcutConflict(id, combo, overrides, platform) !== null,
  ));
}

export function applyAppShortcutChange(file: Record<string, unknown>, raw: unknown) {
  const change = requireObject(raw);
  const { overrides: current } = appShortcutSnapshot(file);
  // 写回保留其他平台和新版本的键位。旧版裸映射在首次编辑时迁移到 version 1。
  const previous = readOverrides(file);
  const overrides = { ...previous };
  if (change.op === 'set') {
    const reason = validateOverride(change.id, change.combo, current);
    if (reason) throwIpcError('INVALID_PARAMS', '快捷键设置无效或与现有组合冲突');
    overrides[change.id as AppShortcutId] = change.combo === null ? null : normalizeAppShortcutCombo(change.combo);
  } else if (change.op === 'clear') {
    if (isAppShortcutId(change.id) && Object.hasOwn(overrides, change.id)) {
      delete overrides[change.id];
      const next = normalizeAppShortcutOverrides(overrides, platform);
      if (restoredDefaultConflicts(next, [change.id]).length)
        throwIpcError('INVALID_PARAMS', '默认快捷键与现有组合冲突');
    }
  } else if (change.op === 'reset') {
    for (const id of Object.keys(overrides)) {
      if (isAppShortcutId(id) && isAppShortcutAvailableOnPlatform(id, platform)) delete overrides[id];
    }
  } else {
    throwIpcError('INVALID_PARAMS', '请选择一项快捷键操作');
  }
  return { ...(previous !== file ? file : {}), version: 1, overrides };
}
