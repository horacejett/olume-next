// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { dispatchDesktopShortcutCommand, subscribeDesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { SessionContentHeader } from '../SessionContentHeader';
import {
  dispatchInboxTaskCommand,
  hasInboxTaskCommandSubscriber,
  subscribeInboxTaskCommand,
} from '../lib/inboxTaskCommands';

const state = vi.hoisted(() => ({
  mode: 'inbox',
  local: [] as Session[],
  remote: [] as Session[],
  origin: vi.fn(),
  working: false,
  fallback: vi.fn(),
  snooze: vi.fn(),
  mute: vi.fn(),
  warn: vi.fn(),
  share: vi.fn(),
  confirm: vi.fn(),
  runSessionAction: vi.fn(),
  preflight: vi.fn(),
  openSessionInNewWindow: vi.fn(),
}));
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key.split('.').at(-1), i18n: { language: 'en' } }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ dataOwnerId: 'test' }) }));
vi.mock('@/lib/toast', () => ({ toast: { warning: state.warn, error: vi.fn(), info: vi.fn() } }));
vi.mock('../sidebar/sessionNotificationMute', () => ({ setSessionNotificationsMuted: state.mute }));
vi.mock('@/lib/worktreeRemovalWarning', () => ({
  prefetchDirtyWorktreeForRemoval: vi.fn(),
  resolveWorktreeRemovalPreflight: state.preflight,
}));
vi.mock('@/lib/recentWorkdirsStore', () => ({ recentWorkdirsStore: {} }));
vi.mock('@/lib/sessionService', () => ({ patchMeta: state.snooze }));
vi.mock('@/hooks/useCCSessions', () => ({ useCCSessions: () => ({ sessions: state.local }) }));
vi.mock('@/hooks/useTaskListMode', () => ({ useTaskListMode: () => ({ mode: state.mode }) }));
vi.mock('@/hooks/useSessionRunningStatus', () => ({
  useSessionRunningStatus: () => ({ runningSessionIds: new Set() }),
}));
vi.mock('@/hooks/useAppShortcut', () => ({
  useAppShortcut: vi.fn(),
  useAppShortcutDisplay: (id: string) => id === 'snooze-task' ? 'Alt+S' : 'Alt+D',
}));
vi.mock('../hooks/useHiddenProjects', () => ({ useHiddenProjects: () => ({ hiddenProjectKeys: new Set() }) }));
vi.mock('@/hooks/useProjectPickerOptions', () => ({ useProjectPickerOptions: () => [] }));
vi.mock('@/features/scheduler/lib/scheduleSessionBinding', () => ({ useSessionBoundSchedules: () => [] }));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  useRemoteProjectSessions: () => state.remote,
  getSessionDeviceId: state.origin,
  remoteProjectsStore: { getDeviceName: () => undefined },
  isRemoteDeviceMarkedDisconnected: () => false,
}));
vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({ useDeviceLinkDeviceList: () => [] }));
vi.mock('@/features/bots/BotTaskOwnerChip', () => ({ BotTaskOwnerChip: () => null }));
vi.mock('@/features/task-tags/TaskTags', () => ({ TaskTagMenuSection: () => null }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => ({ confirm: state.confirm }) }));
vi.mock('@/components/layout/windowDrag', () => ({ WINDOW_NO_DRAG_STYLE: {}, useManualWindowDrag: () => ({}) }));
vi.mock('../hooks/useTaskInboxAction', () => ({ useTaskInboxAction: () => state.fallback }));
vi.mock('../hooks/useSessionLifecycleActions', () => ({
  useSessionLifecycleActions: () => ({ runSessionAction: state.runSessionAction }),
}));
vi.mock('../hooks/useAutomationScheduleSessionIndex', () => ({ usePublishedAutomationScheduleSessionIndex: () => new Map() }));
vi.mock('../sidebar/useInboxWorkingTask', () => ({ useInboxWorkingTask: () => state.working }));
vi.mock('../GitContextBadge', () => ({ GitContextBadge: () => null }));
vi.mock('../OrcaRemoteLeadBadge', () => ({ OrcaRemoteLeadBadge: () => null }));
vi.mock('../TaskMigrationStatus', () => ({ TaskMigrationStatus: () => null }));
vi.mock('../sidebar/RemoteProjectIcon', () => ({ RemoteProjectIcon: () => null }));
vi.mock('../sidebar/TaskMoveSubmenu', () => ({ TaskMoveSubmenu: () => null }));
vi.mock('../sidebar/SessionShareExportDialog', () => ({ SessionShareExportDialog: () => null }));

const task = { id: 'same', title: 'Local', status: 'active', _count: { messages: 1 } } as Session;
const remote = { ...task, title: 'Remote', deviceLinkDeviceId: 'studio' };
const stops: Array<() => void> = [];
function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'moreActions' }), { key: 'Enter' });
}
function header(session = task, options: { readOnly?: boolean; remoteSyncing?: boolean; remoteSessionUnavailable?: boolean } = {}) {
  return <MemoryRouter><SessionContentHeader session={session} {...options} /></MemoryRouter>;
}
function shortcut(type: Exclude<Parameters<typeof dispatchDesktopShortcutCommand>[0]['type'], 'open-command-palette' | 'reveal-project'>) {
  let result = false;
  act(() => { result = dispatchDesktopShortcutCommand({ type }); });
  return result;
}
beforeEach(() => {
  vi.resetAllMocks();
  state.mode = 'inbox';
  state.working = false;
  state.local = [];
  state.remote = [];
  state.share.mockResolvedValue({ available: false, detail: null });
  state.snooze.mockImplementation(async (_id, patch) => patch);
  window.history.replaceState(null, '', '#/cc-agent/same');
  setDataOwnerGeneration('test');
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    maker: { openSessionInNewWindow: state.openSessionInNewWindow },
    sharedTask: { host: state.share }, deviceLink: { invoke: state.share },
  } });
});
afterEach(() => {
  cleanup();
  stops.splice(0).forEach(stop => stop());
  setDataOwnerGeneration(null);
});

describe('会话顶部收件箱动作', () => {
  it('本机活动任务允许切换静音，其他设备、只读、已归档或换号后不写入', async () => {
    state.mute.mockResolvedValue(undefined);
    const view = render(header());
    expect(shortcut('toggle-task-mute')).toBe(true);
    expect(state.mute).toHaveBeenCalledExactlyOnceWith(task, true);
    await act(async () => {});
    view.rerender(header({ ...task, notificationsMuted: true }));
    expect(shortcut('toggle-task-mute')).toBe(true);
    expect(state.mute).toHaveBeenLastCalledWith(expect.objectContaining({ id: task.id }), false);
    await act(async () => {});
    view.rerender(header(task, { readOnly: true }));
    expect(shortcut('toggle-task-mute')).toBe(false);
    view.rerender(header({ ...task, status: 'archived' }));
    expect(shortcut('toggle-task-mute')).toBe(false);
    view.rerender(header(remote));
    expect(shortcut('toggle-task-mute')).toBe(false);
    view.rerender(header());
    act(() => setDataOwnerGeneration('other'));
    expect(shortcut('toggle-task-mute')).toBe(false);
    expect(state.mute).toHaveBeenCalledTimes(2);
  });

  it('本机及两台设备有同名任务时只提交到已打开设备，侧栏拒绝时不改用独立窗口路径', async () => {
    const receive = vi.fn(() => false);
    stops.push(subscribeInboxTaskCommand(receive));
    state.local = [task];
    state.remote = [remote, { ...remote, deviceLinkDeviceId: 'other', title: 'Wrong' }];
    state.origin.mockReturnValue('studio');
    window.history.replaceState(null, '', '#/cc-agent/same?device=studio');
    render(header(remote));
    expect(screen.getByText('Remote')).toBeTruthy();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'complete' }));
    expect(receive).toHaveBeenCalledExactlyOnceWith({ session: remote, action: 'complete' });
    expect(state.warn).toHaveBeenCalledWith('sessionUnavailable');
    expect(shortcut('archive-or-complete-task')).toBe(false);
    expect(receive).toHaveBeenCalledTimes(2);
    expect(state.fallback).not.toHaveBeenCalled();
  });

  it('工作树完成后顶部菜单只提供恢复，不再响应完成快捷键', async () => {
    const session: Session = {
      ...task, worktreePath: '/repo/task', lastTurnInboxPolicy: 'silent', inboxHandledAt: '2026-12-24T08:00:00Z',
    };
    render(header(session));
    expect(shortcut('archive-or-complete-task')).toBe(false);
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'unarchive' }));
    expect(state.fallback).toHaveBeenCalledExactlyOnceWith(session.id, 'unarchive', session);
  });

  it('无侧栏时完成、归档和恢复都使用当前任务，主窗口优先消费快捷键', async () => {
    const view = render(header());
    const primary = vi.fn(() => true);
    const stop = subscribeDesktopShortcutCommand(primary, { priority: 'primary' });
    stops.push(stop);
    expect(shortcut('archive-or-complete-task')).toBe(true);
    expect(state.fallback).not.toHaveBeenCalled();
    stop();
    expect(shortcut('archive-or-complete-task')).toBe(true);
    expect(state.fallback).toHaveBeenLastCalledWith('same', 'complete', task);
    state.mode = 'tasks';
    view.rerender(header());
    expect(shortcut('archive-or-complete-task')).toBe(true);
    expect(state.fallback).toHaveBeenLastCalledWith('same', 'archive', task);
    const archived = { ...task, status: 'archived' } as Session;
    view.rerender(header(archived));
    expect(shortcut('archive-or-complete-task')).toBe(false);
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'unarchive' }));
    expect(state.fallback).toHaveBeenLastCalledWith('same', 'unarchive', archived);
  });

  it('键盘打开稍后处理并向选中设备提交，切换账号关闭旧弹窗', async () => {
    state.origin.mockReturnValue('studio');
    render(header(remote));
    expect(shortcut('snooze-task')).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: /indefinite/ }));
    expect(state.snooze).toHaveBeenCalledExactlyOnceWith('same', { snoozedUntil: '9999-12-31T23:59:59.999Z' },
      { kind: 'device-link', deviceId: 'studio' });
    await waitFor(() => expect(state.snooze).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(shortcut('snooze-task')).toBe(true);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    act(() => setDataOwnerGeneration('next'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(shortcut('archive-or-complete-task')).toBe(false);
    expect(shortcut('snooze-task')).toBe(false);
  });

  it('只读和共享来宾无法经任务菜单或快捷键修改任务', async () => {
    const view = render(header(task, { readOnly: true }));
    expect(screen.queryByRole('button', { name: 'moreActions' })).toBeNull();
    expect(shortcut('rename-task')).toBe(false);
    expect(shortcut('toggle-task-mute')).toBe(false);
    expect(shortcut('delete-task')).toBe(false);
    view.rerender(header({ ...task, deviceLinkDeviceId: sharedTaskHostPeer('share', 'host') }));
    openMenu();
    await screen.findByRole('menu');
    for (const name of ['pin', 'rename', 'delete']) {
      expect(screen.queryByRole('menuitem', { name })).toBeNull();
    }
    expect(shortcut('rename-task')).toBe(false);
    expect(shortcut('delete-task')).toBe(false);
    expect(state.runSessionAction).not.toHaveBeenCalled();
  });

  it('新窗、改名和删除快捷键复用当前任务的菜单入口，编辑中不接管删除', async () => {
    render(header());
    expect(shortcut('open-task-new-window')).toBe(true);
    expect(state.openSessionInNewWindow).toHaveBeenCalledExactlyOnceWith(task.id, undefined);
    expect(shortcut('rename-task')).toBe(true);
    expect((await screen.findByRole('textbox') as HTMLInputElement).value).toBe(task.title);
    expect(shortcut('delete-task')).toBe(false);
    expect(state.preflight).not.toHaveBeenCalled();
  });

  it('删除按键仍需确认，切换账户后旧确认不能删除新会话', async () => {
    render(header());
    state.preflight.mockResolvedValue('dirty');
    state.confirm.mockResolvedValueOnce(false);
    expect(shortcut('delete-task')).toBe(true);
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(state.runSessionAction).not.toHaveBeenCalled();
    state.confirm.mockImplementationOnce(async () => {
      setDataOwnerGeneration('next');
      return true;
    });
    await act(async () => { dispatchDesktopShortcutCommand({ type: 'delete-task' }); });
    expect(state.confirm).toHaveBeenCalledTimes(2);
    expect(state.runSessionAction).not.toHaveBeenCalled();
    expect(shortcut('delete-task')).toBe(false);
  });

  it('本人确认后仅删除选中的任务', async () => {
    render(header());
    state.confirm.mockResolvedValue(true);
    expect(shortcut('delete-task')).toBe(true);
    await waitFor(() => expect(state.runSessionAction).toHaveBeenCalledExactlyOnceWith(
      task.id, 'delete', expect.objectContaining({ activeSessionId: task.id }),
    ));
  });

  it.each(['read-only', 'syncing', 'working', 'guest', 'draft', 'stale-route', 'wrong-device'])(
    '禁用状态不会提交 %s', kind => {
      state.working = kind === 'working';
      const session = kind === 'guest'
        ? { ...task, deviceLinkDeviceId: sharedTaskHostPeer('share', 'host') }
        : kind === 'draft' ? { ...task, title: 'New Maker', _count: { messages: 0 } } as Session : task;
      render(header(session, { readOnly: kind === 'read-only', remoteSyncing: kind === 'syncing' }));
      if (kind === 'stale-route') window.history.replaceState(null, '', '#/cc-agent/other');
      if (kind === 'wrong-device') window.history.replaceState(null, '', '#/cc-agent/same?device=other');
      if (kind !== 'working' && kind !== 'draft') {
        expect(shortcut('edit-task-tags')).toBe(false);
        expect(shortcut('delete-task')).toBe(false);
        expect(shortcut('rename-task')).toBe(false);
        expect(shortcut('open-task-new-window')).toBe(false);
        expect(state.preflight).not.toHaveBeenCalled();
      }
      expect(shortcut('archive-or-complete-task')).toBe(false);
      expect(shortcut('snooze-task')).toBe(false);
      expect(state.fallback).not.toHaveBeenCalled();
      expect(state.snooze).not.toHaveBeenCalled();
    },
  );

  it('主窗口旧订阅的卸载不覆盖新订阅，切换账号后拒绝跨账号回调', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const stale = subscribeInboxTaskCommand(first);
    const stop = subscribeInboxTaskCommand(second);
    stops.push(stop);
    stale();
    expect(hasInboxTaskCommandSubscriber()).toBe(true);
    expect(dispatchInboxTaskCommand({ session: task, action: 'archive' })).toBe(true);
    setDataOwnerGeneration('new');
    expect(dispatchInboxTaskCommand({ session: task, action: 'archive' })).toBe(false);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });
});
