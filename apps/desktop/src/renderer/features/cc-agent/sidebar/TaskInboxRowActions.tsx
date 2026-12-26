import { useState } from 'react';
import { Check, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isHandledCompletedTask } from '@cindy/maker-shared/live-task-priority';
import { isOfflineArchiveIntent } from '@cindy/maker-shared/offline-inbox-intent';
import { isSharedTaskPeer } from '@cindy/device-link';
import { Tip } from '@/components/ui/tooltip';
import { useOfflineInboxIntent } from '@/features/device-link/offlineInboxIntentsStore';
import type { Session } from '@/lib/ccAgent.types';
import { isEmptyDraftSession } from '../lib/sessionDisplayTitle';
import { isRemoteSessionWriteBlocked } from '../lib/remoteSessionWriteGuard';
import { SessionSnoozeAction, useSessionSnooze } from './SessionSnoozeAction';
import type { TaskInboxProps } from './TaskInbox';

interface Props {
  session: Session;
  onAction: (id: string, action: 'complete' | 'unarchive') => ReturnType<TaskInboxProps['onAction']>;
}

export function TaskInboxRowActions({ session, onAction }: Props) {
  const { t } = useTranslation();
  const snooze = useSessionSnooze(session);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const intent = useOfflineInboxIntent(session.deviceLinkDeviceId, session.id);
  const archived = session.status === 'archived' || isHandledCompletedTask(session);
  if (isSharedTaskPeer(session.deviceLinkDeviceId ?? '')) return null;
  if (archived && isRemoteSessionWriteBlocked(session) && !isOfflineArchiveIntent(intent)) return null;
  const label = t(archived ? 'ccAgent.sidebar.inbox.restore' : 'ccAgent.sidebar.inbox.complete');
  const Icon = archived ? Undo2 : Check;
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {!archived && (
        <SessionSnoozeAction session={session} action={snooze} isActive={false}
          buttonClassName="size-6 focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          onOpenChange={setMenuOpen} />
      )}
      {(archived || !isEmptyDraftSession(session)) && (
        <Tip text={label}>
          <button
            type="button"
            aria-label={label}
            disabled={pending || menuOpen || snooze.saving}
            data-inbox-complete={archived ? undefined : true}
            className="grid size-6 place-items-center rounded-full text-sidebar-action-icon hover:bg-sidebar-item-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-40"
            onClick={async () => {
              setPending(true);
              try {
                await onAction(session.id, archived ? 'unarchive' : 'complete');
              } finally {
                setPending(false);
              }
            }}
          >
            <Icon size={15} aria-hidden />
          </button>
        </Tip>
      )}
    </div>
  );
}
