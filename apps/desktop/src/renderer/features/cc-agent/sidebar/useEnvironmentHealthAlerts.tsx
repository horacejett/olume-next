import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { SchedulerEvent } from '@cindy/maker-scheduler';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { isDataOwnerGenerationCurrent, isDataOwnerPushCurrent } from '@/contexts/dataOwnerGeneration';
import { useLocalPrAuthAlerts } from '@/contexts/PrRefsContext';
import { useProviders } from '@/hooks/useProviders';
import {
  loadScheduleSidebarIndexRuns,
  type ScheduleSidebarIndexRun,
} from '@/features/scheduler/lib/scheduleSidebarIndexRuns';
import { openAutomationAiResolve } from '@/features/scheduler/lib/automationAiResolve';
import { scheduleFocusPath } from '@/features/scheduler/lib/scheduleSessionBinding';
import { GithubAccountCard } from '@/features/cc-agent/GithubAccountCard';
import type { Session } from '@/lib/ccAgent.types';
import type { WorktreeRecycleStatus } from '../../../../shared/worktreeRecycle';
import {
  GITHUB_PLUGIN_SETTINGS_PATH,
  buildEnvironmentHealthAlerts,
  filterDismissedEnvironmentHealthAlerts,
  shouldDismissEnvironmentHealthAlertOnAction,
  type EnvironmentHealthAction,
  type EnvironmentHealthAlert,
  type EnvironmentHealthSessionInput,
} from './environmentHealth';

const EMPTY_SESSION_IDS: ReadonlySet<string> = new Set();

const EMPTY_RUNS: ScheduleSidebarIndexRun[] = [];

/** 两类快照都只保留一次待刷新请求。读取失败保留已知状态，重试由下一次事件触发。 */
function createHealthRefresh<T>(load: () => Promise<T[]>, publish: (rows: T[]) => void) {
  let disposed = false;
  let inFlight = false;
  let pending = false;
  const refresh = async () => {
    if (disposed) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    try {
      const rows = await load();
      if (!disposed && !pending && Array.isArray(rows)) publish(rows);
    } catch {
      // 读取失败不能等同于故障已恢复。
    } finally {
      inFlight = false;
      if (!disposed && pending) {
        pending = false;
        void refresh();
      }
    }
  };
  return { refresh, dispose: () => { disposed = true; } };
}

export interface UseEnvironmentHealthAlertsResult {
  alerts: EnvironmentHealthAlert[];
  onAction: (action: EnvironmentHealthAction, alert: EnvironmentHealthAlert) => void;
  onDismiss: (fingerprint: string) => void;
  githubSetupDialog: ReactNode;
}

export function useEnvironmentHealthAlerts({
  enabled,
  localSessions,
  scheduleSessions,
  errorSessionIds,
}: {
  enabled: boolean;
  localSessions: readonly Session[];
  scheduleSessions?: readonly Session[];
  errorSessionIds?: ReadonlySet<string>;
}): UseEnvironmentHealthAlertsResult {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const navigate = useNavigate();
  const { dataOwnerId, dataOwnerGeneration } = useAuth();
  const { providers } = useProviders();

  const localSessionIds = useMemo(() => {
    if (!enabled) return EMPTY_SESSION_IDS;
    const set = new Set<string>();
    for (const session of localSessions) {
      if (session.remoteHostId || session.deviceLinkDeviceId) continue;
      set.add(session.id);
    }
    return set;
  }, [enabled, localSessions]);

  const prAuth = useLocalPrAuthAlerts(localSessionIds);
  const [scheduleSnapshot, setScheduleSnapshot] = useState<{
    dataOwnerId: typeof dataOwnerId;
    dataOwnerGeneration: typeof dataOwnerGeneration;
    rows: ScheduleSidebarIndexRun[];
  }>();
  const scheduleRuns = scheduleSnapshot &&
    scheduleSnapshot.dataOwnerId === dataOwnerId &&
    scheduleSnapshot.dataOwnerGeneration === dataOwnerGeneration
    ? scheduleSnapshot.rows : EMPTY_RUNS;
  const [worktreeSnapshot, setWorktreeSnapshot] = useState<{
    dataOwnerId: typeof dataOwnerId;
    dataOwnerGeneration: typeof dataOwnerGeneration;
    rows: WorktreeRecycleStatus[];
  }>();
  const worktreeRecycles = worktreeSnapshot &&
    worktreeSnapshot.dataOwnerId === dataOwnerId &&
    worktreeSnapshot.dataOwnerGeneration === dataOwnerGeneration
    ? worktreeSnapshot.rows : undefined;
  const [dismissedFingerprints, setDismissedFingerprints] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [githubConnectOpen, setGithubConnectOpen] = useState(false);

  useEffect(() => {
    setDismissedFingerprints(new Set());
    setGithubConnectOpen(false);
  }, [dataOwnerId, dataOwnerGeneration]);

  useEffect(() => {
    if (!enabled) {
      setScheduleSnapshot(undefined);
      return;
    }
    const scheduleApi = window.electronAPI?.maker?.schedule;
    if (!scheduleApi?.listSidebarIndexRuns) return;
    const { refresh, dispose } = createHealthRefresh(loadScheduleSidebarIndexRuns, (rows) =>
      setScheduleSnapshot({ dataOwnerId, dataOwnerGeneration, rows }),
    );
    void refresh();
    const off = scheduleApi.onEvent?.((raw, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp) || !raw || typeof raw !== 'object') return;
      const event = raw as SchedulerEvent;
      if (
        event.type === 'ready' ||
        event.type === 'changed' ||
        event.type === 'read' ||
        event.type === 'all-read' ||
        event.type === 'completed' ||
        event.type === 'failed' ||
        (event.type === 'skipped' && event.preRunCheckSucceeded === true)
      ) {
        void refresh();
      }
    });
    return () => {
      dispose();
      off?.();
    };
  }, [enabled, dataOwnerId, dataOwnerGeneration]);

  useEffect(() => {
    if (!enabled) {
      setGithubConnectOpen(false);
      setWorktreeSnapshot(undefined);
      return;
    }
    const listRecycles = window.electronAPI?.worktreeRecycle?.list;
    if (!listRecycles) return;
    const { refresh, dispose } = createHealthRefresh(listRecycles, (rows) =>
      setWorktreeSnapshot({ dataOwnerId, dataOwnerGeneration, rows }),
    );
    void refresh();
    const offWorktree = window.electronAPI?.onWorktreeChanged?.(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      dispose();
      offWorktree?.();
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, dataOwnerId, dataOwnerGeneration]);

  const scheduleSessionInputs = useMemo<readonly EnvironmentHealthSessionInput[] | undefined>(() => {
    if (!enabled || scheduleRuns.length === 0) return undefined;
    const sourceSessions = scheduleSessions ?? localSessions;
    const next: EnvironmentHealthSessionInput[] = [];
    for (const session of sourceSessions) {
      if (session.deviceLinkDeviceId) continue;
      next.push({
        id: session.id,
        userSendAt: session.userSendAt,
        activeTurnStartedAt: session.activeTurnStartedAt,
        lastTurnEndedAt: session.lastTurnEndedAt,
        hasErrorTail: errorSessionIds?.has(session.id) === true,
      });
    }
    return next;
  }, [enabled, scheduleRuns.length, scheduleSessions, localSessions, errorSessionIds]);

  const rawAlerts = useMemo(() => {
    if (!enabled) return [];
    return buildEnvironmentHealthAlerts({
      providers,
      prAuth,
      scheduleRuns,
      scheduleSessions: scheduleSessionInputs,
      scheduleFocusPath,
      worktreeRecycles,
      locale,
    });
  }, [
    enabled,
    providers,
    prAuth,
    scheduleRuns,
    scheduleSessionInputs,
    worktreeRecycles,
    locale,
  ]);

  const previousAlertFingerprints = useRef<ReadonlyMap<string, EnvironmentHealthAlert['kind']>>(new Map());
  useEffect(() => {
    const current = new Map(rawAlerts.map((alert) => [alert.fingerprint, alert.kind]));
    const previous = previousAlertFingerprints.current;
    for (const [fingerprint, kind] of previous) {
      if (!enabled || (kind === 'worktree-recycle' && worktreeRecycles === undefined)
          || (kind === 'automation-stalled' && !scheduleSnapshot)) {
        current.set(fingerprint, kind);
      }
    }
    previousAlertFingerprints.current = current;
    setDismissedFingerprints((dismissed) => {
      if (![...dismissed].some((fingerprint) => previous.has(fingerprint) && !current.has(fingerprint))) {
        return dismissed;
      }
      return new Set([...dismissed].filter((fingerprint) => !previous.has(fingerprint) || current.has(fingerprint)));
    });
  }, [rawAlerts, enabled, worktreeRecycles, scheduleSnapshot]);

  const alerts = useMemo(
    () => filterDismissedEnvironmentHealthAlerts(rawAlerts, dismissedFingerprints),
    [rawAlerts, dismissedFingerprints],
  );

  const onDismiss = useCallback((fingerprint: string) => {
    setDismissedFingerprints((previous) => {
      if (previous.has(fingerprint)) return previous;
      const next = new Set(previous);
      next.add(fingerprint);
      return next;
    });
  }, []);

  const onAction = useCallback(
    (action: EnvironmentHealthAction, alert: EnvironmentHealthAlert) => {
      // 账号状态先于 React 切换。旧提醒不能为新账号填草稿或触发导航。
      if (!enabled || !isDataOwnerGenerationCurrent({ dataOwnerId, generation: dataOwnerGeneration })) return;
      if (action.type === 'open-github-connect') {
        setGithubConnectOpen(true);
        return;
      }
      if (action.type === 'resolve-automations-with-ai') {
        const opened = openAutomationAiResolve({
          failures: action.failures,
          t,
          locale,
          navigate,
        });
        if (opened && shouldDismissEnvironmentHealthAlertOnAction(alert)) {
          onDismiss(alert.fingerprint);
        }
        return;
      }
      if (shouldDismissEnvironmentHealthAlertOnAction(alert)) {
        onDismiss(alert.fingerprint);
      }
      navigate(action.path);
    },
    [enabled, dataOwnerId, dataOwnerGeneration, locale, navigate, onDismiss, t],
  );

  const githubSetupDialog = enabled && githubConnectOpen ? (
    <Dialog.Root open onOpenChange={setGithubConnectOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          aria-describedby={undefined}
          onPointerDownOutside={(e) => e.preventDefault()}
          className="modal-panel fixed left-1/2 top-1/2 z-modal-raised flex max-h-[85vh] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto p-4 outline-none"
        >
          <Dialog.Title className="text-16 font-medium text-[var(--confirm-title)]">
            GitHub
          </Dialog.Title>
          <GithubAccountCard onConnected={() => setGithubConnectOpen(false)} />
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="secondary"
              tone="quiet"
              size="sm"
              onClick={() => {
                setGithubConnectOpen(false);
                navigate(GITHUB_PLUGIN_SETTINGS_PATH);
              }}
            >
              {t('ccAgent.sidebar.inbox.health.actions.openGithubPlugin')}
            </Button>
            <Dialog.Close asChild>
              <Button variant="secondary">
                {t('ccAgent.gitContext.pr.setup.connection.close')}
              </Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  ) : null;

  return {
    alerts,
    onAction,
    onDismiss,
    githubSetupDialog,
  };
}
