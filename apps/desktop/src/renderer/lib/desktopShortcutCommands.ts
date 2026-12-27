export type DesktopShortcutCommand =
  | { type: 'open-command-palette'; mode: 'all' | 'commands' }
  | { type: 'open-shortcut-cheatsheet' }
  | { type: 'search-tasks'; afterExpand?: true }
  | { type: 'toggle-inbox' }
  | { type: 'session-next-attention' }
  | { type: 'archive-or-complete-task' }
  | { type: 'snooze-task' }
  | { type: 'edit-task-tags' }
  | { type: 'delete-task' }
  | { type: 'rename-task' }
  | { type: 'toggle-task-mute' }
  | { type: 'open-task-new-window' }
  | { type: 'copy-session-link' }
  | { type: 'open-model-picker' }
  | { type: 'open-file-browser' }
  | { type: 'switch-split-pane' }
  | { type: 'reveal-project'; projectKey: string };

type CommandHandler = (command: DesktopShortcutCommand) => boolean | void;

export type DesktopShortcutCommandPriority = 'primary' | 'normal' | 'fallback';

interface CommandSubscription {
  handler: CommandHandler;
  priority: DesktopShortcutCommandPriority;
}

const PRIORITY_RANK: Record<DesktopShortcutCommandPriority, number> = {
  primary: 0,
  normal: 1,
  fallback: 2,
};

const commandHandlers = new Set<CommandSubscription>();

export function subscribeDesktopShortcutCommand(
  handler: CommandHandler,
  options?: { priority?: DesktopShortcutCommandPriority },
): () => void {
  const entry: CommandSubscription = {
    handler,
    priority: options?.priority ?? 'normal',
  };
  commandHandlers.add(entry);
  return () => {
    commandHandlers.delete(entry);
  };
}

export function dispatchDesktopShortcutCommand(command: DesktopShortcutCommand): boolean {
  const ordered = [...commandHandlers]
    .reverse()
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  for (const { handler } of ordered) {
    try {
      if (handler(command) === true) return true;
    } catch {
      // 已匹配的任务动作可能已经发出，异常时不再转给备用处理器。
      return false;
    }
  }
  return false;
}
