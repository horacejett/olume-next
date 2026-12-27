// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppShortcutId } from '../../../../../shared/appShortcuts';

vi.mock('@/lib/appShortcutStore', async () => {
  const shared = await import('../../../../../shared/appShortcuts');
  return {
    getAppShortcutCombos: (id: AppShortcutId) =>
      shared.getEffectiveAppShortcuts({}, 'win32').get(id) ?? [],
    getAppShortcutPlatform: () => 'win32',
    subscribeAppShortcuts: () => () => {},
  };
});

import { useInboxShortcuts } from '@/hooks/useInboxShortcuts';
import { useTaskListMode } from '@/hooks/useTaskListMode';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { setTerminalPreferCtrlShortcuts } from '@/lib/terminalShortcutPriority';
import { subscribeDesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { toast } from '@/lib/toast';
import type { Session } from '@/lib/ccAgent.types';
import { clearInboxWorkingRows, publishInboxWorkingRows } from '../../sidebar/inboxWorkingRegistry';
import { dispatchInboxTaskCommand } from '../../lib/inboxTaskCommands';
import { useSidebarInboxCommands } from '../useSidebarInboxCommands';

vi.mock('@/lib/toast', () => ({ toast: { info: vi.fn() } }));
vi.mock('@/lib/secondaryWindow', () => ({ isSecondaryWindow: () => false }));
vi.mock('../../lib/offlineSessionArchive', () => ({ canQueueOfflineSessionArchive: () => false }));
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

function fireKey(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const task = { id: 'current', status: 'active', title: '任务一' } as Session;
const next = { ...task, id: 'next', title: '任务二' };
const workingOwner = {};
const action = vi.fn(async (): Promise<'handled' | 'marked-read' | undefined> => 'handled');
const openTask = vi.fn();
const expand = vi.fn();
const settle = vi.fn();
const canOpen = vi.fn(() => true);
const sidebar = { current: document.createElement('div') };
const key = (code: string, extra: KeyboardEventInit = {}) =>
  fireKey(document.body, { code, ctrlKey: true, ...extra });

function Harness({ filtered = false, current = task } = {}) {
  const { mode } = useTaskListMode();
  useInboxShortcuts(expand);
  useSidebarInboxCommands({
    inbox: mode === 'inbox', viewedId: current.id, sessions: filtered ? [next] : [current, next], inboxSource: [current, next],
    sidebar, urgentSet: new Set([task.id, next.id]), sidebarNotifications: new Set(), remoteWaitingRows: new Set(),
    onAction: action, onOpen: openTask, canOpen, settleMarkedRead: settle,
  });
  return <div className="xterm"><textarea aria-label="终端" /></div>;
}

beforeEach(() => {
  vi.clearAllMocks();
  setDataOwnerGeneration('first', 1);
  window.location.hash = '#/cc-agent/current';
  localStorage.clear();
  localStorage.setItem('featureIntro.taskInbox.seen', '1');
  localStorage.setItem('sidebar.taskListMode', 'inbox');
  window.dispatchEvent(new StorageEvent('storage', { key: 'sidebar.taskListMode' }));
  publishInboxWorkingRows(workingOwner, new Map([[':current', false]]));
  sidebar.current.innerHTML = '<div data-sidebar-navigation-row="true" data-session-id="current"></div>' +
    '<div data-sidebar-navigation-row="true" data-session-id="next"></div>';
});

afterEach(() => {
  cleanup();
  clearInboxWorkingRows(workingOwner);
  setDataOwnerGeneration(null);
  localStorage.clear();
  window.location.hash = '';
  delete document.body.dataset.appShortcutRecording;
});

describe('桌面收件箱快捷键与会话顶部共用动作', () => {
  it('搜索、编辑标签、删除和模型选择按键只发给已订阅的界面', () => {
    render(<Harness />);
    const target = vi.fn(() => true);
    const stop = subscribeDesktopShortcutCommand(target);
    try {
      expect(key('KeyK', { shiftKey: true }).defaultPrevented).toBe(true);
      expect(expand).toHaveBeenCalledOnce();
      expect(key('KeyT').defaultPrevented).toBe(true);
      expect(key('Backspace', { shiftKey: true }).defaultPrevented).toBe(true);
      expect(key('Period').defaultPrevented).toBe(true);
      expect(target.mock.calls).toEqual([
        [{ type: 'search-tasks' }], [{ type: 'edit-task-tags' }],
        [{ type: 'delete-task' }], [{ type: 'open-model-picker' }],
      ]);
      expect(action).not.toHaveBeenCalled();
    } finally {
      stop();
    }
    expect(key('Period').defaultPrevented).toBe(false);
    expect(key('KeyT').defaultPrevented).toBe(false);
    expect(key('Backspace', { shiftKey: true }).defaultPrevented).toBe(false);
  });

  it('切换时展开侧栏，按显示顺序切到下一条待处理，普通列表执行归档', async () => {
    render(<Harness />);
    act(() => { key('KeyU'); });
    expect(openTask).toHaveBeenCalledWith(next);
    act(() => { key('KeyI'); });
    expect(expand).toHaveBeenCalledOnce();
    expect(localStorage.getItem('sidebar.taskListMode')).toBe('tasks');
    act(() => { key('KeyE'); });
    expect(action).toHaveBeenCalledExactlyOnceWith('current', 'archive', task);
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('shortcuts.toast.taskArchived', expect.anything()));
  });

  it('已完成工作树只接受恢复命令，快捷键不重复完成', () => {
    const session: Session = {
      ...task, worktreePath: '/repo/task', lastTurnInboxPolicy: 'silent', inboxHandledAt: '2026-12-24T08:00:00Z',
    };
    render(<Harness current={session} />);
    expect(key('KeyE').defaultPrevented).toBe(false);
    expect(dispatchInboxTaskCommand({ session, action: 'complete' })).toBe(false);
    expect(dispatchInboxTaskCommand({ session, action: 'unarchive' })).toBe(true);
    expect(action).toHaveBeenCalledExactlyOnceWith(session.id, 'unarchive', session);
  });

  it('完成可撤销，撤销失败或切换账号时不重新打开任务', async () => {
    render(<Harness />);
    act(() => { key('KeyE'); });
    expect(action).toHaveBeenCalledExactlyOnceWith('current', 'complete', task);
    await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    const options = vi.mocked(toast.info).mock.calls[0][1];
    const undo = options?.action;
    if (!undo) throw new Error('完成后缺少撤销操作');
    action.mockResolvedValueOnce(undefined);
    await act(undo.onClick);
    expect(openTask).not.toHaveBeenCalled();
    expect(action).toHaveBeenLastCalledWith('current', 'unarchive', task);
    await act(undo.onClick);
    expect(openTask).toHaveBeenCalledWith(task);
    act(() => setDataOwnerGeneration('second', 2));
    await act(undo.onClick);
    expect(action).toHaveBeenCalledTimes(3);
  });

  it('筛选隐藏当前任务后只接收已核对的顶部动作，切到同名远端时拒绝', () => {
    clearInboxWorkingRows(workingOwner);
    render(<Harness filtered />);
    expect(key('KeyE').defaultPrevented).toBe(false);
    expect(dispatchInboxTaskCommand({ session: task, action: 'complete' })).toBe(true);
    expect(action).toHaveBeenCalledExactlyOnceWith(task.id, 'complete', task);
    window.location.hash = '#/cc-agent/current?device=other';
    expect(dispatchInboxTaskCommand({ session: task, action: 'complete' })).toBe(false);
    expect(action).toHaveBeenCalledOnce();
  });

  it('处理置顶任务后同步已读，设备不匹配和运行状态变化时拒绝顶部命令', async () => {
    render(<Harness />);
    expect(dispatchInboxTaskCommand({ session: { ...task, deviceLinkDeviceId: 'wrong' }, action: 'complete' })).toBe(false);
    publishInboxWorkingRows(workingOwner, new Map([[':current', true]]));
    expect(dispatchInboxTaskCommand({ session: task, action: 'complete' })).toBe(false);
    expect(key('KeyE').defaultPrevented).toBe(false);
    publishInboxWorkingRows(workingOwner, new Map([[':current', false]]));
    action.mockResolvedValueOnce('marked-read');
    expect(dispatchInboxTaskCommand({ session: task, action: 'complete' })).toBe(true);
    await waitFor(() => expect(settle).toHaveBeenCalledWith(task, task.id));
    expect(action).toHaveBeenCalledOnce();
    window.location.hash = '#/cc-agent/other';
    expect(dispatchInboxTaskCommand({ session: task, action: 'complete' })).toBe(false);
  });

  it('组合输入、长按、改键录制与终端优先时让路，稍后处理只分发一次', async () => {
    render(<Harness />);
    const listener = vi.fn(() => true);
    const stop = subscribeDesktopShortcutCommand(listener, { priority: 'fallback' });
    try {
      key('KeyE', { repeat: true });
      key('KeyE', { isComposing: true });
      document.body.dataset.appShortcutRecording = '1';
      key('KeyE');
      delete document.body.dataset.appShortcutRecording;
      const input = screen.getByRole('textbox');
      input.focus();
      fireKey(input, { code: 'KeyE', ctrlKey: true });
      expect(action).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
      act(() => setTerminalPreferCtrlShortcuts(false));
      fireKey(input, { code: 'KeyE', ctrlKey: true });
      expect(action).toHaveBeenCalledOnce();
      key('KeyH', { shiftKey: true });
      expect(listener).toHaveBeenCalledExactlyOnceWith({ type: 'snooze-task' });
      await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    } finally {
      stop();
    }
  });
});
