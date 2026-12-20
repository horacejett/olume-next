import path from 'node:path';
import {
  MODEL_GROUPS_DEFAULTS, normalizeModelGroupsConfig, type ModelGroupsConfig,
} from '../../shared/modelGroups.js';
import { activeOwnerScopeKey, ownerScopedUserDataPath } from '../appSessionState.js';
import { desktopMakerLogger } from '../maker-host/logger-adapter.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';

const log = desktopMakerLogger.child('model-groups-store');

function storedOverrides(next: ModelGroupsConfig): Partial<ModelGroupsConfig> {
  return {
    ...(next.routes.length > 0 ? { routes: next.routes } : {}),
    ...(next.sourceRoutes?.length ? { sourceRoutes: next.sourceRoutes } : {}),
    ...(next.hiddenAuto?.length ? { hiddenAuto: next.hiddenAuto } : {}),
    ...(next.autoName && Object.keys(next.autoName).length > 0 ? { autoName: next.autoName } : {}),
    ...(next.autoStrategy && Object.keys(next.autoStrategy).length > 0 ? { autoStrategy: next.autoStrategy } : {}),
    ...(next.autoSwitchOff?.length ? { autoSwitchOff: next.autoSwitchOff } : {}),
    ...(next.autoReservePercent && Object.keys(next.autoReservePercent).length > 0 ? { autoReservePercent: next.autoReservePercent } : {}),
    ...(next.autoSources && Object.keys(next.autoSources).length > 0 ? { autoSources: next.autoSources } : {}),
    ...(next.autoExceptions && Object.keys(next.autoExceptions).length > 0 ? { autoExceptions: next.autoExceptions } : {}),
    ...(next.autoModelShown && Object.keys(next.autoModelShown).length > 0 ? { autoModelShown: next.autoModelShown } : {}),
  };
}

// 当前桌面版使用现有 owner 目录和原子设置锁，配置仅保存模型标识和选路偏好。
export function modelGroupsStore(rootPath?: string) {
  return createOverrideSettingsFile<ModelGroupsConfig>({
    filePath: () => path.join(rootPath ?? ownerScopedUserDataPath(), 'model-groups.json'),
    scopeKey: activeOwnerScopeKey,
    defaults: MODEL_GROUPS_DEFAULTS,
    normalize: normalizeModelGroupsConfig,
    mergeOverrides: ({ next }) => storedOverrides(next),
    log,
    label: 'model groups',
    maxBytes: 512 * 1024,
    logLoadedValue: false,
    logReadErrorDetails: false,
    preserveUnreadableFile: true,
  });
}

let current: ReturnType<typeof modelGroupsStore> | undefined;
export function readStoredModelGroupsConfig(rootPath?: string): ModelGroupsConfig {
  const store = rootPath ? modelGroupsStore(rootPath) : (current ??= modelGroupsStore());
  store.invalidateIfChanged();
  return store.read();
}
