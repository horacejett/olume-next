/** 项目、引擎、活跃时间与隐藏选项按任务列表和收件箱分别保存。状态与排序仍沿用任务列表的偏好。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { sidebarModeKey } from '@/hooks/sidebarModeKey';
import { sidebarOwnerStorageKey } from '@/lib/sidebarOwnerStorage';
import { useStableCallback } from '@/hooks/useStableCallback';
import { useTaskListMode, type TaskListMode } from '@/hooks/useTaskListMode';
import { createLogger } from '@/lib/logger';
import { isDataOwnerPushStampCurrent } from '@/contexts/dataOwnerGeneration';
import type { DataOwnerPushStamp } from '../../../../shared/dataOwnerPush';
import {
  sidebarPinnedEntryComparisonKey,
  type SidebarPinnedOrderMutation,
  type SidebarSettingsSnapshot,
} from '../../../../shared/sidebarSettings';

import {
  STATUS_KEY,
  PROJECTS_KEY,
  VENDOR_KEY,
  LAST_ACTIVITY_KEY,
  HIDE_AUTOMATIONS_KEYS,
  HIDE_IM_KEYS,
  loadHideAutomations,
  loadHideIm,
  persistHideAutomations,
  persistHideIm,
  nextVendorAfterToggle,
  loadStatus,
  loadProjects,
  loadVendor,
  loadGroupBy,
  loadGroupDialogue,
  loadGroupDevice,
  loadLastActivity,
  loadSortBy,
  loadProjectOrder,
  loadManualProjectOrder,
  migrateLegacyManualSort,
  loadManualPinnedOrder,
  finishManualPinnedOrderLegacyMigration,
  persistStatus,
  persistProjects,
  persistVendor,
  persistGroupBy,
  persistGroupDialogue,
  persistGroupDevice,
  persistLastActivity,
  persistSortBy,
  persistProjectOrder,
  persistManualProjectOrder,
  persistManualPinnedOrder,
  nextProjectsAfterToggle,
  includeProjectInFilter,
  removeProjectsFromFilter,
  gcProjectsAgainstActive,
  normalizeManualProjectOrder,
  normalizeManualPinnedOrder,
  type FilterStatus,
  type FilterProjects,
  type FilterVendor,
  type FilterGroupBy,
  type FilterLastActivity,
  type FilterSortBy,
  type FilterProjectOrder,
} from './helpers/sidebarFilterCore';

export type {
  FilterStatus,
  FilterProjects,
  FilterVendor,
  FilterGroupBy,
  FilterLastActivity,
  FilterSortBy,
  FilterProjectOrder,
} from './helpers/sidebarFilterCore';
// Re-export storage keys for any caller that needs to clear / migrate them.
export {
  STATUS_KEY,
  PROJECTS_KEY,
  VENDOR_KEY,
  GROUP_BY_KEY,
  LAST_ACTIVITY_KEY,
  SORT_BY_KEY,
  PROJECT_ORDER_KEY,
  TASK_INFO_KEY,
  MANUAL_PROJECT_ORDER_KEY,
  MANUAL_PINNED_ORDER_KEY,
} from './helpers/sidebarFilterCore';

export interface UseSidebarFilterReturn {
  hideAutomations: boolean;
  setHideAutomations: (hide: boolean) => void;
  hideIm: boolean;
  setHideIm: (hide: boolean) => void;
  toggleVendor: (key: string) => void;
  /** Status 维度（默认 'active'）。 */
  status: FilterStatus;
  /** Project 维度。'all' = 全部；string[] = 仅显示其中的 normalized workingDir。 */
  projects: FilterProjects;
  /** projects === 'all' 时返回 null，方便 render 阶段做"是否在集合内"判定。 */
  projectsAsSet: Set<string> | null;
  /** 当前模式有筛选条件，或列表显示偏好不是默认值。 */
  isFilterActive: boolean;
  /** 是否处于会收窄 session 集合的内容过滤态；不包含 groupBy / sortBy 展示偏好。 */
  isSessionContentFiltered: boolean;
  /** M41: Vendor 维度（默认 'all'）。 */
  vendor: FilterVendor;
  /** 最近活跃范围筛选。默认 'all'。 */
  lastActivity: FilterLastActivity;
  /** Sidebar 主列表分组方式(D 期):'project' = 按项目分组;'flat' = 全平铺。 */
  groupBy: FilterGroupBy;
  /** 「对话归为一组」开关(D 期):true = 无项目任务收进「对话」组;默认 false 散排。 */
  groupDialogue: boolean;
  /** 「按设备分组」开关(E 期):默认 true;有可选远程设备（含断线缓存）时可见/生效。 */
  groupDevice: boolean;
  /** Sidebar 主列表任务排序。默认 'recency'。 */
  sortBy: FilterSortBy;
  /** 按项目分组时的项目行顺序。默认 'activity'。 */
  projectOrder: FilterProjectOrder;
  /** Project 分组自定义顺序。元素为 normalized workingDir。 */
  manualProjectOrder: readonly string[];
  /** Pinned 段手动排序顺序。元素为 session id 或带前缀的 project entry id。 */
  manualPinnedOrder: readonly string[];

  setStatus: (s: FilterStatus) => void;
  /** 含 0 选自动回退到 'all'。 */
  toggleProject: (workingDir: string) => void;
  /** Idempotently include a restored project without toggling an existing selection off. */
  ensureProjectIncluded: (workingDir: string) => void;
  /** 切回 'all'（不取消勾选状态，是显式 reset）。 */
  setProjectsAll: () => void;
  /**
   * 由编排层在 sessions 首次加载完成后调用一次（带去重 ref guard），
   * 把 projects 数组里已不在 activeWorkingDirs 集合内的条目剔除。
   * 调用幂等。
   */
  gc: (activeWorkingDirs: readonly string[]) => void;
  /** 设置 Harness 筛选，持久化到已有 vendor localStorage 键。 */
  setVendor: (v: FilterVendor) => void;
  /** 设置最近活跃范围，持久化到 localStorage。 */
  setLastActivity: (lastActivity: FilterLastActivity) => void;
  /** 设置主列表分组方式，持久化到 localStorage。 */
  setGroupBy: (groupBy: FilterGroupBy) => void;
  /** 设置「对话归为一组」，持久化到 localStorage。 */
  setGroupDialogue: (groupDialogue: boolean) => void;
  /** 设置「按设备分组」，持久化到 localStorage。 */
  setGroupDevice: (groupDevice: boolean) => void;
  /** 设置主列表任务排序，持久化到 localStorage。 */
  setSortBy: (sortBy: FilterSortBy) => void;
  /** 设置项目行顺序，持久化到 localStorage。 */
  setProjectOrder: (projectOrder: FilterProjectOrder) => void;
  /** 重置项目 / Harness / 最近活跃筛选；保留独立的任务状态与展示偏好。 */
  resetContentFilters: () => void;
  /** 直接替换 Project 手动排序顺序，持久化到 localStorage。 */
  setManualProjectOrder: (order: readonly string[], activeWorkingDirs: readonly string[]) => void;
  /** 直接替换 Pinned 手动排序顺序并持久化。
   *  activeEntryIds 是拖拽开始时所有仍有效的 pinned session / project entry id；
   *  baseOrder 是该次拖拽实际看到的完整顺序，供 Main 在最新快照上安全 rebase。 */
  setManualPinnedOrder: (
    order: readonly string[],
    activeEntryIds: readonly string[],
    baseOrder: readonly string[],
  ) => Promise<void>;
  /** 把一个 pinned entry 提到 manualPinnedOrder 首位（已存在则去重移位）。
   *  pin / re-pin 都调它，确保新置顶立刻可见 rank=0；不调它则 re-pin 会带着
   *  老 rank 卡在原位。函数式更新，对快速连点 pin 安全。 */
  promotePin: (entryId: string) => Promise<void>;
  /** 从 Pinned 顺序中删除一个 entry；project 置顶状态以 entry 是否存在为准。 */
  removePin: (entryId: string) => Promise<void>;
}

const log = createLogger('UseSidebarFilter');

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function isExactOwnerStampCurrent(
  actual: DataOwnerPushStamp,
  expected: DataOwnerPushStamp,
): boolean {
  return (
    actual.dataOwnerId === expected.dataOwnerId &&
    actual.ownerGeneration === expected.ownerGeneration &&
    isDataOwnerPushStampCurrent(actual)
  );
}

function useStorageReload(key: string | null, reload: () => void) {
  const onStorage = useStableCallback((event: StorageEvent) => {
    if (event.key === null || event.key === key) reload();
  });
  useEffect(() => {
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [onStorage]);
}

function useStoredFilter<T>(key: string | null, load: () => T) {
  const [value, setValue] = useState(load);
  useStorageReload(key, () => setValue(load()));
  return [value, setValue] as const;
}

function useModeFilterState<T>(
  mode: TaskListMode, load: (mode: TaskListMode) => T, key: (mode: TaskListMode) => string | null,
) {
  const tasks = useStoredFilter(key('tasks'), () => load('tasks'));
  const inbox = useStoredFilter(key('inbox'), () => load('inbox'));
  const [value, setValue] = mode === 'inbox' ? inbox : tasks;
  return [value, setValue, inbox[0]] as const;
}

export function useSidebarFilterGc(
  mode: TaskListMode,
  activeProjectKeys: readonly string[],
  gc: UseSidebarFilterReturn['gc'],
): void {
  const gcDoneRef = useRef<Record<TaskListMode, boolean>>({ tasks: false, inbox: false });
  useEffect(() => {
    if (gcDoneRef.current[mode] || !activeProjectKeys.length) return;
    gc(activeProjectKeys);
    gcDoneRef.current[mode] = true;
  }, [mode, activeProjectKeys, gc]);
}

export function useSidebarFilter(
  hiddenProjectKeys: ReadonlySet<string>,
  initialSnapshot: SidebarSettingsSnapshot,
): UseSidebarFilterReturn & {
  inbox: Pick<UseSidebarFilterReturn, 'projects' | 'projectsAsSet' | 'vendor' | 'lastActivity' | 'hideAutomations' | 'hideIm'>;
} {
  const { mode } = useTaskListMode();
  const [hideAutomations, setHideAutomationsState, inboxHideAutomations] = useModeFilterState(mode, loadHideAutomations, scope => HIDE_AUTOMATIONS_KEYS[scope]);
  const setHideAutomations = useStableCallback((hide: boolean) => {
    setHideAutomationsState(hide);
    persistHideAutomations(hide, mode);
  });
  const [hideIm, setHideImState, inboxHideIm] = useModeFilterState(mode, loadHideIm, scope => HIDE_IM_KEYS[scope]);
  const setHideIm = useStableCallback((hide: boolean) => {
    setHideImState(hide);
    persistHideIm(hide, mode);
  });
  const ownerId = initialSnapshot.dataOwnerId;
  const ownerStamp = useMemo<DataOwnerPushStamp>(
    () => ({
      dataOwnerId: initialSnapshot.dataOwnerId,
      ownerGeneration: initialSnapshot.ownerGeneration,
    }),
    [initialSnapshot.dataOwnerId, initialSnapshot.ownerGeneration],
  );
  const [loadedPinned] = useState(() => loadManualPinnedOrder(initialSnapshot));
  const [status, setStatusState] = useStoredFilter(STATUS_KEY, loadStatus);
  const [projects, setProjectsState, inboxProjects] = useModeFilterState(
    mode, scope => loadProjects(ownerId, scope),
    scope => ownerId ? sidebarOwnerStorageKey(sidebarModeKey(PROJECTS_KEY, scope), ownerId) : null,
  );
  const [vendor, setVendorState, inboxVendor] = useModeFilterState(mode, loadVendor, scope => sidebarModeKey(VENDOR_KEY, scope));
  const [lastActivity, setLastActivityState, inboxLastActivity] = useModeFilterState(mode, loadLastActivity, scope => sidebarModeKey(LAST_ACTIVITY_KEY, scope));
  const [groupBy, setGroupByState] = useState<FilterGroupBy>(() => loadGroupBy());
  const [groupDialogue, setGroupDialogueState] = useState<boolean>(() => loadGroupDialogue());
  const [groupDevice, setGroupDeviceState] = useState<boolean>(() => loadGroupDevice());
  const [sortBy, setSortByState] = useState<FilterSortBy>(() => {
    migrateLegacyManualSort();
    return loadSortBy();
  });
  const [projectOrder, setProjectOrderState] = useState<FilterProjectOrder>(() =>
    loadProjectOrder(),
  );
  const [manualProjectOrder, setManualProjectOrderState] = useState<string[]>(() =>
    loadManualProjectOrder(ownerId),
  );
  const [manualPinnedOrder, setManualPinnedOrderState] = useState<string[]>(
    () => loadedPinned.order,
  );
  const latestPinnedOrderRef = useRef<string[]>(loadedPinned.order);
  // A claimed legacy copy remains durable until main confirms migration, so it
  // is also the rollback baseline while that first write is in flight.
  const durablePinnedOrderRef = useRef<string[]>(
    loadedPinned.needsLegacyMigration
      ? Array.from(loadedPinned.order)
      : Array.from(initialSnapshot.pinnedOrder),
  );
  const pinnedWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingPinnedWritesRef = useRef(0);
  const deferredPinnedSnapshotStampRef = useRef<DataOwnerPushStamp | null>(null);
  const legacyMigrationStartedRef = useRef(false);
  const legacyMigrationPendingRef = useRef(loadedPinned.needsLegacyMigration);

  const reconcilePinnedSnapshot = useCallback(
    (
      next: readonly string[],
      nextOwnerStamp: DataOwnerPushStamp,
      pinnedOrderIsAuthoritative: boolean,
    ): void => {
      if (!isExactOwnerStampCurrent(nextOwnerStamp, ownerStamp)) return;
      const snapshot = Array.from(next);
      if (pinnedOrderIsAuthoritative) {
        finishManualPinnedOrderLegacyMigration(ownerId);
        legacyMigrationPendingRef.current = false;
        durablePinnedOrderRef.current = snapshot;
      } else if (legacyMigrationPendingRef.current) {
        return;
      } else {
        durablePinnedOrderRef.current = snapshot;
      }
      if (pendingPinnedWritesRef.current > 0) {
        deferredPinnedSnapshotStampRef.current = nextOwnerStamp;
        return;
      }
      deferredPinnedSnapshotStampRef.current = null;
      latestPinnedOrderRef.current = snapshot;
      setManualPinnedOrderState((prev) => (sameStringArray(prev, snapshot) ? prev : snapshot));
    },
    [ownerId, ownerStamp],
  );

  const enqueuePinnedPersist = useCallback(
    (
      mutation: SidebarPinnedOrderMutation,
      desiredOrder: readonly string[],
      mutationOwnerStamp = ownerStamp,
    ): Promise<void> => {
      const desired = Array.from(desiredOrder);
      pendingPinnedWritesRef.current += 1;
      const task = pinnedWriteQueueRef.current.then(async () => {
        let succeeded = false;
        try {
          if (mutation.kind !== 'migrate-legacy' && legacyMigrationPendingRef.current) {
            const migrated = await persistManualPinnedOrder(
              {
                kind: 'migrate-legacy',
                order: durablePinnedOrderRef.current,
              },
              mutationOwnerStamp,
            );
            if (isExactOwnerStampCurrent(mutationOwnerStamp, ownerStamp)) {
              durablePinnedOrderRef.current = Array.from(migrated);
              finishManualPinnedOrderLegacyMigration(ownerId);
              legacyMigrationPendingRef.current = false;
            }
          }
          const persisted = await persistManualPinnedOrder(mutation, mutationOwnerStamp);
          if (isExactOwnerStampCurrent(mutationOwnerStamp, ownerStamp)) {
            durablePinnedOrderRef.current = Array.from(persisted);
            finishManualPinnedOrderLegacyMigration(ownerId);
            legacyMigrationPendingRef.current = false;
          }
          succeeded = true;
        } catch (err) {
          if (
            isExactOwnerStampCurrent(mutationOwnerStamp, ownerStamp) &&
            sameStringArray(latestPinnedOrderRef.current, desired)
          ) {
            const rollback = Array.from(durablePinnedOrderRef.current);
            latestPinnedOrderRef.current = rollback;
            setManualPinnedOrderState(rollback);
          }
          throw err;
        } finally {
          pendingPinnedWritesRef.current = Math.max(0, pendingPinnedWritesRef.current - 1);
          const deferredStamp = deferredPinnedSnapshotStampRef.current;
          if (pendingPinnedWritesRef.current === 0) {
            deferredPinnedSnapshotStampRef.current = null;
          }
          // A refresh may have updated the durable baseline while the old
          // generation's write was pending. Once the queue drains, show that
          // baseline even if the old write failed; never overwrite newer
          // optimistic writes or publish a snapshot from a different account.
          if (
            pendingPinnedWritesRef.current === 0 &&
            ((succeeded && isExactOwnerStampCurrent(mutationOwnerStamp, ownerStamp)) ||
              (deferredStamp?.dataOwnerId === ownerId &&
                isDataOwnerPushStampCurrent(deferredStamp)))
          ) {
            const persisted = Array.from(durablePinnedOrderRef.current);
            latestPinnedOrderRef.current = persisted;
            setManualPinnedOrderState((prev) =>
              sameStringArray(prev, persisted) ? prev : persisted,
            );
          }
        }
      });
      pinnedWriteQueueRef.current = task.catch(() => undefined);
      return task;
    },
    [ownerId, ownerStamp],
  );

  const updatePinnedOrder = useCallback(
    (
      updater: (current: readonly string[]) => string[],
      createMutation: (
        current: readonly string[],
        next: readonly string[],
      ) => SidebarPinnedOrderMutation,
    ): Promise<void> => {
      const current = Array.from(latestPinnedOrderRef.current);
      const next = updater(current);
      if (sameStringArray(next, current)) return Promise.resolve();
      latestPinnedOrderRef.current = next;
      setManualPinnedOrderState(next);
      return enqueuePinnedPersist(createMutation(current, next), next);
    },
    [enqueuePinnedPersist],
  );

  // Hidden projects are a main-process snapshot shared by every renderer.
  // Reconcile before paint so a broadcast received in another window cannot
  // leave a stale project-only filter behind.
  useLayoutEffect(() => {
    setProjectsState((prev) => {
      const next = removeProjectsFromFilter(prev, hiddenProjectKeys, window.electronAPI.platform);
      if (next === prev) return prev;
      persistProjects(next, ownerId, mode);
      return next;
    });
  }, [hiddenProjectKeys, ownerId, mode, projects, setProjectsState]);

  useEffect(() => {
    const unsubscribe = window.electronAPI.sidebarSettings.onPinnedOrderChanged(
      (order, ownerStamp) => {
        reconcilePinnedSnapshot(order, ownerStamp, true);
      },
    );
    const latest = window.electronAPI.sidebarSettings.loadSnapshot();
    reconcilePinnedSnapshot(latest.pinnedOrder, latest, latest.pinnedOrderIsAuthoritative);
    if (
      isExactOwnerStampCurrent(latest, ownerStamp) &&
      !latest.pinnedOrderIsAuthoritative &&
      legacyMigrationPendingRef.current &&
      !legacyMigrationStartedRef.current
    ) {
      legacyMigrationStartedRef.current = true;
      const legacyOrder = Array.from(durablePinnedOrderRef.current);
      void enqueuePinnedPersist(
        { kind: 'migrate-legacy', order: legacyOrder },
        legacyOrder,
        ownerStamp,
      ).catch((err) => {
        log.warn('legacy pinned order migration failed; keeping the legacy copy', err);
      });
    }
    return unsubscribe;
  }, [enqueuePinnedPersist, ownerStamp, reconcilePinnedSnapshot]);

  const setStatus = useCallback((s: FilterStatus) => {
    setStatusState(s);
    persistStatus(s);
  }, []);

  const toggleProject = useStableCallback((workingDir: string) => {
    setProjectsState((prev) => {
      const next = nextProjectsAfterToggle(prev, workingDir, window.electronAPI.platform);
      if (next === prev) return prev;
      persistProjects(next, ownerId, mode);
      return next;
    });
  });

  const ensureProjectIncluded = useStableCallback((workingDir: string) => {
    setProjectsState((prev) => {
      const next = includeProjectInFilter(prev, workingDir, window.electronAPI.platform);
      if (next === prev) return prev;
      persistProjects(next, ownerId, mode);
      return next;
    });
  });

  const setProjectsAll = useStableCallback(() => {
    setProjectsState((prev) => {
      if (prev === 'all') return prev;
      persistProjects('all', ownerId, mode);
      return 'all';
    });
  });

  const gc = useStableCallback(
    (activeWorkingDirs: readonly string[]) => {
      setProjectsState((prev) => {
        const next = gcProjectsAgainstActive(prev, activeWorkingDirs, window.electronAPI.platform);
        if (next === prev) return prev;
        persistProjects(next, ownerId, mode);
        return next;
      });
      setManualProjectOrderState((prev) => {
        if (prev.length === 0) return prev;
        const next = normalizeManualProjectOrder(
          prev,
          activeWorkingDirs,
          window.electronAPI.platform,
        );
        if (next.length === prev.length && next.every((wd, index) => wd === prev[index]))
          return prev;
        persistManualProjectOrder(next, ownerId);
        return next;
      });
    },
  );

  const projectsAsSet = useMemo<Set<string> | null>(
    () => (projects === 'all' ? null : new Set(projects)),
    [projects],
  );

  const setVendor = useStableCallback((v: FilterVendor) => {
    setVendorState(v);
    persistVendor(v, mode);
  });

  const toggleVendor = useStableCallback((key: string) => {
    setVendorState((previous) => {
      const next = nextVendorAfterToggle(previous, key);
      persistVendor(next, mode);
      return next;
    });
  });

  const setLastActivity = useStableCallback((next: FilterLastActivity) => {
    setLastActivityState(next);
    persistLastActivity(next, mode);
  });

  const setGroupBy = useCallback((next: FilterGroupBy) => {
    setGroupByState(next);
    persistGroupBy(next);
  }, []);

  const setGroupDialogue = useCallback((next: boolean) => {
    setGroupDialogueState(next);
    persistGroupDialogue(next);
  }, []);

  const setGroupDevice = useCallback((next: boolean) => {
    setGroupDeviceState(next);
    persistGroupDevice(next);
  }, []);

  const setSortBy = useCallback((next: FilterSortBy) => {
    setSortByState(next);
    persistSortBy(next);
  }, []);

  const setProjectOrder = useCallback((next: FilterProjectOrder) => {
    setProjectOrderState(next);
    persistProjectOrder(next);
  }, []);

  const resetContentFilters = useStableCallback(() => {
    setProjectsState((prev) => {
      if (prev === 'all') return prev;
      persistProjects('all', ownerId, mode);
      return 'all';
    });
    setVendorState('all');
    persistVendor('all', mode);
    setLastActivityState('all');
    persistLastActivity('all', mode);
  });

  const setManualProjectOrder = useCallback(
    (order: readonly string[], activeWorkingDirs: readonly string[]) => {
      setManualProjectOrderState((prev) => {
        const next = normalizeManualProjectOrder(
          order,
          activeWorkingDirs,
          window.electronAPI.platform,
        );
        if (next.length === prev.length && next.every((wd, index) => wd === prev[index]))
          return prev;
        persistManualProjectOrder(next, ownerId);
        return next;
      });
    },
    [ownerId],
  );

  const setManualPinnedOrder = useCallback(
    (order: readonly string[], activeEntryIds: readonly string[], baseOrder: readonly string[]) =>
      updatePinnedOrder(
        () =>
          normalizeManualPinnedOrder(order, activeEntryIds, (entryId) =>
            sidebarPinnedEntryComparisonKey(entryId, window.electronAPI.platform),
          ),
        (_latestOrder, nextOrder) => ({
          kind: 'reorder',
          baseOrder: Array.from(baseOrder),
          order: nextOrder,
        }),
      ),
    [updatePinnedOrder],
  );

  const promotePin = useCallback(
    (entryId: string) =>
      updatePinnedOrder(
        (prev) => {
          const identity = sidebarPinnedEntryComparisonKey(
            entryId,
            window.electronAPI.platform,
          );
          return [
            entryId,
            ...prev.filter(
              (id) =>
                sidebarPinnedEntryComparisonKey(id, window.electronAPI.platform) !== identity,
            ),
          ];
        },
        () => ({ kind: 'promote', entryId }),
      ),
    [updatePinnedOrder],
  );

  const removePin = useCallback(
    (entryId: string) =>
      updatePinnedOrder(
        (prev) => {
          const identity = sidebarPinnedEntryComparisonKey(
            entryId,
            window.electronAPI.platform,
          );
          return prev.filter(
            (id) => sidebarPinnedEntryComparisonKey(id, window.electronAPI.platform) !== identity,
          );
        },
        () => ({ kind: 'remove', entryId }),
      ),
    [updatePinnedOrder],
  );

  const isSessionContentFiltered =
    (mode === 'tasks' && status !== 'active') ||
    projects !== 'all' || vendor !== 'all' || lastActivity !== 'all' || hideAutomations || hideIm;

  const isFilterActive = isSessionContentFiltered || groupBy !== 'project' || sortBy !== 'recency';

  const inbox = useMemo(() => {
    const visibleProjects = removeProjectsFromFilter(inboxProjects, hiddenProjectKeys, window.electronAPI.platform);
    return {
      projects: visibleProjects,
      projectsAsSet: visibleProjects === 'all' ? null : new Set(visibleProjects),
      vendor: inboxVendor,
      lastActivity: inboxLastActivity,
      hideAutomations: inboxHideAutomations,
      hideIm: inboxHideIm,
    };
  }, [inboxProjects, hiddenProjectKeys, inboxVendor, inboxLastActivity, inboxHideAutomations, inboxHideIm]);

  return {
    inbox,
    hideAutomations,
    setHideAutomations,
    hideIm,
    setHideIm,
    toggleVendor,
    status,
    projects,
    projectsAsSet,
    isFilterActive,
    isSessionContentFiltered,
    vendor,
    lastActivity,
    groupBy,
    groupDialogue,
    groupDevice,
    sortBy,
    projectOrder,
    manualProjectOrder,
    manualPinnedOrder,
    setStatus,
    toggleProject,
    ensureProjectIncluded,
    setProjectsAll,
    gc,
    setVendor,
    setLastActivity,
    setGroupBy,
    setGroupDialogue,
    setGroupDevice,
    setSortBy,
    setProjectOrder,
    resetContentFilters,
    setManualProjectOrder,
    setManualPinnedOrder,
    promotePin,
    removePin,
  };
}
