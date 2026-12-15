// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Schedule } from '@cindy/maker-scheduler';

// #6832 · unit/jsdom。用真实表单验证保存与目录加载，纯逻辑测试覆盖不到跨设备目录接线。
// 最小输入为远端独有的模型，或两端同名但强度、Fast 能力不同的模型。
const state = vi.hoisted(() => ({
  warning: vi.fn(),
  references: new Map<string, unknown>(),
  loading: false,
  localModels: [{ id: 'shared', efforts: ['low'], supportsFastMode: false }],
  remoteModels: [
    { id: 'shared', efforts: ['ultra'], supportsFastMode: true },
    { id: 'remote-only', efforts: ['ultra'], supportsFastMode: true },
  ],
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/toast', () => ({ toast: { warning: state.warning, success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useAgentCapabilities', () => ({
  getCachedCapabilities: () => null,
  useAgentCapabilities: (_agent: string, device?: string) => ({
    capabilities: { availableModels: device && !state.loading ? state.remoteModels : state.localModels, hasFastMode: true },
    loading: !!device && state.loading,
  }),
}));
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: [{ id: 'source', connected: true, agents: ['codex'], routing: { codex: {} },
    models: { codex: state.localModels } }], loading: false }),
}));
vi.mock('@/hooks/useDeviceProviders', () => ({
  useDeviceProviders: () => ({ providers: [{ id: 'source', connected: true, agents: ['codex'], routing: { codex: {} },
    models: { codex: state.loading ? state.localModels : state.remoteModels } }], loading: state.loading }),
}));
vi.mock('@/hooks/useFeishuBot', () => ({ useFeishuBot: () => ({ status: 'disconnected' }) }));
vi.mock('@/hooks/useWecomGroupNotificationSettings', () => ({ useWecomGroupNotificationSettings: () => ({}) }));
vi.mock('@/hooks/useProjectPickerOptions', () => ({ useProjectPickerOptions: () => [] }));
vi.mock('../../hooks/useSessionReferences', () => ({ useSessionReferences: () => state.references }));
vi.mock('@radix-ui/react-dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Root: Pass, Portal: Pass, Overlay: () => null, Content: Pass, Title: Pass, Description: Pass, Close: Pass };
});
vi.mock('@/components/ui/tooltip', () => ({ Tip: ({ children }: { children?: ReactNode }) => children }));
vi.mock('../TemplateGallery', () => ({ TemplateGallery: () => null }));
vi.mock('../TemplateParamForm', () => ({ TemplateParamForm: () => null }));
vi.mock('../BoundSessionCard', () => ({ BoundSessionCard: () => null }));
vi.mock('../ScheduleChips', () => ({
  ProjectChip: () => null, ScheduleChip: () => null, ScheduleSettingsButton: () => null, ThreadPickerInline: () => null,
  ModelEffortChip: ({ onSelect, remoteLocation }: { onSelect: (choice: unknown) => void; remoteLocation: string }) => (
    <>
      <button onClick={() => onSelect({ engine: 'codex', modelId: 'shared', providerId: 'source',
        effort: 'low', fast: false })}>select local</button>
      {remoteLocation !== 'none' && (
        <button onClick={() => onSelect({ engine: 'codex', modelId: 'remote-only', providerId: 'source',
          effort: 'ultra', fast: true, agentDevice: { deviceId: 'studio' } })}>select remote</button>
      )}
    </>
  ),
}));

import { LegacyScheduleRebuildDialog } from '@/components/settings/LegacyScheduleRebuildDialog';
import { ScheduleFormDialog } from '../ScheduleFormDialog';

function schedule(patch: Partial<Schedule> = {}): Schedule {
  return { id: 'schedule', name: 'Test', prompt: 'Check work', agentKind: 'codex',
    model: 'shared', providerId: 'source', cronExpr: '0 9 * * *', timezone: 'UTC',
    recurring: true, manual: false, workspaceKind: 'dialogue', useWorktree: false,
    notify: { desktop: true, feishu: false }, status: 'active', kind: 'cron', source: 'user',
    jobType: 'prompt', createdAt: 1, updatedAt: 1, ...patch };
}
function mount(initial: Schedule) {
  const onSubmit = vi.fn(async () => {});
  const element = () => <ScheduleFormDialog open initial={initial} onOpenChange={() => {}} onSubmit={onSubmit} />;
  const view = render(element());
  return { onSubmit, refresh: () => view.rerender(element()),
    save: () => fireEvent.click(screen.getByRole('button', { name: 'scheduler.editor.promptDialog.saveAria' })) };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.references.clear();
  state.loading = false;
  localStorage.clear();
});
afterEach(cleanup);

it('saves a selected remote-only model against its own catalog', async () => {
  const form = mount(schedule());
  fireEvent.click(screen.getByText('select remote'));
  form.save();
  await waitFor(() => expect(form.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    agentDeviceId: 'studio', model: 'remote-only', providerId: 'source', effort: 'ultra', fastMode: true,
  }), true));
});

it.each([
  { state: 'missing' },
  { state: 'available', status: 'archived' },
  { state: 'available', status: 'active', agentDeviceId: 'other' },
])('preserves the persistent task restart location when its thread is $state / $status', async reference => {
  state.references.set('bound', { id: 'bound', agentKind: 'codex', ...reference });
  const form = mount(schedule({ targetSessionId: 'bound', persistentSession: true, agentDeviceId: 'studio' }));
  form.save();
  await waitFor(() => expect(form.onSubmit).toHaveBeenCalled());
  expect(form.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    persistentSession: true, agentDeviceId: 'studio', model: 'shared', providerId: 'source',
  }), true);
});

it('validates an override at the bound task location even without a saved device', async () => {
  state.references.set('bound', { id: 'bound', state: 'available', status: 'active', agentKind: 'codex', agentDeviceId: 'studio' });
  const form = mount(schedule({ targetSessionId: 'bound', model: 'remote-only', modelAgentKind: 'codex' }));
  form.save();
  await waitFor(() => expect(form.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    targetSessionId: 'bound', model: 'remote-only',
  }), true));
});

it('keeps legacy remote effort and Fast when the local same-ID copy differs', async () => {
  const form = mount(schedule({ agentDeviceId: 'studio', effort: 'ultra', fastMode: true }));
  form.save();
  await waitFor(() => expect(form.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    effort: 'ultra', fastMode: true,
  }), true));
});

it('rejects a model missing from the selected remote catalog', () => {
  const form = mount(schedule({ agentDeviceId: 'studio', model: 'removed', modelAgentKind: 'codex' }));
  form.save();
  expect(form.onSubmit).not.toHaveBeenCalled();
  expect(state.warning).toHaveBeenCalledWith('scheduler.editor.validation.modelUnavailable');
});

it('preserves remote preferences while its catalog refresh is still loading', async () => {
  state.loading = true;
  const form = mount(schedule({ agentDeviceId: 'studio', effort: 'ultra', fastMode: true }));
  state.loading = false;
  form.refresh();
  form.save();
  await waitFor(() => expect(form.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    effort: 'ultra', fastMode: true,
  }), true));
});

it('拒绝把已绑定的本机任务改派到另一台电脑', async () => {
  state.references.set('bound', { sessionId: 'bound', state: 'available', status: 'active', agentKind: 'codex' });
  const form = mount(schedule({ targetSessionId: 'bound' }));
  fireEvent.click(screen.getByText('select remote'));
  expect(state.warning).toHaveBeenCalledWith('scheduler.chips.model.boundLocationLocked');
  form.save();
  await waitFor(() => expect(form.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    targetSessionId: 'bound', model: 'shared', agentDeviceId: undefined,
  }), true));
});

// #6832 · OLume 重建 IPC 按 Object.keys 校验白名单，普通表单的空设备字段也会被拒。
// 通过实际重建表单提交一条本地规则，覆盖旧草稿测试未触发的最终投影。
it('旧版任务重建只允许本机模型，提交时省略运行设备字段', async () => {
  const submit = vi.fn<(input: unknown) => Promise<void>>().mockResolvedValue(undefined);
  render(<LegacyScheduleRebuildDialog onClose={vi.fn()} onSubmit={submit} draft={{
    id: 'draft', revision: 'fixture', state: 'draft',
    candidate: { key: 'old', name: 'Daily', prompt: 'Check work', eligible: true, reasons: [],
      rule: { kind: 'daily', timeOfDay: '09:00', runCount: 0, sessionMode: 'reuse', wasActive: false } },
    review: { timezone: 'UTC', reasons: [] },
  }} />);
  fireEvent.click(screen.getByRole('radio', { name: 'scheduler.editor.runSession.fresh' }));
  fireEvent.click(screen.getByText('select local'));
  fireEvent.click(screen.getByLabelText('schedules.rebuild.reviewed'));
  fireEvent.click(screen.getByRole('button', { name: 'schedules.rebuild.create' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({ model: 'shared' })));
  expect(submit.mock.calls[0]?.[0]).not.toHaveProperty('agentDeviceId');
  expect(screen.queryByText('select remote')).toBeNull();
});
