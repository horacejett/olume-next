// @vitest-environment jsdom
/**
 * 真实组件 BDD：明确时区→所选规则→暂停草稿→查看/改名/撤销；晚到 owner 结果隔离。
 * 缺口：Main 测试不经过表单。最小输入两个规则、空时区、迟到 promise。unit，无真实 IPC。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LegacyOlumeScheduleDrafts } from '../LegacyOlumeScheduleDrafts';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { LegacyImportReply, LegacyOlumeImportApi } from '../../../../shared/legacyOlumeImport';
import type { LegacyScheduleDraft } from '../../../../shared/legacyOlumeSchedules';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const draft: LegacyScheduleDraft = {
  id: 'legacy-schedule-' + 'a'.repeat(32),
  revision: 'fixture',
  state: 'draft',
  candidate: {
    key: 'automation:2',
    name: 'Synthetic monthly',
    prompt: 'Read-only synthetic prompt',
    eligible: true,
    reasons: [],
    rule: {
      kind: 'monthly',
      timeOfDay: '09:00',
      dayOfMonth: 31,
      runCount: 0,
      sessionMode: 'reuse',
      wasActive: true,
    },
  },
  review: { timezone: 'UTC', reasons: [], timing: { cronExpr: '0 9 31 * *' } },
};
const first = { ...draft.candidate, key: 'automation:1', name: 'First schedule' };
beforeEach(() => setDataOwnerGeneration('owner-a'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('必须明确时区后才能保存所选任务；查看提示词不会执行或建立旧任务绑定', async () => {
  const request = vi.fn<LegacyOlumeImportApi['request']>(async (input) => {
    if (input.action === 'list-schedules') return { ok: true, scheduleDrafts: [] };
    if (input.action === 'import-schedule' || input.action === 'open-schedule')
      return { ok: true, scheduleDrafts: [draft] };
    return { ok: false, code: 'INVALID_REQUEST' };
  });
  render(
    <LegacyOlumeScheduleDrafts
      api={{ request }}
      token="fixture-token"
      candidates={[first, draft.candidate]}
    />,
  );
  const save = screen.getByRole('button', { name: 'schedules.import' });
  await waitFor(() => expect(request).toHaveBeenCalledWith({ action: 'list-schedules' }));
  expect((save as HTMLButtonElement).disabled).toBe(true);
  const zone = screen.getByRole('combobox', { name: 'schedules.timezone' });
  expect((zone as HTMLInputElement).value).toBe('');
  fireEvent.change(zone, { target: { value: 'Bad/Zone' } });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(zone, { target: { value: 'America/New_York' } });
  expect(screen.getAllByText('schedules.reasons.dst')).toHaveLength(2);
  fireEvent.change(zone, { target: { value: 'UTC' } });
  fireEvent.click(screen.getAllByRole('radio')[1]);
  fireEvent.click(save);
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      action: 'import-schedule',
      token: 'fixture-token',
      key: 'automation:2',
      timezone: 'UTC',
    }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'schedules.open' }));
  await screen.findByText(draft.candidate.prompt!);
  expect(request.mock.calls.map(([input]) => input.action)).toEqual([
    'list-schedules',
    'import-schedule',
    'open-schedule',
  ]);
});
it('改名后的草稿显示修改状态并移除撤销动作', async () => {
  const request = vi.fn<LegacyOlumeImportApi['request']>(async (input) => ({
    ok: true,
    scheduleDrafts: [
      input.action === 'rename-schedule'
        ? { ...draft, state: 'modified', candidate: { ...draft.candidate, name: input.name } }
        : draft,
    ],
  }));
  render(<LegacyOlumeScheduleDrafts api={{ request }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'providers.rename' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'providers.name' }), {
    target: { value: 'My schedule' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'providers.saveName' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'providers.undo' })).toBeNull());
  expect(request).toHaveBeenCalledWith({
    action: 'rename-schedule',
    id: draft.id,
    revision: draft.revision,
    name: 'My schedule',
  });
});
it('窗口间隔显示窗口锚点，无约束间隔才显示完成后计时，窗口仍需复核', async () => {
  const interval = {
    ...first,
    rule: { ...first.rule!, kind: 'interval' as const, intervalMinutes: 30 },
  };
  const windowed = {
    ...interval,
    key: 'automation:2',
    reasons: ['window' as const],
    rule: { ...interval.rule, activeWindowStart: '09:00', activeWindowEnd: '18:00' },
  };
  const request = vi.fn<LegacyOlumeImportApi['request']>(async () => ({
    ok: true,
    scheduleDrafts: [],
  }));
  render(
    <LegacyOlumeScheduleDrafts api={{ request }} token="token" candidates={[interval, windowed]} />,
  );
  await waitFor(() => expect(request).toHaveBeenCalledWith({ action: 'list-schedules' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'schedules.timezone' }), {
    target: { value: 'UTC' },
  });
  expect(screen.getAllByText('schedules.kinds.interval')).toHaveLength(1);
  expect(screen.getByText('schedules.kinds.intervalWindow')).toBeTruthy();
  expect(screen.getByText('schedules.reasons.window')).toBeTruthy();
  expect(screen.getAllByText('schedules.compatible')).toHaveLength(1);
});
it('owner 切换丢弃迟到列表，A→B→A 的旧组件不能提交', async () => {
  let resolve!: (reply: LegacyImportReply) => void;
  const request = vi.fn<LegacyOlumeImportApi['request']>(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(
    <LegacyOlumeScheduleDrafts api={{ request }} token="token" candidates={[first]} />,
  );
  setDataOwnerGeneration('owner-b');
  await act(async () => resolve({ ok: true, scheduleDrafts: [draft] }));
  expect(screen.queryByRole('button', { name: 'schedules.open' })).toBeNull();
  setDataOwnerGeneration('owner-a');
  view.rerender(<LegacyOlumeScheduleDrafts api={{ request }} token="token" candidates={[first]} />);
  expect(screen.queryByRole('button', { name: 'schedules.import' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
