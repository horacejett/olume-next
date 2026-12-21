import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';

export interface InboxTaskCommand {
  session: Session;
  action: 'complete' | 'archive' | 'unarchive';
}

type Listener = (command: InboxTaskCommand) => boolean;

// 每个窗口只有一个活动侧栏。新侧栏接管后，旧实例的卸载不能清空新订阅。
let current: Listener | undefined;

export function subscribeInboxTaskCommand(listener: Listener): () => void {
  const owner = getDataOwnerGeneration();
  const receive: Listener = command => isDataOwnerGenerationCurrent(owner) && listener(command);
  current = receive;
  return () => {
    if (current === receive) current = undefined;
  };
}

export function hasInboxTaskCommandSubscriber(): boolean {
  return current !== undefined;
}

export function dispatchInboxTaskCommand(command: InboxTaskCommand): boolean {
  return current?.(command) === true;
}
