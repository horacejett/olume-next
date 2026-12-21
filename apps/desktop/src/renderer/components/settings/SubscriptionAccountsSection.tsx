import { useCallback, useState, useSyncExternalStore } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { supportsSubscriptionFastPolicy, type ProviderView } from '@cindy/model-providers';
import { getDataOwnerGeneration, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useProviderAccountPools } from '@/features/model-groups/providerAccountPools';
import { cn } from '@/lib/utils';

export function SubscriptionAccountsSection({ provider }: { provider: ProviderView }) {
  if (!window.electronAPI?.subscriptionAccounts || provider.source === 'organization' || provider.id === 'xd'
    || provider.removed || !supportsSubscriptionFastPolicy(provider)) return null;
  return <SubscriptionAccounts key={provider.id} providerId={provider.id} />;
}

function SubscriptionAccounts({ providerId }: { providerId: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const [settled, setSettled] = useState<typeof owner | null>(null);
  const onReadSettled = useCallback(() => setSettled(owner), [owner]);
  const pool = useProviderAccountPools([providerId], refresh, true, undefined, onReadSettled).get(providerId);
  const accounts = pool?.accounts ?? [];
  const pending = settled !== owner;
  const title = t('subscriptionAccounts.title');
  return (
    <section
      className={cn('border-t border-[var(--border-default)] px-5 [container-type:inline-size]', expanded ? 'py-5' : 'py-3.5')}
      data-testid="subscription-accounts"
      aria-label={title}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-16 font-medium text-[var(--text-primary)]">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="-ml-1.5 flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)]"
          >
            <ChevronRight size={14} aria-hidden className={cn('shrink-0 text-[var(--text-tertiary)] transition-transform motion-reduce:transition-none', expanded && 'rotate-90')} />
            {title}
            {accounts.length > 0 && (
              <span className="ml-1 text-12 font-normal tabular-nums text-[var(--text-tertiary)]">{accounts.length}</span>
            )}
          </button>
        </h3>
        <button
          type="button"
          aria-label={t('settings.devices.refresh')}
          disabled={pending}
          onClick={() => { setSettled(null); setRefresh(value => value + 1); }}
          className="grid size-8 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)]"
        >
          <RefreshCw aria-hidden size={14} className={cn(pending && 'animate-spin motion-reduce:animate-none')} />
        </button>
      </div>
      {expanded && (
        <div aria-live="polite" aria-busy={pending} className="mt-2 space-y-2 text-13 text-[var(--text-secondary)]">
          {accounts.map(account => (
            <div key={account.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 [overflow-wrap:anywhere] text-[var(--text-primary)]">
                {account.label || account.identity || (account.id === 'default' ? t('subscriptionAccounts.defaultTag') : title)}
              </span>
              <span>{account.paused ? t('providerGroup.member.status.paused')
                : t('subscriptionAccounts.' + (account.status === 'signed-out' ? 'signedOut' : account.status))}</span>
            </div>
          ))}
          {!pending && accounts.length === 0 && t('subscriptionAccounts.unavailable')}
        </div>
      )}
    </section>
  );
}
