import { useCallback, useEffect } from 'react';
import { useTaskListModeSwitch } from '@/features/cc-agent/sidebar/TaskInboxIntro';
import { dispatchDesktopShortcutCommand, subscribeDesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { useAppShortcut } from './useAppShortcut';

const options = { yieldToTerminal: true };

export function useInboxShortcuts(expandSidebar: () => boolean | void) {
  const { mode, switchMode } = useTaskListModeSwitch();
  const toggle = useCallback(() => {
    expandSidebar();
    switchMode(mode === 'inbox' ? 'tasks' : 'inbox');
    return true;
  }, [expandSidebar, mode, switchMode]);

  useAppShortcut('toggle-inbox', toggle, options);
  useAppShortcut('search-tasks', () => {
    const expanded = expandSidebar();
    if (!expanded && dispatchDesktopShortcutCommand({ type: 'search-tasks' })) return true;
    window.setTimeout(() => {
      dispatchDesktopShortcutCommand({ type: 'search-tasks' });
    }, 0);
    return true;
  }, options);
  useAppShortcut('session-next-attention', () =>
    dispatchDesktopShortcutCommand({ type: 'session-next-attention' }), options);
  useAppShortcut('archive-or-complete-task', () =>
    dispatchDesktopShortcutCommand({ type: 'archive-or-complete-task' }), options);
  useAppShortcut('snooze-task', () => dispatchDesktopShortcutCommand({ type: 'snooze-task' }), options);
  useAppShortcut('edit-task-tags', () =>
    dispatchDesktopShortcutCommand({ type: 'edit-task-tags' }), options);
  useAppShortcut('delete-task', () => dispatchDesktopShortcutCommand({ type: 'delete-task' }), options);
  useAppShortcut('rename-task', () => dispatchDesktopShortcutCommand({ type: 'rename-task' }), options);
  useAppShortcut('toggle-task-mute', () =>
    dispatchDesktopShortcutCommand({ type: 'toggle-task-mute' }), options);
  useAppShortcut('open-task-new-window', () =>
    dispatchDesktopShortcutCommand({ type: 'open-task-new-window' }), options);
  useAppShortcut('open-model-picker', () =>
    dispatchDesktopShortcutCommand({ type: 'open-model-picker' }), options);
  useEffect(() => subscribeDesktopShortcutCommand(command =>
    command.type === 'toggle-inbox' && toggle()), [toggle]);
}
