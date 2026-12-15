import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { CreateScheduleInput, UpdateScheduleInput } from '@cindy/maker-scheduler';
import { ScheduleFormDialog } from '@/features/scheduler/components/ScheduleFormDialog';
import type { ScheduleFormState } from '@/features/scheduler/hooks/useScheduleForm';
import type { LegacyScheduleDraft } from '../../../shared/legacyOlumeSchedules';
import { reviewLegacyScheduleRebuild } from '../../../shared/legacyScheduleReview';

export function LegacyScheduleRebuildDialog({
  draft,
  onClose,
  onSubmit,
}: {
  draft: LegacyScheduleDraft;
  onClose(): void;
  onSubmit(input: CreateScheduleInput): Promise<void>;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const rule = draft.candidate.rule;
  const timingLabel = t(`schedules.kinds.${rule?.kind}`, {
    minutes: rule?.intervalMinutes,
    time: rule?.timeOfDay,
    day: rule?.dayOfMonth,
    weekday: t(`schedules.weekdays.${rule?.dayOfWeek ?? 0}`),
  });
  const initialValues = useMemo<Partial<ScheduleFormState>>(() => {
    const timing = reviewLegacyScheduleRebuild(draft.candidate, draft.review.timezone).timing;
    return {
      name: draft.candidate.name ?? '',
      prompt: draft.candidate.prompt ?? '',
      cronExpr: timing && 'cronExpr' in timing ? timing.cronExpr : '0 9 * * *',
      intervalMs: timing && 'intervalMs' in timing ? timing.intervalMs : undefined,
      timezone: draft.review.timezone,
      recurring: true,
      manual: false,
      executionMode: 'agent',
      preRunHookEnabled: false,
      agentKind: 'claude-code',
      modelAgentKind: undefined,
      model: '',
      providerId: '',
      effort: '',
      fastMode: false,
      workspaceKind: 'dialogue',
      workingDir: '',
      useWorktree: false,
      targetSessionId: '',
      persistentSession: false,
      silentWhenIdle: false,
      notifyDesktop: false,
      notifyFeishu: false,
      notifyWecomGroup: false,
    };
  }, [draft]);
  const submit = async (value: CreateScheduleInput | UpdateScheduleInput) => {
    // 旧版规则重建仅允许本机模型。IPC 按字段名校验，设备键即使为空也要移除。
    const input = { ...value } as CreateScheduleInput;
    delete input.scriptConfig;
    delete input.preRunHook;
    delete input.targetSessionId;
    delete input.agentDeviceId;
    await onSubmit(input);
  };
  return (
    <ScheduleFormDialog
      open
      initial={null}
      initialValues={initialValues}
      legacyRebuild
      legacyTimingLabel={timingLabel}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSubmit={submit}
    />
  );
}
