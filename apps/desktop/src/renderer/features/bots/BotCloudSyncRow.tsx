import { useRef, useState } from 'react';
import { Cloud, CloudOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type { CompanionCloudFailureCode, CompanionLocalOnly } from '../../../shared/companionCloud';
import { companionCloudApi, refreshCompanionCloud } from './companionCloudStore';

const FAILURE_KEYS: Partial<Record<CompanionCloudFailureCode, string>> = {
  HOME_CONFLICT: 'bots.cloud.sync.notHere',
  OFFLINE: 'bots.cloud.sync.offline',
  BUSY: 'bots.cloud.sync.busy',
  NOT_ENABLED: 'bots.cloud.sync.unavailable',
};

type Pending = 'off' | 'on' | null;

export function BotCloudSyncRow({ bot, localOnly }: { bot: { id: string; name: string }; localOnly: CompanionLocalOnly | undefined }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const off = !!localOnly;

  const run = async (enabled: boolean) => {
    const api = companionCloudApi();
    if (!api || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const owner = getDataOwnerGeneration();
    try {
      const result = await api.setCompanionCloudSync(bot.id, enabled);
      if (!isDataOwnerGenerationCurrent(owner)) return;
      if (!result.ok) setError(t(FAILURE_KEYS[result.code] ?? 'bots.cloud.sync.failed', { name: bot.name }));
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) setError(t('bots.cloud.sync.failed', { name: bot.name }));
    } finally {
      inFlight.current = false;
      setBusy(false);
      setPending(null);
      refreshCompanionCloud();
    }
  };

  const hint = off ? t('bots.cloud.sync.offHint') : t('bots.cloud.sync.onHint');
  const Icon = off ? CloudOff : Cloud;

  return (
    <div className="flex min-h-12 w-full items-start gap-3 px-4 py-3 text-left">
      <Icon size={18} className="mt-px shrink-0 text-[var(--text-secondary)]" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-14 leading-[1.43] text-[var(--text-primary)]">{t('bots.cloud.sync.label')}</span>
        <span className="mt-0.5 text-12 leading-[1.5] text-[var(--text-primary)] [overflow-wrap:anywhere]">{hint}</span>
        {error ? <p role="alert" className="mt-1 text-12 leading-[1.5] text-[var(--text-danger)]">{error}</p> : null}
      </div>
      <Switch
        aria-label={t('bots.cloud.sync.label')}
        data-testid="bot-cloud-sync-switch"
        className="mt-0.5"
        checked={!off}
        disabled={busy}
        onCheckedChange={(checked) => { setError(null); setPending(checked ? 'on' : 'off'); }}
      />
      <ConfirmDialog
        open={pending === 'off'}
        onOpenChange={(open) => { if (!open && !inFlight.current) setPending(null); }}
        title={t('bots.cloud.sync.offTitle', { name: bot.name })}
        description={t('bots.cloud.sync.offDescription', { name: bot.name })}
        confirmText={t('bots.cloud.sync.offConfirm')}
        cancelText={t('bots.cancel')}
        loading={busy}
        onConfirm={() => void run(false)}
      />
      <ConfirmDialog
        open={pending === 'on'}
        onOpenChange={(open) => { if (!open && !inFlight.current) setPending(null); }}
        title={t('bots.cloud.sync.onTitle', { name: bot.name })}
        description={t('bots.cloud.sync.onDescription', { name: bot.name })}
        confirmText={t('bots.cloud.sync.onConfirm')}
        cancelText={t('bots.cancel')}
        loading={busy}
        onConfirm={() => void run(true)}
      />
    </div>
  );
}
