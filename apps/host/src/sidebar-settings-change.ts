// Copyright 2026 XD Inc. Apache-2.0。源自 v0.1.206 sidebar-settings-change.ts 和
// sidebarSettingsStoreCore.ts。桌面存储依赖 Electron，隔离 Host 复用其纯变更逻辑与已有的文件租约。
import { normalizeProjectKey, projectKeyComparisonKey } from '../../desktop/src/shared/projectKeys.js';
import {
  normalizeSidebarPinnedOrder,
  sidebarPinnedEntryComparisonKey,
  SIDEBAR_HIDDEN_MAIN_VIEW_MAX_ENTRIES,
  SIDEBAR_PINNED_ORDER_ENTRY_MAX_LENGTH,
  SIDEBAR_PINNED_ORDER_MAX_ENTRIES,
  isSidebarGhostId,
  type SidebarPinnedOrderMutation,
} from '../../desktop/src/shared/sidebarSettings.js';
import { requireBoolean, requireObject, throwIpcError } from '../../desktop/src/main/utils/ipcValidate.js';

const MAX_HIDDEN_PROJECT_ENTRIES = 10_000;
const MAX_PROJECT_KEY_LENGTH = 4_096;
export const SIDEBAR_MAX_BYTES = 4 * 1024 * 1024;

function normalizeHiddenProjectKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const projectKey = normalizeProjectKey(entry);
    const comparisonKey = projectKeyComparisonKey(projectKey, process.platform);
    if (
      projectKey == null ||
      projectKey.length > MAX_PROJECT_KEY_LENGTH ||
      comparisonKey == null ||
      seen.has(comparisonKey)
    ) {
      continue;
    }
    seen.add(comparisonKey);
    normalized.push(projectKey);
    if (normalized.length >= MAX_HIDDEN_PROJECT_ENTRIES) break;
  }
  return normalized;
}

function normalizeHiddenMainViewGhostIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of raw) {
    if (!isSidebarGhostId(entry) || seen.has(entry)) continue;
    seen.add(entry);
    normalized.push(entry);
    if (normalized.length >= SIDEBAR_HIDDEN_MAIN_VIEW_MAX_ENTRIES) break;
  }
  return normalized;
}

export function sidebarSettingsSnapshot(raw: unknown) {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    pinnedOrder: normalizeSidebarPinnedOrder(value.pinnedOrder),
    hiddenProjectKeys: normalizeHiddenProjectKeys(value.hiddenProjectKeys),
    hiddenMainViewGhostIds: normalizeHiddenMainViewGhostIds(value.hiddenMainViewGhostIds),
  };
}

function requirePinnedOrder(raw: unknown): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length > SIDEBAR_PINNED_ORDER_MAX_ENTRIES ||
    raw.some(
      (entry) =>
        typeof entry !== 'string' ||
        entry.length === 0 ||
        entry.length > SIDEBAR_PINNED_ORDER_ENTRY_MAX_LENGTH,
    ) ||
    new Set(raw).size !== raw.length
  ) {
    throwIpcError('INVALID_PARAMS', '置顶顺序无效');
  }
  return Array.from(raw as string[]);
}

function requirePinnedEntry(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > SIDEBAR_PINNED_ORDER_ENTRY_MAX_LENGTH
  ) {
    throwIpcError('INVALID_PARAMS', '置顶项无效');
  }
  return raw;
}

function requirePinnedMutation(raw: unknown): SidebarPinnedOrderMutation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throwIpcError('INVALID_PARAMS', '置顶操作无效');
  }
  const mutation = raw as Record<string, unknown>;
  switch (mutation.kind) {
    case 'promote':
    case 'remove':
      return { kind: mutation.kind, entryId: requirePinnedEntry(mutation.entryId) };
    case 'migrate-legacy':
      return { kind: mutation.kind, order: requirePinnedOrder(mutation.order) };
    case 'reorder':
      return {
        kind: mutation.kind,
        baseOrder: requirePinnedOrder(mutation.baseOrder),
        order: requirePinnedOrder(mutation.order),
      };
    default:
      throwIpcError('INVALID_PARAMS', '置顶操作无效');
  }
}

function rebasePinnedReorder(
  current: readonly string[],
  baseOrder: readonly string[],
  desiredOrder: readonly string[],
  localPlatform: string,
): string[] {
  const identityOf = (entry: string) => sidebarPinnedEntryComparisonKey(entry, localPlatform);
  const baseIdentities = new Set(baseOrder.map(identityOf));
  const currentRepresentatives = new Map<string, string>();
  for (const entry of current) {
    const identity = identityOf(entry);
    if (!currentRepresentatives.has(identity)) currentRepresentatives.set(identity, entry);
  }

  const result: string[] = [];
  const resultIdentities = new Set<string>();
  for (const entry of desiredOrder) {
    const identity = identityOf(entry);
    if (resultIdentities.has(identity)) continue;
    const durableRepresentative = currentRepresentatives.get(identity);
    if (baseIdentities.has(identity) && durableRepresentative == null) continue;
    result.push(durableRepresentative ?? entry);
    resultIdentities.add(identity);
  }

  const durableEntries = Array.from(currentRepresentatives.entries());
  for (let index = 0; index < durableEntries.length; index += 1) {
    const [identity, entry] = durableEntries[index];
    if (baseIdentities.has(identity) || resultIdentities.has(identity)) continue;
    result.splice(Math.min(index, result.length), 0, entry);
    resultIdentities.add(identity);
  }

  return normalizeSidebarPinnedOrder(result);
}

function applyPinnedMutation(
  current: readonly string[],
  mutation: SidebarPinnedOrderMutation,
  pinnedOrderIsAuthoritative: boolean,
  localPlatform: string,
): string[] {
  switch (mutation.kind) {
    case 'promote': {
      const identity = sidebarPinnedEntryComparisonKey(mutation.entryId, localPlatform);
      const firstMatches =
        sidebarPinnedEntryComparisonKey(current[0] ?? '', localPlatform) === identity;
      const remaining = current.filter(
        (entry) => sidebarPinnedEntryComparisonKey(entry, localPlatform) !== identity,
      );
      if (firstMatches && remaining.length === current.length - 1) return Array.from(current);
      return [firstMatches ? current[0]! : mutation.entryId, ...remaining];
    }
    case 'remove': {
      const identity = sidebarPinnedEntryComparisonKey(mutation.entryId, localPlatform);
      return current.filter(
        (entry) => sidebarPinnedEntryComparisonKey(entry, localPlatform) !== identity,
      );
    }
    case 'migrate-legacy':
      return pinnedOrderIsAuthoritative ? Array.from(current) : Array.from(mutation.order);
    case 'reorder':
      return rebasePinnedReorder(current, mutation.baseOrder, mutation.order, localPlatform);
  }
}

function requireProjectKey(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PROJECT_KEY_LENGTH) {
    throwIpcError('INVALID_PARAMS', '项目标识无效');
  }
  const projectKey = normalizeProjectKey(raw);
  if (
    projectKey == null ||
    projectKey.length > MAX_PROJECT_KEY_LENGTH ||
    (!projectKey.startsWith('local:') &&
      !projectKey.startsWith('remote:') &&
      !projectKey.startsWith('device:'))
  ) {
    throwIpcError('INVALID_PARAMS', '项目标识无效');
  }
  return projectKey;
}

function requireGhostId(raw: unknown): string {
  if (!isSidebarGhostId(raw)) {
    throwIpcError('INVALID_PARAMS', '插件标识无效');
  }
  return raw;
}

export function applySidebarSettingsChange(current: Record<string, unknown>, raw: unknown, dataOwnerId?: string) {
  const change = requireObject(raw);
  if (change.op !== 'pinnedOrder' && change.op !== 'projectHidden' && change.op !== 'mainViewHidden') {
    throwIpcError('INVALID_PARAMS', '请选择一项侧边栏操作');
  }
  if (!dataOwnerId || change.dataOwnerId !== dataOwnerId) {
    throwIpcError('PRECONDITION_FAILED', '当前账号已变更');
  }
  const value = sidebarSettingsSnapshot(current);
  if (change.op === 'pinnedOrder') {
    const pinnedOrder = applyPinnedMutation(value.pinnedOrder, requirePinnedMutation(change.mutation),
      Object.hasOwn(current, 'pinnedOrder'), process.platform);
    return { ...current, pinnedOrder: normalizeSidebarPinnedOrder(pinnedOrder) };
  }
  const hidden = requireBoolean(change.hidden, 'hidden');
  if (change.op === 'projectHidden') {
    const projectKey = requireProjectKey(change.projectKey);
    const currentKeys = value.hiddenProjectKeys;
    const comparisonKey = projectKeyComparisonKey(projectKey, process.platform) ?? projectKey;
    const matches = (entry: string) => projectKeyComparisonKey(entry, process.platform) === comparisonKey;
    if (currentKeys.some(matches) === hidden) return current;
    if (hidden && currentKeys.length >= MAX_HIDDEN_PROJECT_ENTRIES) {
      throwIpcError('INVALID_PARAMS', '隐藏项目数量已达上限');
    }
    return { ...current, hiddenProjectKeys: hidden ? [...currentKeys, projectKey] : currentKeys.filter(entry => !matches(entry)) };
  }
  const ghostId = requireGhostId(change.ghostId);
  const currentIds = value.hiddenMainViewGhostIds;
  if (currentIds.includes(ghostId) === hidden) return current;
  if (hidden && currentIds.length >= SIDEBAR_HIDDEN_MAIN_VIEW_MAX_ENTRIES) {
    throwIpcError('INVALID_PARAMS', '隐藏插件数量已达上限');
  }
  return { ...current, hiddenMainViewGhostIds: hidden ? [...currentIds, ghostId] : currentIds.filter(entry => entry !== ghostId) };
}
