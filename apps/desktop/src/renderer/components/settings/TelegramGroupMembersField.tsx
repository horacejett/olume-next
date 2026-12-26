// Adapted from v0.1.206 ImChatSettingsSection.ChatMembersField, Apache-2.0, XD Inc.
// Telegram stores access in the transport. Changing it never changes activation.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { TelegramGroupApproval, TelegramGroupMemberPatch } from '../../../shared/botImConnection';

const K = 'settings.telegramBot.groups';

export function TelegramGroupMembersField({
  chatId, name, approval, onSave, onReload,
}: {
  chatId: string;
  name: string;
  approval: TelegramGroupApproval;
  onSave: (patch: TelegramGroupMemberPatch) => Promise<TelegramGroupApproval>;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const [confirmed, setConfirmed] = useState(approval);
  const [request, setRequest] = useState<'idle' | 'saving' | 'failed'>('idle');
  const save = async (members: boolean) => {
    if (request !== 'idle') return;
    setRequest('saving');
    try {
      const result = await onSave({ chatId, members, revision: confirmed.revision });
      setConfirmed(result);
      setRequest('idle');
    } catch {
      setRequest('failed');
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-2 py-0.5">
        <Checkbox
          className="mt-0.5"
          aria-label={`${name} · ${t(`${K}.members.label`)}`}
          checked={confirmed.status === 'approved'}
          disabled={request !== 'idle'}
          onChange={(event) => void save(event.currentTarget.checked)}
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-13 leading-[1.5] text-[var(--text-primary)]">{t(`${K}.members.label`)}</span>
          <span className="text-12 leading-[1.5] text-[var(--text-secondary)]">{t(`${K}.members.hint`)}</span>
        </span>
      </label>
      {request === 'failed' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 pl-6 text-12 text-[var(--text-secondary)]">
          {t(`${K}.members.failed`)}
          <Button variant="secondary" size="sm" compact type="button" onClick={onReload}>
            {t(`${K}.error.retry`)}
          </Button>
        </div>
      ) : confirmed.status === 'pending' ? (
        <div className="flex flex-wrap items-center gap-2 pl-6 text-12 text-[var(--text-secondary)]">
          <span>{t(`${K}.members.pending`)}</span>
          <Button variant="secondary" size="sm" compact type="button" disabled={request === 'saving'} onClick={() => void save(false)}>
            {t(`${K}.members.deny`)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
