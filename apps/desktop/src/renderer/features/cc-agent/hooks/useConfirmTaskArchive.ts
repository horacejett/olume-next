import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type { Session } from '@/lib/ccAgent.types';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  archiveConfirmDescription,
  loadActiveBoundScheduleNames,
} from '@/features/scheduler/lib/archiveScheduleWarning';
import {
  resolveWorktreeRemovalPreflight,
  type WorktreeRemovalPreflight,
} from '@/lib/worktreeRemovalWarning';

export const prepareSessionArchive = async ({
  sessionId, session, includeSchedules, bindingBlocked, isCurrent, confirmArchive,
}: {
  sessionId: string;
  session?: Session;
  includeSchedules: boolean;
  bindingBlocked: () => Promise<boolean>;
  isCurrent: () => boolean;
  confirmArchive: ReturnType<typeof useConfirmTaskArchive>;
}): Promise<boolean> => {
  const schedules = includeSchedules
    ? loadActiveBoundScheduleNames([{ id: sessionId, deviceLinkDeviceId: session?.deviceLinkDeviceId }])
        .then((map) => map.get(sessionId) ?? [])
    : Promise.resolve([]);
  const [blocked, boundSchedules] = await Promise.all([bindingBlocked(), schedules]);
  if (blocked || !isCurrent()) return false;
  const preflight = await resolveWorktreeRemovalPreflight(sessionId, session?.deviceLinkDeviceId);
  if (!isCurrent()) return false;
  return preflight === 'clean' && boundSchedules.length === 0
    ? true
    : confirmArchive(preflight, boundSchedules);
};

/** 与会话顶栏共用归档提示。工作树状态未知时仍须确认，保留改动与关联的自动化。 */
export function useConfirmTaskArchive() {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  return useCallback(
    (preflight: WorktreeRemovalPreflight, scheduleNames: readonly string[]) =>
      confirm({
        title: t('ccAgent.sidebar.confirmArchive.title'),
        description: archiveConfirmDescription(t, {
          dirtyWorktree: preflight === 'dirty',
          scheduleNames,
        }),
        confirmText: t('ccAgent.sidebar.confirmArchive.confirm'),
        cancelText: t('ccAgent.sidebar.confirmArchive.cancel'),
      }),
    [confirm, t],
  );
}
