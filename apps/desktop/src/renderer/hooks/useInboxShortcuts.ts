import { useCallback, useEffect } from 'react';
import { useTaskListModeSwitch } from '@/features/cc-agent/sidebar/TaskInboxIntro';
import { dispatchDesktopShortcutCommand, subscribeDesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { useAppShortcut } from './useAppShortcut';

const options = { yieldToTerminal: true };

export function useInboxShortcuts(expandSidebar: () => void) {
  const { mode, switchMode } = useTaskListModeSwitch();
  const toggle = useCallback(() => {
    expandSidebar();
    switchMode(mode === 'inbox' ? 'tasks' : 'inbox');
    return true;
  }, [expandSidebar, mode, switchMode]);

  useAppShortcut('toggle-inbox', toggle, options);
  useAppShortcut('session-next-attention', () =>
    dispatchDesktopShortcutCommand({ type: 'session-next-attention' }), options);
  useAppShortcut('archive-or-complete-task', () =>
    dispatchDesktopShortcutCommand({ type: 'archive-or-complete-task' }), options);
  useAppShortcut('snooze-task', () => dispatchDesktopShortcutCommand({ type: 'snooze-task' }), options);
  useEffect(() => subscribeDesktopShortcutCommand(command =>
    command.type === 'toggle-inbox' && toggle()), [toggle]);
}
