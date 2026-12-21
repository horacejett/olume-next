import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronRight, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { supportsSubscriptionFastPolicy, type ProviderView } from '@cindy/model-providers';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useProviderAccountPools } from '@/features/model-groups/providerAccountPools';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { isSubscriptionProvider, type SubscriptionAccountView, type SubscriptionSettingsWrite } from '../../../shared/subscriptionAccounts';
import { SettingsTextInput } from './SettingsTextInput';
import { SortableSettingsRows } from './SortableSettingsRows';

function SubscriptionAccountNameInput({
  initialName,
  onChange,
}: {
  initialName: string;
  onChange: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initialName);
  return (
    <SettingsTextInput
      aria-label={t('settings.providers.pill.rename')}
      value={name}
      maxLength={64}
      autoFocus
      onChange={(value) => {
        setName(value);
        onChange(value);
      }}
    />
  );
}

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
  const { confirm } = useConfirmDialog();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const busy = pending || saving;
  const editable = (isSubscriptionProvider(providerId) || pool?.localLegacy) && Boolean(owner.dataOwnerId);
  const run = async (command: SubscriptionSettingsWrite) => {
    if (busy || inFlight.current || !owner.dataOwnerId || !isDataOwnerGenerationCurrent(owner)) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await window.electronAPI.subscriptionAccounts!.command({
        ...command, dataOwnerId: owner.dataOwnerId, ownerGeneration: owner.generation,
      });
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t('subscriptionAccounts.saveFailed'));
    } finally {
      inFlight.current = false;
      setSaving(false);
      if (isDataOwnerGenerationCurrent(owner)) setRefresh(value => value + 1);
    }
  };
  const renameAccount = async (account: SubscriptionAccountView, currentName: string) => {
    if (busy || inFlight.current) return;
    let nextName = account.label ?? currentName;
    if (
      !(await confirm({
        title: t('settings.providers.pill.rename'),
        content: (
          <SubscriptionAccountNameInput
            initialName={nextName}
            onChange={(next) => {
              nextName = next;
            }}
          />
        ),
        confirmText: t('settings.providers.custom.save'),
        cancelText: t('settings.providers.custom.cancel'),
      }))
    )
      return;
    const trimmed = nextName.trim();
    if (!trimmed) {
      if (account.label) {
        await run({ action: 'configure', providerId, accountId: account.id, label: null });
      }
      return;
    }
    await run({ action: 'configure', providerId, accountId: account.id, label: trimmed });
  };
  const removeEmpty = async (id: string, name: string) => {
    if (busy || !await confirm({
      title: t('subscriptionAccounts.deleteEmpty', { name }),
      confirmText: t('settings.providers.custom.deleteConfirm.confirm'),
      cancelText: t('settings.providers.custom.cancel'),
      confirmVariant: 'destructive',
    })) return;
    await run({ action: 'remove-provider', providerId: id });
  };
  const nameOf = (account: SubscriptionAccountView) =>
    account.label || account.identity || (account.id === 'default' ? t('subscriptionAccounts.defaultTag') : title);
  const buttonClass = 'grid size-8 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)]';
  const renderAccount = (account: SubscriptionAccountView, _index: number, handle?: ReactNode) => (
    <div key={account.id} className="flex items-center gap-2">
      {handle}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[var(--text-primary)]">
        {nameOf(account)}
        {account.label && account.identity && account.identity !== account.label && (
          <div className="text-12 text-[var(--text-secondary)]">{account.identity}</div>
        )}
      </div>
      <span>{account.paused ? t('providerGroup.member.status.paused')
        : t('subscriptionAccounts.' + (account.status === 'signed-out' ? 'signedOut' : account.status))}</span>
      {editable && (
        <button type="button" className={buttonClass} disabled={busy}
          aria-label={t('subscriptionAccounts.rename', { name: nameOf(account) })}
          onClick={() => void renameAccount(account, nameOf(account))}>
          <Pencil aria-hidden size={14} />
        </button>
      )}
    </div>
  );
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
          disabled={busy}
          onClick={() => { setSettled(null); setRefresh(value => value + 1); }}
          className="grid size-8 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)]"
        >
          <RefreshCw aria-hidden size={14} className={cn(pending && 'animate-spin motion-reduce:animate-none')} />
        </button>
      </div>
      {expanded && (
        <div aria-live="polite" aria-busy={busy} className="mt-2 space-y-2 text-13 text-[var(--text-secondary)]">
          {editable && accounts.length > 1 && !pool?.orderReadOnly ? (
            <SortableSettingsRows
              items={accounts}
              getId={account => account.id}
              nameOf={nameOf}
              onReorder={accountIds => run({ action: 'reorder', providerId, accountIds })}
              busy={busy}
              renderRow={renderAccount}
            />
          ) : accounts.map((account, index) => renderAccount(account, index))}
          {editable && pool?.emptyProviders?.map(({ id, name }) => (
            <div key={id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t('subscriptionAccounts.empty', { name })}</span>
              <button type="button" className={buttonClass} disabled={busy}
                aria-label={t('subscriptionAccounts.deleteEmpty', { name })} onClick={() => void removeEmpty(id, name)}>
                <Trash2 aria-hidden size={14} />
              </button>
            </div>
          ))}
          {!pending && accounts.length === 0 && !pool?.emptyProviders?.length && t('subscriptionAccounts.unavailable')}
        </div>
      )}
    </section>
  );
}
