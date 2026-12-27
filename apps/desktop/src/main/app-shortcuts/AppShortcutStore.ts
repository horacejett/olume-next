import fs from 'node:fs';
import path from 'node:path';

import { isHostClientMode } from '../host-client-mode.js';
import { isSettingsRecord } from '../maker-host/inspect-settings-json.js';
import { createOverrideSettingsFile, OverrideSettingsError, type PortableOverrideSettings } from '../maker-host/override-settings-file.js';
import { createLogger } from '../logger.js';
import {
  appShortcutCombosEqual,
  appShortcutOverridesOf,
  comboToElectronAccelerator,
  findAppShortcutConflict,
  getAppShortcutDefinition,
  getEffectiveAppShortcuts,
  isAppShortcutAvailableOnPlatform,
  isAppShortcutComboBindable,
  isAppShortcutId,
  isGlobalAppShortcutComboUsable,
  normalizeAppShortcutCombo,
  normalizeAppShortcutOverrides,
  type AppShortcutCombo,
  type AppShortcutId,
  type AppShortcutOverrides,
} from '../../shared/appShortcuts.js';
import { isSystemReservedShortcut } from '../../shared/keyboardReserved.js';

const log = createLogger('app-shortcuts:store');

export const APP_SHORTCUTS_FILE_NAME = 'app-shortcuts.v1.json';

/**
 * setOverride 的失败原因 —— store 保持纯业务返回, IPC 层负责映射到
 * throwIpcError, 单测无需 electron。
 */
type UnavailableShortcut = { unavailable: AppShortcutCombo };
type GlobalShortcutReservation = (previous: AppShortcutOverrides, next: AppShortcutOverrides) =>
  UnavailableShortcut | (() => void) | undefined;

export type AppShortcutOverrideRejection =
  | 'unknown-id'
  | 'not-rebindable'
  | 'platform-unavailable'
  | 'invalid-combo'
  | 'not-bindable'
  | 'system-reserved'
  | 'menu-inexpressible'
  | 'global-unusable'
  | UnavailableShortcut
  | 'conflict';

export interface AppShortcutStoreOptions {
  /** override 落盘文件绝对路径 (生产: userData/app-shortcuts.v1.json)。 */
  getFilePath: () => string;
  /** process.platform 注入, 便于单测按平台断言。 */
  platform: string;
  linuxX11?: boolean;
  /** overrides 变化时通知 (广播到 renderer + main 内部菜单重建)。 */
  onChanged?: (overrides: AppShortcutOverrides) => void;
}

/**
 * 应用级快捷键用户 override 存储。
 *
 * 存储红线 (docs/dev-rules/configuration-and-overrides.md): 文件里永远只有用户显式
 * 改过的 id → combo, 默认值绝不落盘。生效值 = registry 默认 (随版本演进) +
 * override 合并; 恢复默认 = 删除 override key。load 时 normalize 会丢弃未知
 * id / 非法 combo, 版本升级删除某 id 后存量文件自动自愈。
 */
export class AppShortcutStore {
  private overrides: AppShortcutOverrides | null = null;
  private readonly changeListeners = new Set<(overrides: AppShortcutOverrides) => void>();

  private reserveGlobalShortcuts?: GlobalShortcutReservation;
  private voiceCombo: AppShortcutCombo | null = null;

  constructor(private readonly options: AppShortcutStoreOptions) {}

  setGlobalShortcutReservation(reserve: GlobalShortcutReservation | undefined): void {
    this.reserveGlobalShortcuts = reserve;
  }

  setVoiceShortcut(combo: AppShortcutCombo | null): boolean {
    if (this.voiceCombo === combo || (this.voiceCombo && combo && appShortcutCombosEqual(this.voiceCombo, combo))) return false;
    this.voiceCombo = combo;
    return true;
  }

  private hostFile(scopeKey?: () => string) {
    return createOverrideSettingsFile<Record<string, unknown>>({
      filePath: () => {
        if (isHostClientMode()) throw new Error('Host owns app shortcuts');
        return this.options.getFilePath();
      },
      defaults: {}, scopeKey,
      normalize: raw => {
        if (!isSettingsRecord(raw)) throw new Error('Invalid shortcuts');
        if (raw.version !== undefined && raw.version !== 1) throw new Error('Invalid shortcut version');
        if (raw.overrides !== undefined && !isSettingsRecord(raw.overrides)) throw new Error('Invalid shortcuts');
        for (const [id, combo] of Object.entries(raw.overrides ?? {})) {
          if (!isAppShortcutId(id) || (combo !== null && !normalizeAppShortcutCombo(combo))) throw new Error('Invalid shortcut');
        }
        if (appShortcutOverridesOf(raw) !== raw || !Object.keys(raw).length) return { ...raw };
        return { version: 1, overrides: normalizeAppShortcutOverrides(raw, this.options.platform) };
      },
      preserveUnreadableFile: true, maxBytes: 64 * 1024, log, logLoadedValue: false, label: 'app-shortcuts',
    });
  }

  private applyPublishedOverrides(stored: unknown): boolean {
    this.overrides = normalizeAppShortcutOverrides(stored, this.options.platform);
    const snapshot = { ...this.overrides };
    let applicationFailed = false;
    try { this.options.onChanged?.(snapshot); } catch { applicationFailed = true; }
    for (const listener of this.changeListeners) { try { listener(snapshot); } catch { applicationFailed = true; } }
    return applicationFailed;
  }

  /** main 内部订阅 (如菜单重建); 返回取消订阅函数。 */
  subscribe(listener: (overrides: AppShortcutOverrides) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  getOverrides(): AppShortcutOverrides {
    return { ...this.load() };
  }

  /** main 消费端 (菜单 accelerator / before-input-event) 实时取某 id 的生效组合。 */
  getEffectiveCombos(id: AppShortcutId): AppShortcutCombo[] {
    if (!isAppShortcutAvailableOnPlatform(id, this.options.platform, this.options.linuxX11)) return [];
    return this.getEffectiveMap().get(id) ?? [];
  }

  getEffectiveMap(
    yieldToCombos: readonly AppShortcutCombo[] = this.voiceCombo ? [this.voiceCombo] : [],
    overrides = this.load(),
  ): Map<AppShortcutId, AppShortcutCombo[]> {
    return getEffectiveAppShortcuts(overrides, this.options.platform, yieldToCombos, this.options.linuxX11);
  }

  private prepareGlobalShortcuts(previous: AppShortcutOverrides, next: AppShortcutOverrides) {
    const voice = this.voiceCombo;
    if (voice) {
      for (const [id, candidate] of Object.entries(next)) {
        if (!candidate || !appShortcutCombosEqual(candidate, voice)) continue;
        const old = normalizeAppShortcutCombo(previous[id as AppShortcutId]);
        if (!old || !appShortcutCombosEqual(old, candidate)) return { unavailable: candidate };
      }
    }
    return this.reserveGlobalShortcuts?.(previous, next);
  }

  /**
   * 校验并写入单个 override; 失败返回 rejection 原因, 成功返回 null。
   * combo 传 null = 删除绑定 (该快捷键禁用), 跳过组合键校验。
   */
  setOverride(id: unknown, combo: unknown): AppShortcutOverrideRejection | null {
    const reason = this.validateOverride(id, combo, this.load());
    if (reason) return reason;
    return this.replaceOverrides({ ...this.load(), [id as AppShortcutId]: combo === null ? null : normalizeAppShortcutCombo(combo)! });
  }

  private validateOverride(id: unknown, combo: unknown, current: AppShortcutOverrides): AppShortcutOverrideRejection | null {
    if (!isAppShortcutId(id)) return 'unknown-id';
    const def = getAppShortcutDefinition(id);
    if (!def.rebindable) return 'not-rebindable';
    if (!isAppShortcutAvailableOnPlatform(id, this.options.platform, this.options.linuxX11)) return 'platform-unavailable';
    if (combo === null) {
      return null;
    }
    const normalized = normalizeAppShortcutCombo(combo);
    if (!normalized) return 'invalid-combo';
    if (!isAppShortcutComboBindable(normalized)) return 'not-bindable';
    if (isSystemReservedShortcut(normalized, platformFamily(this.options.platform))) {
      return 'system-reserved';
    }
    // darwin 上菜单专属 id 的组合必须能表达为 Electron accelerator, 否则
    // 菜单无 accelerator 且没有任何按键 fallback —— 绑定形同虚设。
    if (
      def.menuBacked &&
      this.options.platform === 'darwin' &&
      comboToElectronAccelerator(normalized, 'darwin') === null
    ) {
      return 'menu-inexpressible';
    }
    // 跨 id 冲突兜底 (renderer 已前置校验, 这里防多窗口并发 / 直调 IPC):
    // 与重叠 scope 域内其它 id 的生效组合撞键则拒绝。
    if (def.scope === 'global' && !isGlobalAppShortcutComboUsable(normalized, this.options.platform)) {
      return 'global-unusable';
    }
    if (findAppShortcutConflict(id, normalized, current, this.options.platform, this.options.linuxX11)) {
      return 'conflict';
    }
    return null;
  }

  /** 恢复单项默认 = 删除该 id 的 override。id 未知时静默无操作 (幂等)。 */
  clearOverride(id: unknown): AppShortcutOverrideRejection | null {
    if (!isAppShortcutId(id)) return null;
    const current = this.load();
    if (!(id in current)) return null;
    const next = { ...current };
    delete next[id];
    return this.replaceOverrides(next);
  }

  /** 恢复全部默认 = 清空 overrides。 */
  resetAll(): AppShortcutOverrideRejection | null {
    const current = this.load();
    if (Object.keys(current).length === 0) return null;
    return this.replaceOverrides({});
  }

  /**
   * New-computer setup (docs/product-rules/new-device-setup-migration.md):
   * per-shortcut override handle, validated through this store's own platform & conflict rules.
   */
  portableSettings(
    getVoiceShortcut?: () => AppShortcutCombo | null,
    scopeKey?: () => string,
  ): PortableOverrideSettings {
    return {
      readCustomized: () => {
        const snapshot = this.hostFile().inspect();
        if (snapshot.status !== 'ready') throw new OverrideSettingsError('UNREADABLE');
        const overrides = normalizeAppShortcutOverrides(snapshot.value.overrides, this.options.platform);
        const out: Record<string, unknown> = {};
        for (const [id, combo] of Object.entries(overrides)) {
          if (isAppShortcutId(id) && combo !== undefined) {
            out[id] = combo === null ? null : { ...combo };
          }
        }
        return out;
      },
      applyPatch: async (select, assertWritable, publishLocked) => {
        const file = this.hostFile(scopeKey);
        file.onChanged(() => { this.applyPublishedOverrides(file.read().overrides); });
        let changed = false;
        await file.updateAtomic((state) => {
          const current = normalizeAppShortcutOverrides(state.value.overrides, this.options.platform);
          const customizedHere: Record<string, unknown> = {};
          for (const [id, combo] of Object.entries(current)) {
            if (combo !== undefined) customizedHere[id] = combo === null ? null : { ...combo };
          }
          const requested = select(customizedHere);
          const next: AppShortcutOverrides = { ...current };
          let voice: AppShortcutCombo | null | undefined;
          for (const [id, rawCombo] of Object.entries(requested)) {
            if (Object.prototype.hasOwnProperty.call(current, id)) continue;
            if (!isAppShortcutId(id) || this.validateOverride(id, rawCombo, next) !== null) continue;
            const combo = normalizeAppShortcutCombo(rawCombo);
            if (combo && voice === undefined) voice = getVoiceShortcut?.() ?? null;
            if (combo && voice && appShortcutCombosEqual(combo, voice)) continue;
            next[id] = combo;
            changed = true;
          }
          if (!changed) return null;
          return { version: 1, overrides: next };
        }, { preserveDefaults: true, assertWritable, publishLocked });
        return changed;
      },
    };
  }

  private load(): AppShortcutOverrides {
    if (this.overrides) return this.overrides;
    const filePath = this.options.getFilePath();
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      this.overrides = normalizeAppShortcutOverrides(appShortcutOverridesOf(parsed), this.options.platform);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn('app shortcut overrides read failed, using defaults', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.overrides = {};
    }
    return this.overrides;
  }

  private replaceOverrides(next: AppShortcutOverrides): AppShortcutOverrideRejection | null {
    const rollbackReservation = this.prepareGlobalShortcuts(this.load(), next);
    if (typeof rollbackReservation === 'object') return rollbackReservation;
    try {
      this.save(next);
    } catch (error) {
      rollbackReservation?.();
      throw error;
    }
    this.overrides = next;
    const snapshot = { ...next };
    this.options.onChanged?.(snapshot);
    this.changeListeners.forEach((listener) => listener(snapshot));
    return null;
  }

  private save(overrides: AppShortcutOverrides): void {
    const filePath = this.options.getFilePath();
    const tmp = `${filePath}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(
        tmp,
        JSON.stringify({ version: 1, overrides }, null, 2),
        'utf-8',
      );
      fs.renameSync(tmp, filePath);
    } catch (error) {
      log.warn('app shortcut overrides write failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Best effort cleanup; preserve the original write error.
      }
      throw error;
    }
  }
}

function platformFamily(platform: string): 'mac' | 'windows' | 'other' {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'windows';
  return 'other';
}
