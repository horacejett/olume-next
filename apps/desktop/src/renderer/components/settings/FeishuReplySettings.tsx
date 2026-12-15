import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Switch } from '@/components/ui/switch';
import {
  botImConnectionApi,
  botImConnectionFeishuReplySupported,
  setBotImConnectionFeishuReplySetting,
  useBotImConnections,
} from '@/features/bots/botImConnectionClient';
import { toast } from '@/lib/toast';
import { PERSONAL_FEISHU_CONNECTION_ID, type FeishuReplySetting } from '../../../shared/botImConnection';

type ReplyRowsProps = Pick<ReturnType<typeof useBotImConnections>, 'payload' | 'apply'> & {
  id: string;
};

export function FeishuReplyRows({ id, payload, apply }: ReplyRowsProps) {
  const { t } = useTranslation();
  const api = botImConnectionApi();
  const [pending, setPending] = useState<{ setting: FeishuReplySetting; enabled: boolean } | null>(null);
  const personal = id === PERSONAL_FEISHU_CONNECTION_ID;
  const connection = payload?.connections.find((item) => item.id === id && item.channel === 'feishu');
  const reply = personal ? payload?.personalFeishuReply : connection?.feishuReply;
  const save = (setting: FeishuReplySetting, enabled: boolean) => {
    setPending({ setting, enabled });
    void setBotImConnectionFeishuReplySetting(api, { id, setting, enabled })
      .then(apply)
      .catch(() => toast.error(t('bots.channels.feishuReply.saveFailed')))
      .finally(() => setPending(null));
  };
  if (!botImConnectionFeishuReplySupported(api)) return null;
  const row = (setting: FeishuReplySetting, title: string, hint: string) => (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-13 font-medium text-[var(--text-primary)]">{title}</p>
        <p className="mt-1 text-12 leading-[1.5] text-[var(--text-secondary)]">{hint}</p>
      </div>
      <Switch
        aria-label={title}
        checked={pending?.setting === setting ? pending.enabled : reply?.[setting] !== false}
        disabled={pending !== null || !payload || (!personal && !connection)}
        onCheckedChange={(enabled) => save(setting, enabled)}
      />
    </div>
  );
  return (
    <div className={personal ? 'flex flex-col gap-3' : 'mt-3 flex flex-col gap-3 border-t border-[var(--border-default)] pt-3'}>
      {row('reactions', t('bots.channels.feishuReply.reactions'), t('bots.channels.feishuReply.reactionsHint'))}
      {row('progressCard', t('bots.channels.feishuReply.progressCard'), t('bots.channels.feishuReply.progressCardHint'))}
    </div>
  );
}

export function PersonalFeishuReplySection() {
  const { payload, apply } = useBotImConnections();
  return <FeishuReplyRows id={PERSONAL_FEISHU_CONNECTION_ID} payload={payload} apply={apply} />;
}
