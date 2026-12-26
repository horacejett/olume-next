import { Check, ChevronDown, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { SelectParts } from '@/components/ui/select';
import { SettingsRow } from '@/components/ui/settings-rows';
import { BotAvatar } from '@/features/bots/BotAvatar';
import { BotRosterView } from '@/features/bots/BotRosterView';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { ensureBotProfilesLoaded, useBotProfiles, type BotProfile } from '@/features/bots/botStore';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import type { PersonalReplyTargetChannel } from '../../../shared/botImConnection';

import { imBotSettings } from './ImBotSection.settings-search';

const TASK_VALUE = 'task:default';
const NEW_VALUE = 'bot:new';
const SEARCH_THRESHOLD = 8;

export interface ImReplyTarget {
  supported: boolean;
  companionBotId: string | null;
  companion: BotProfile | null;
  pending: boolean;
  loading: boolean;
  showDefaults: boolean;
  failed: boolean;
  reload(): void;
  change(companionBotId: string | null): Promise<void>;
}

function replyTargetApi() {
  const desktop = (window as { electronAPI?: Partial<Window['electronAPI']> }).electronAPI;
  const api = desktop?.hostClientMode ? null : desktop?.botImConnection;
  return api && typeof api.getPersonalReplyTarget === 'function' && typeof api.setPersonalReplyTarget === 'function'
    ? api
    : null;
}

export function useImReplyTarget(channel: PersonalReplyTargetChannel, connectedId: string | null): ImReplyTarget {
  const { t } = useTranslation();
  const bots = useBotProfiles();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  // Switching deliberately restarts the SDK. Its intermediate idle event
  // must not discard the response to a write that is still in progress.
  const [switching, setSwitching] = useState<{
    owner: typeof owner; channel: PersonalReplyTargetChannel; connection: string | null;
  } | null>(null);
  const saving = switching?.owner === owner && switching.channel === channel;
  const connection = connectedId ?? (saving ? switching.connection : null);
  const api = connection ? replyTargetApi() : null;
  const [retry, reload] = useReducer((n: number) => n + 1, 0);
  const scope = useMemo(() => ({ channel, connection, owner, retry }), [channel, connection, owner, retry]);
  const current = useRef<{ scope: typeof scope; revision: number; saving: boolean } | null>(null);
  const [state, setState] = useState<{ scope: typeof scope; id: string | null; failed?: boolean }>();

  useEffect(() => {
    setSwitching(null);
    if (!api) return;
    const session = { scope, revision: 0, saving: false };
    current.current = session;
    const active = () => current.current === session && isDataOwnerGenerationCurrent(owner);
    const off = api.onPersonalReplyTargetChanged?.((next) => {
      if (!active() || next.channel !== channel) return;
      session.revision++;
      setState({ scope, id: next.companionBotId });
    });
    // A push from another settings window may win the race with this first read.
    void api.getPersonalReplyTarget!({ channel })
      .then((next) => {
        if (active() && !session.revision) setState({ scope, id: next.companionBotId });
      })
      .catch(() => {
        if (active() && !session.revision) setState({ scope, id: null, failed: true });
      });
    void ensureBotProfilesLoaded().catch(() => {});
    return () => { current.current = null; off?.(); };
  }, [api, channel, owner, scope]);

  const change = useCallback(async (next: string | null) => {
    const session = current.current;
    if (!api || session?.scope !== scope || session.saving || !isDataOwnerGenerationCurrent(owner)) return;
    const revision = session.revision;
    const active = () => current.current === session && isDataOwnerGenerationCurrent(owner);
    session.saving = true;
    setSwitching(scope);
    try {
      const result = await api.setPersonalReplyTarget!({ channel, companionBotId: next });
      if (active() && revision === session.revision) setState({ scope, id: result.companionBotId });
    } catch (error) {
      if (!active()) return;
      const ipcError = extractIpcError(error);
      const busy = ipcError?.code === 'PRECONDITION_FAILED'
        && ipcError.message.replace(/^\[PRECONDITION_FAILED\]\s*/, '') === 'PERSONAL_BOT_BUSY';
      toast.error(t(busy
        ? 'settings.imBot.replyTarget.busy'
        : 'settings.imBot.replyTarget.updateFailed'));
      // Restart failures can follow a committed choice. Reread before displaying a target.
      if (!busy && revision === session.revision) reload();
    } finally {
      session.saving = false;
      if (active()) setSwitching(null);
    }
  }, [api, channel, owner, scope, t]);

  const loaded = state?.scope === scope;
  const companionBotId = loaded ? state.id : null;
  const companion = companionBotId
    ? bots.find(bot => bot.id === companionBotId && (bot.status ?? 'active') === 'active') ?? null : null;
  const failed = loaded && !!state.failed;
  return {
    supported: !!api, companionBotId, companion, pending: saving || !loaded, loading: !loaded, failed,
    showDefaults: !api || (loaded && !failed && !companionBotId), reload, change,
  };
}

export function replyTargetSummary(target: ImReplyTarget, t: (key: string, options?: Record<string, unknown>) => string): string | null {
  if (!target.supported) return null;
  if (target.loading) return t('settings.imBot.replyTarget.loading');
  if (target.failed) return t('settings.imBot.replyTarget.loadFailed');
  if (!target.companionBotId) return null;
  return target.companion
    ? t('settings.imBot.replyTarget.summary', { name: target.companion.name })
    : t('settings.imBot.replyTarget.missingCompanion');
}

const ITEM_CLASS = 'relative flex min-h-8 w-full cursor-pointer select-none items-center gap-2.5 rounded-lg py-1.5 pl-2 pr-7 outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60';
const ITEM_DESCRIPTION = 'whitespace-normal break-words text-12 leading-[1.4] text-[var(--settings-section-desc)]';

function matches(bot: BotProfile, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  return !q || bot.name.toLocaleLowerCase().includes(q) || bot.description.toLocaleLowerCase().includes(q);
}

export function ImReplyTargetField({ target, setting }: {
  target: ImReplyTarget;
  setting: PersonalReplyTargetChannel;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const bots = useBotProfiles();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectable = useMemo(() => bots.filter((bot) => (bot.status ?? 'active') === 'active'), [bots]);
  const searchable = selectable.length > SEARCH_THRESHOLD;
  const visible = useMemo(() => selectable.filter((bot) => matches(bot, query)), [selectable, query]);
  const unavailable = target.companionBotId && !selectable.some((bot) => bot.id === target.companionBotId)
    ? target.companionBotId
    : null;

  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (!next) setQuery('');
  }, []);
  useEffect(() => {
    if (!open || !searchable) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open, searchable]);

  if (!target.supported) return null;
  if (target.loading) {
    return <SettingsRow title={t('settings.imBot.replyTarget.label')} hint={t('settings.imBot.replyTarget.loading')} />;
  }
  if (target.failed) {
    return (
      <SettingsRow
        wrap
        title={t('settings.imBot.replyTarget.label')}
        hint={t('settings.imBot.replyTarget.loadFailed')}
        trailing={<Button variant="secondary" onClick={target.reload}>{t('settings.imBot.replyTarget.retry')}</Button>}
      />
    );
  }

  const pick = (value: string) => {
    onOpenChange(false);
    if (value === NEW_VALUE) { setCreating(true); return; }
    const next = value === TASK_VALUE ? null : value;
    if (next !== target.companionBotId) void target.change(next);
  };
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Escape') return;
    event.stopPropagation();
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (visible[0]) pick(visible[0].id);
    }
  };

  const name = target.companion?.name ?? t('settings.imBot.replyTarget.missingCompanion');
  const label = t('settings.imBot.replyTarget.label');
  const value = target.companionBotId ?? TASK_VALUE;
  const hint = target.companion
    ? t('settings.imBot.replyTarget.companionHint', { name })
    : t(unavailable ? 'settings.imBot.replyTarget.unavailableHint' : 'settings.imBot.replyTarget.taskHint');
  const summary = replyTargetSummary(target, t) ?? t('settings.imBot.replyTarget.task');

  return (
    <>
      <SettingsRow
        wrap
        title={label}
        hint={<span className="text-[var(--settings-section-desc)]">{hint}</span>}
        trailing={
          <SelectParts.Root value={value} open={open} onOpenChange={onOpenChange} onValueChange={pick} disabled={target.pending}>
            <SelectParts.Trigger asChild>
              <Button
                ref={triggerRef}
                data-setting-id={imBotSettings[setting].id}
                pressFeedback={false}
                variant="secondary"
                size="lg"
                aria-label={label}
                title={summary}
                className={cn('w-[220px]', 'min-w-0 max-w-full shrink-0 justify-between gap-2 px-3 font-normal [-webkit-app-region:no-drag]')}
              >
                {target.companion ? <BotAvatar bot={target.companion} size="xs" /> : null}
                <span className="min-w-0 flex-1 truncate text-left">
                  {summary}
                </span>
                <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
              </Button>
            </SelectParts.Trigger>
            <SelectParts.Portal>
              <SelectParts.Content
                side="bottom"
                align="end"
                className="flex flex-col border border-[var(--border-default)] bg-[var(--surface-elevated)] text-13 text-[var(--text-primary)] shadow-[shadow:var(--shadow-menu)] [-webkit-app-region:no-drag]"
              >
                <SelectParts.Viewport className="max-h-[30rem] min-w-0">
                  <SelectParts.Item value={TASK_VALUE} className={ITEM_CLASS}>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <SelectParts.ItemText>{t('settings.imBot.replyTarget.task')}</SelectParts.ItemText>
                      <span className={ITEM_DESCRIPTION}>{t('settings.imBot.replyTarget.taskDescription')}</span>
                    </span>
                    <SelectParts.ItemIndicator className="absolute right-2 flex"><Check size={14} aria-hidden="true" /></SelectParts.ItemIndicator>
                  </SelectParts.Item>
                  <SelectParts.Separator className="mx-2 my-1 h-px bg-[var(--border-default)]" />
                  <SelectParts.Group>
                    <SelectParts.Label className="px-2 pb-1 pt-1.5 text-12 font-medium text-[var(--settings-section-desc)]">
                      {t('settings.imBot.replyTarget.group')}
                    </SelectParts.Label>
                    {searchable ? (
                      <div className="sticky top-0 z-10 bg-[var(--surface-elevated)] px-1 pb-1.5 pt-0.5" data-menu-row="skip">
                        <SearchInput
                          surface="panel"
                          inputRef={searchRef}
                          value={query}
                          onChange={setQuery}
                          onKeyDown={onSearchKeyDown}
                          placeholder={t('settings.imBot.replyTarget.searchPlaceholder', { count: selectable.length })}
                          aria-label={t('settings.imBot.replyTarget.searchPlaceholder', { count: selectable.length })}
                        />
                      </div>
                    ) : null}
                    {visible.map((bot) => (
                      <SelectParts.Item key={bot.id} value={bot.id} className={ITEM_CLASS} title={bot.name}>
                        <BotAvatar bot={bot} size="sm" />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate"><SelectParts.ItemText>{bot.name}</SelectParts.ItemText></span>
                          {bot.description.trim() ? <span className={cn(ITEM_DESCRIPTION, 'line-clamp-2')}>{bot.description.trim()}</span> : null}
                        </span>
                        <SelectParts.ItemIndicator className="absolute right-2 flex"><Check size={14} aria-hidden="true" /></SelectParts.ItemIndicator>
                      </SelectParts.Item>
                    ))}
                    {searchable && visible.length === 0 ? (
                      <div className="px-2 py-1.5 text-12 text-[var(--settings-section-desc)]" data-menu-row="skip">
                        {t('settings.imBot.replyTarget.noMatch', { query: query.trim() })}
                      </div>
                    ) : null}
                    {unavailable ? (
                      <SelectParts.Item value={unavailable} disabled className={ITEM_CLASS}>
                        <span className="min-w-0 flex-1 truncate"><SelectParts.ItemText>{name}</SelectParts.ItemText></span>
                        <SelectParts.ItemIndicator className="absolute right-2 flex"><Check size={14} aria-hidden="true" /></SelectParts.ItemIndicator>
                      </SelectParts.Item>
                    ) : null}
                  </SelectParts.Group>
                  <div className="sticky bottom-0 z-10 bg-[var(--surface-elevated)]">
                    <SelectParts.Separator className="mx-2 my-1 h-px bg-[var(--border-default)]" />
                    <SelectParts.Item value={NEW_VALUE} className={cn(ITEM_CLASS, 'text-[var(--settings-section-desc)] data-[highlighted]:bg-sidebar-item-hover')}>
                      <span className="flex size-7 shrink-0 items-center justify-center"><Plus size={14} aria-hidden="true" /></span>
                      <span className="min-w-0 flex-1 truncate"><SelectParts.ItemText>{t('settings.imBot.replyTarget.newBot')}</SelectParts.ItemText></span>
                    </SelectParts.Item>
                  </div>
                </SelectParts.Viewport>
              </SelectParts.Content>
            </SelectParts.Portal>
          </SelectParts.Root>
        }
      />
      {target.companion ? (
        <SettingsRow
          title={t('settings.imBot.replyTarget.openCompanion', { name })}
          hint={<span className="text-[var(--settings-section-desc)]">{t('settings.imBot.replyTarget.companionSettingsHint')}</span>}
          chevron
          onClick={() => navigate(`/bots/${encodeURIComponent(target.companion!.id)}?settings=1`)}
        />
      ) : null}
      {creating ? (
        <BotRosterView
          restoreFocus={() => triggerRef.current?.focus()}
          onClose={() => setCreating(false)}
          onCreated={(bot) => { void target.change(bot.id); }}
        />
      ) : null}
    </>
  );
}
