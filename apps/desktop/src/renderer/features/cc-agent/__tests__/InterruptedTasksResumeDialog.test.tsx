// @vitest-environment jsdom
/**
 * 启动「继续上次中断的任务」弹窗:只对仍勾选、且提交时仍处于中断态的任务发续跑指令。
 *
 * 依据:产品决策(2026-10-19)默认全选、可去掉不想继续的;没勾选的任务不得被续跑,
 * 它们的中断横幅留给用户之后单独处理。续跑复用横幅的 CONTINUE_AFTER_APP_EXIT_PROMPT。
 * 弹窗打开期间任务可能已被其它窗口继续(PR #6390 review),提交前必须重新取中断集合,
 * 否则会对已恢复的任务重复续跑一轮。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { CONTINUE_AFTER_APP_EXIT_PROMPT } from '../../../../shared/interruptedTurn';
import { InterruptedTasksResumeDialog } from '../InterruptedTasksResumeDialog';

const sendUiTrigger = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/scrollbarAutoHide', () => ({ flashScrollbar: () => {} }));
vi.mock('@/lib/makerChatStore', () => ({ makerChatStore: { sendUiTrigger } }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
  vi.unstubAllGlobals();
  sendUiTrigger.mockClear();
});

function session(id: string, title: string) {
  return {
    id,
    title,
    source: 'desktop',
    agentKind: 'cc',
    workingDir: `/code/${id}`,
    workspaceKind: 'project',
    createdAt: new Date().toISOString(),
  };
}

function mount(
  ownerId: string,
  interruptedResumeCandidates: typeof window.electronAPI.localDb.sessions.interruptedResumeCandidates,
  getMany: () => Promise<ReturnType<typeof session>[]>,
) {
  setDataOwnerGeneration(ownerId);
  vi.stubGlobal('electronAPI', { localDb: { sessions: { interruptedResumeCandidates, getMany } } });
  render(<InterruptedTasksResumeDialog />);
}

describe('InterruptedTasksResumeDialog', () => {
  it('continues only checked tasks that are still interrupted at submit time', async () => {
    const now = Date.now();
    const listCandidates = vi
      .fn()
      .mockResolvedValueOnce([
        { sessionId: 's-a', interruptedAt: now - 120_000, activity: '运行测试' },
        { sessionId: 's-b', interruptedAt: now - 60_000, activity: null },
        { sessionId: 's-c', interruptedAt: now - 30_000, activity: null },
      ])
      // 提交时 s-c 已在别处被继续,不再中断。
      .mockResolvedValueOnce([
        { sessionId: 's-a', interruptedAt: now - 120_000, activity: '运行测试' },
        { sessionId: 's-b', interruptedAt: now - 60_000, activity: null },
      ]);
    mount('owner-1', listCandidates, async () => [
      session('s-a', '任务 A'),
      session('s-b', '任务 B'),
      session('s-c', '任务 C'),
    ]);

    await screen.findByRole('alertdialog');
    expect(screen.getByText('任务 A')).toBeTruthy();
    expect(screen.getByText(/s-a · 运行测试/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: '任务 B' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'chat.interruptedResumeDialog.continueSelected' }),
    );

    await waitFor(() => expect(sendUiTrigger).toHaveBeenCalledTimes(1));
    expect(sendUiTrigger).toHaveBeenCalledWith('s-a', CONTINUE_AFTER_APP_EXIT_PROMPT);
  });

  it.each(['same', 'different'])(
    'discards a late candidate list after a %s-owner change',
    async (change) => {
      const candidates = [{ sessionId: 'stale', interruptedAt: Date.now(), activity: null }];
      const pending = Promise.withResolvers<typeof candidates>();
      const list = vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue([{ ...candidates[0], sessionId: 'current' }]);
      const getMany = vi.fn(async () => [session('current', '当前任务')]);
      mount('loading', list, getMany);

      act(() => setDataOwnerGeneration(change === 'same' ? 'loading' : 'other'));
      await screen.findByText('当前任务');
      await act(async () => pending.resolve(candidates));
      expect(getMany).toHaveBeenCalledExactlyOnceWith(['current']);
    },
  );

  it('resets the selection before showing the same session ID in a new generation', async () => {
    const candidates = [{ sessionId: 'shared', interruptedAt: Date.now(), activity: null }];
    const pending = Promise.withResolvers<ReturnType<typeof session>[]>();
    const getMany = vi
      .fn()
      .mockResolvedValueOnce([session('shared', '原任务')])
      .mockReturnValue(pending.promise);
    mount('selection', async () => candidates, getMany);
    fireEvent.click(await screen.findByRole('checkbox', { name: '原任务' }));

    act(() => setDataOwnerGeneration('selection'));
    expect(screen.queryByText('原任务')).toBeNull();
    await act(async () => pending.resolve([session('shared', '当前任务')]));
    expect(screen.getByRole('checkbox', { name: '当前任务', checked: true })).toBeTruthy();
  });

  it.each(['same', 'different'])(
    'drops a pending confirmation after a %s-owner change',
    async (change) => {
      const owner = `confirm-${change}`;
      const candidates = [{ sessionId: 'shared', interruptedAt: Date.now(), activity: null }];
      const pending = Promise.withResolvers<typeof candidates>();
      const list = vi
        .fn()
        .mockResolvedValueOnce(candidates)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue([]);
      mount(owner, list, async () => [session('shared', '原任务')]);
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'chat.interruptedResumeDialog.continueSelected',
        }),
      );
      expect(list).toHaveBeenCalledTimes(2);

      act(() => setDataOwnerGeneration(change === 'same' ? owner : 'other'));
      await act(async () => pending.resolve(candidates));
      expect(sendUiTrigger).not.toHaveBeenCalled();
    },
  );
});
