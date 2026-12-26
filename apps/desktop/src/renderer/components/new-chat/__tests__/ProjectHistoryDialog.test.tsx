// @vitest-environment jsdom
// 单元层。沿用 Cindy v0.1.206 BranchWorktreeChip.test.tsx 的真实弹层与桥接桩。
// #24940 原测试覆盖 Git 查询，但不覆盖本机菜单、用户取消和切换身份时迟到的预览。
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectHistoryItem, ProjectHistoryResult } from '../../../../shared/projectHistory';
import { Tooltip } from '@/components/ui/tooltip';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { WorktreeChipsRow, type WorktreeChipsRowProps } from '../WorktreeChipsRow';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../FolderPickerPopover', () => ({
  FolderPickerPopover: () => null,
  addRecentFolder: vi.fn(),
}));
vi.mock('@/hooks/useProjectPickerOptions', () => ({
  getProjectPickerDisplayName: () => 'Neptune',
}));

const query = vi.fn<Window['electronAPI']['worktreeProjectQuery']>();
const close = vi
  .fn<Window['electronAPI']['closeWorktreeProjectQuery']>()
  .mockResolvedValue(undefined);
const commit = 'af53'.repeat(10);
const previous = 'db04'.repeat(10);
const baseRepo = '/Neptune';
const snapshotId = 'main-1';
const history = [{ sha: commit, subject: 'Neptune' }];
function page(items: ProjectHistoryItem[], nextOffset: number | null = null): ProjectHistoryResult {
  return { ok: true, commit, snapshotId, sha: commit, items, nextOffset };
}
const view = (options: Partial<WorktreeChipsRowProps> = {}) => (
  <React.StrictMode>
    <Tooltip.Provider>
      <WorktreeChipsRow
        variant="advancedOnly"
        folderPickerMode="project"
        cwd={baseRepo}
        enabled={false}
        onEnabledChange={vi.fn()}
        sourceBranch="main"
        onSourceBranchChange={vi.fn()}
        {...options}
      />
    </Tooltip.Provider>
  </React.StrictMode>
);
const open = () => screen.getByText('newChat.projectHistory.open');
const click = async (item: HTMLElement) => {
  await act(async () => {
    fireEvent.click(item);
  });
};
async function menu() {
  await click(await screen.findByTestId('create-agent-branch-chip'));
  await screen.findByRole('option', { name: 'main' });
}

const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  query.mockReset();
  close.mockClear();
  setDataOwnerGeneration('Neptune');
  Element.prototype.scrollIntoView = vi.fn();
  const detected = async ({ cwd }: { cwd: string }) => ({
    gitInstalled: true,
    isGitRepo: true,
    isInsideWorktree: cwd === '/nested',
    repoRoot: cwd,
    currentBranch: 'main',
  });
  const branches = async () => ({ current: 'main', branches: ['main', 'stable'] });
  vi.stubGlobal('electronAPI', {
    worktreeDetectCwd: detected,
    worktreeListBranches: branches,
    worktreeProjectQuery: query,
    closeWorktreeProjectQuery: close,
    deviceLink: {
      invoke: (_channelOwner: string, channel: string, [args]: [{ cwd: string }]) =>
        channel === 'worktree:detect-cwd' ? detected(args) : branches(),
    },
  });
});
afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
  Element.prototype.scrollIntoView = originalScroll;
  vi.unstubAllGlobals();
});

it('仅显式查询选中分支，按各自游标追加历史、变更和分支，返回时不重复查询', async () => {
  query
    .mockResolvedValueOnce(page(history, 17))
    .mockResolvedValueOnce(page([{ sha: previous, subject: 'Mercury' }]))
    .mockImplementation(async ({ operation, offset }) => {
      if (operation === 'snapshot_show')
        return offset === 5
          ? page([{ path: 'old.ts', status: 'D' }])
          : page([{ path: 'new.ts', status: 'A' }], 5);
      return offset === 9 ? page([{ branch: 'latest' }]) : page([{ branch: 'archive' }], 9);
    });
  const toggle = vi.fn();
  render(view({ onEnabledChange: toggle, sourceBranch: 'stable' }));
  await menu();
  expect(query).not.toHaveBeenCalled();
  await click(open());
  const initial = { baseRepo, branch: 'stable', operation: 'snapshot_log' };
  expect(query.mock.calls).toEqual([[{ ...initial, openId: expect.any(String) }]]);
  await click(screen.getByText('newChat.projectHistory.more'));
  expect(query).toHaveBeenLastCalledWith({ ...initial, snapshotId, offset: 17 });
  await click(screen.getByText('Mercury'));
  for (const more of screen.getAllByText('newChat.projectHistory.more')) await click(more);
  const scope = { baseRepo, branch: 'stable', snapshotId, sha: previous };
  expect(query).toHaveBeenCalledWith({ ...scope, operation: 'snapshot_show', offset: 5 });
  expect(query).toHaveBeenCalledWith({ ...scope, operation: 'snapshot_branches', offset: 9 });
  const details = within(screen.getByRole('dialog'));
  for (const title of ['new.ts', 'old.ts', 'archive', 'latest'])
    expect(details.getByText(title)).toBeTruthy();
  await click(screen.getByRole('button', { name: 'newChat.projectHistory.back' }));
  expect(screen.getByText('Mercury')).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(6);
  await click(screen.getByRole('button', { name: 'newChat.projectHistory.close' }));
  expect(close).toHaveBeenCalledWith(snapshotId);
  expect(toggle).not.toHaveBeenCalled();
});

it('返回后查看另一条提交，旧详情的过期回包不能清空当前预览', async () => {
  let finish!: (reply: ProjectHistoryResult) => void;
  const oldFiles = new Promise<ProjectHistoryResult>((resolve) => {
    finish = resolve;
  });
  query
    .mockResolvedValueOnce(page([...history, { sha: previous, subject: 'Mercury' }]))
    .mockImplementation(async ({ operation, sha }) => {
      if (operation === 'snapshot_branches') return page([]);
      return sha === previous ? oldFiles : page([{ path: 'current.ts', status: 'M' }]);
    });
  render(view());
  await menu();
  await click(open());
  await click(screen.getByText('Mercury'));
  await click(screen.getByRole('button', { name: 'newChat.projectHistory.back' }));
  await click(screen.getByText('Neptune'));
  await act(async () => finish({ ok: false, reason: 'expired' }));
  expect(screen.getByText('current.ts')).toBeTruthy();
  expect(screen.getByText('newChat.projectHistory.noBranches')).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
});

it('保留分页重试位置，失效时释放旧快照重新开始，取消不报错', async () => {
  query
    .mockResolvedValueOnce(page(history, 13))
    .mockRejectedValueOnce(new Error('internal'))
    .mockResolvedValueOnce({ ok: false, reason: 'expired' })
    .mockResolvedValueOnce({ ok: false, reason: 'cancelled' });
  render(view());
  await menu();
  await click(open());
  await click(screen.getByText('newChat.projectHistory.more'));
  expect(screen.getByText('Neptune')).toBeTruthy();
  await click(screen.getByText('commonUi.retry'));
  expect(query.mock.calls[2]).toEqual(query.mock.calls[1]);
  expect(close).toHaveBeenCalledWith(snapshotId);
  await click(screen.getByText('newChat.projectHistory.reload'));
  expect(query.mock.calls[3]).toEqual([
    { baseRepo, branch: 'main', operation: 'snapshot_log', openId: expect.any(String) },
  ]);
  expect(query.mock.calls[3]![0].openId).not.toBe(query.mock.calls[0]![0].openId);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['account', 'branch', 'project', 'close'])(
  '预览途中 %s 变动时释放迟到的结果',
  async (change) => {
    let complete!: (reply: ProjectHistoryResult) => void;
    query.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const { rerender } = render(view());
    await menu();
    await click(open());
    expect(query).toHaveBeenCalledTimes(1);
    if (change === 'account') act(() => setDataOwnerGeneration('Neptune'));
    if (change === 'branch') rerender(view({ sourceBranch: 'stable' }));
    if (change === 'project') await act(async () => rerender(view({ cwd: '/Other' })));
    if (change === 'close')
      await click(screen.getByRole('button', { name: 'newChat.projectHistory.close' }));
    expect(close).toHaveBeenCalledWith(query.mock.calls[0]![0].openId);
    await act(async () => complete(page(history)));
    expect(close).toHaveBeenCalledWith(snapshotId);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  },
);

it('非项目、设备、SSH 与嵌套工作区没有本机预览入口', async () => {
  const { rerender } = render(view({ folderPickerMode: 'folder' }));
  await menu();
  expect(screen.queryByText('newChat.projectHistory.open')).toBeNull();
  await act(async () => rerender(view({ deviceLinkDeviceId: 'remote' })));
  await menu();
  expect(screen.queryByText('newChat.projectHistory.open')).toBeNull();
  await act(async () => rerender(view({ worktreeDisabled: true })));
  expect(screen.queryByTestId('create-agent-branch-chip')).toBeNull();
  await act(async () => rerender(view({ cwd: '/nested' })));
  expect(screen.queryByTestId('create-agent-branch-chip')).toBeNull();
  expect(query).not.toHaveBeenCalled();
});
