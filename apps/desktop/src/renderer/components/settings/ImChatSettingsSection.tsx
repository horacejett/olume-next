import { imBotSettings } from './ImBotSection.settings-search';

import { ChevronDown, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapse } from '@/components/ui/collapse';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { Select } from '@/components/ui/select';
import { SearchInput } from '@/components/ui/search-input';
import { SettingsCard, SettingsNotice } from '@/components/ui/settings-rows';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { PersonalReplyTargetChannel } from '../../../shared/botImConnection';
import {
  IM_CHAT_MEMBER_BREAKER_LIMIT,
  IM_CHAT_MEMBER_LIMITS,
  IM_CHAT_MEMBER_UNLIMITED,
  isImChatMemberLimit,
  type ImChatSettingsList,
  type ImChatSettingsPatch,
  type ImChatSettingsView,
} from '../../../shared/imChatSettings';

const LIST_LIMIT = 20;
const K = 'settings.imBot.chats';

function hasOverrides(chat: ImChatSettingsView): boolean {
  return Boolean(chat.members || chat.receiveTopicVideos);
}

function overriddenIds(chats: readonly ImChatSettingsView[]): ReadonlySet<string> {
  return new Set(chats.filter(hasOverrides).map((chat) => chat.chatId));
}

function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '#';
}

interface ChatSettingsProps {
  channel: PersonalReplyTargetChannel;
  companionId?: string | null;
}

export function ImChatSettingsCard({ channel, companionId }: ChatSettingsProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const desktop = window.electronAPI;
  if (desktop?.hostClientMode || typeof desktop?.maker?.imChatSettingsList !== 'function' ||
      typeof desktop.maker.imChatSettingsSet !== 'function') return null;
  // Never reuse an old window's list or pending state after a BOT or owner switch.
  return <ChatSettings key={JSON.stringify([channel, owner.dataOwnerId, owner.generation, companionId])}
    channel={channel} companionId={companionId} owner={owner} />;
}

function ChatSettings({ channel, companionId, owner }: ChatSettingsProps & { owner: ReturnType<typeof getDataOwnerGeneration> }) {
  const { t } = useTranslation();
  const permissionOnly = Boolean(companionId);
  const [list, setList] = useState<ImChatSettingsList | null>(null);
  const [loading, setLoading] = useState(false);
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [grouped, setGrouped] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const requestVersion = useRef(0);
  const pendingRef = useRef<string | null>(null);

  const load = useCallback((refresh = false) => {
    if (pendingRef.current || !isDataOwnerGenerationCurrent(owner)) return;
    const read = window.electronAPI.maker.imChatSettingsList;
    const version = ++requestVersion.current;
    setLoading(true);
    setFailureKey(null);
    void read(channel, { refresh, summary: true })
      .then((next) => {
        if (version !== requestVersion.current || !isDataOwnerGenerationCurrent(owner)) return;
        if (next.channel !== channel) {
          setFailureKey(`${K}.loadFailed`);
          return;
        }
        setList(next);
        setGrouped(overriddenIds(next.chats));
      })
      .catch(() => {
        if (version === requestVersion.current) setFailureKey(`${K}.loadFailed`);
      })
      .finally(() => {
        if (version === requestVersion.current) setLoading(false);
      });
  }, [channel, owner]);

  useEffect(() => {
    setList(null);
    setExpanded(null);
    load();
    return () => {
      requestVersion.current++;
    };
  }, [load]);

  const applyView = (next: ImChatSettingsView) =>
    setList((current) =>
      current
        ? {
            ...current,
            chats: current.chats.map((item) =>
              item.chatId === next.chatId ? { ...next, avatarUrl: next.avatarUrl ?? item.avatarUrl } : item,
            ),
          }
        : current,
    );

  const run = useCallback(
    async (chat: ImChatSettingsView, action: () => Promise<ImChatSettingsView>, failure: string): Promise<boolean> => {
      if (pendingRef.current || loading || !list?.connected || !isDataOwnerGenerationCurrent(owner)) return false;
      const version = requestVersion.current;
      pendingRef.current = chat.chatId;
      setPending(chat.chatId);
      try {
        const next = await action();
        if (version !== requestVersion.current || !isDataOwnerGenerationCurrent(owner)) return false;
        if (next.chatId !== chat.chatId || next.kind !== chat.kind) throw new Error('Group changed');
        applyView(next);
        return true;
      } catch {
        if (version === requestVersion.current && isDataOwnerGenerationCurrent(owner)) {
          toast.error(t(failure));
          // The main process invalidates stale reads. Require a fresh snapshot before retry.
          setFailureKey(failure);
        }
        return false;
      } finally {
        pendingRef.current = null;
        if (version === requestVersion.current) setPending(null);
      }
    },
    [list, loading, owner, t],
  );

  const save = (chat: ImChatSettingsView, patch: ImChatSettingsPatch) =>
    run(chat, () => window.electronAPI.maker.imChatSettingsSet(channel, chat.chatId, patch, chat.name), `${K}.saveFailed`);
  const resume = (chat: ImChatSettingsView) =>
    run(chat, () => window.electronAPI.maker.imChatSettingsResumeMembers(channel, chat.chatId, chat.name), `${K}.members.resumeFailed`);
  const toggleChat = (chatId: string) => {
    const opening = expanded !== chatId;
    setExpanded(opening ? chatId : null);
    if (list) setGrouped(overriddenIds(list.chats));
  };

  const chatName = (chat: ImChatSettingsView) => {
    if (chat.name) return chat.name;
    return t(`${K}.unnamed`, { id: chat.chatId.slice(-6) });
  };

  const groups = (list?.chats ?? []).filter((chat) => chat.kind === 'group');
  const needle = query.trim().toLocaleLowerCase();
  const searching = needle.length > 0;
  const ordered = [...groups].sort((a, b) => Number(grouped.has(b.chatId)) - Number(grouped.has(a.chatId)));
  const matched = ordered.filter((chat) => !searching || chatName(chat).toLocaleLowerCase().includes(needle));
  const shown = searching ? matched : matched.slice(0, LIST_LIMIT);
  const title = t(`${K}.title`);
  const showSearch = groups.length > LIST_LIMIT / 2;

  if (failureKey) {
    return (
      <SettingsCard data-im-chat-card={channel}>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <span className="min-w-[200px] flex-1"><SettingsNotice tone="error">{t(failureKey)}</SettingsNotice></span>
          <Button data-settings-search-action="Refresh the group list" size="sm" variant="secondary" onClick={() => load(true)}>
            <RefreshCw size={14} aria-hidden />
            {t(`${K}.refresh`)}
          </Button>
        </div>
      </SettingsCard>
    );
  }
  if (!list) {
    return (
      <SettingsCard data-im-chat-card={channel}>
        <p className="px-4 py-3.5 text-12 text-[var(--text-tertiary)]">{t(`${K}.loading`)}</p>
      </SettingsCard>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-im-chat-card={channel}>
      {!list.connected && <SettingsNotice>{t(`${K}.notConnected`)}</SettingsNotice>}
      {list.listError && (
        <SettingsNotice>
          {t(list.listError === 'permission' && channel === 'feishu' ? `${K}.listPermission` : `${K}.listUnavailable`)}
        </SettingsNotice>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="flex-1 text-13 font-medium text-[var(--text-primary)]">{title}</h4>
        <div className="min-w-0">
          {showSearch && (
            <SearchInput
              data-settings-search-action="Filter groups in the current list"
              value={query}
              onChange={setQuery}
              ariaLabel={t(`${K}.searchLabel`)}
              placeholder={t(`${K}.searchPlaceholder`)}
            />
          )}
        </div>
        <Button data-settings-search-action="Refresh the group list" size="sm" variant="secondary" disabled={loading || pending !== null}
          onClick={() => load(true)}>
          <RefreshCw size={14} aria-hidden />
          {t(`${K}.refresh`)}
        </Button>
      </div>
      {shown.length > 0 && <SettingsCard>
        <div role="group" aria-label={title}>
          {shown.map((chat) => (
            <ChatRow
              key={chat.chatId}
              channel={channel}
              chat={chat}
              name={chatName(chat)}
              open={expanded === chat.chatId}
              permissionOnly={permissionOnly}
              disabled={!list.connected || loading || pending !== null}
              onToggle={() => toggleChat(chat.chatId)}
              onSave={(patch) => save(chat, patch)}
              onResume={() => void resume(chat)}
            />
          ))}
        </div>
      </SettingsCard>}
      {!searching && matched.length > LIST_LIMIT && (
        <p className="text-12 text-[var(--text-secondary)]">{t(`${K}.shownHint`, { shown: LIST_LIMIT, total: matched.length })}</p>
      )}
      {searching && matched.length === 0 && (
        <p className="text-12 text-[var(--text-secondary)]">{t(`${K}.noMatch`, { query: query.trim() })}</p>
      )}
      {groups.length === 0 && !list.listError && list.connected && (
        <p className="text-12 leading-[1.5] text-[var(--text-secondary)]">
          {t(channel === 'feishu' ? `${K}.empty` : `${K}.emptyLocal`)}
        </p>
      )}
    </div>
  );
}

function ChatAvatar({ chat, name }: { chat: ImChatSettingsView; name: string }) {
  const [failed, setFailed] = useState(false);
  const shape = cn(
    'flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--surface-chip)] font-semibold text-[var(--text-secondary)]',
    'h-6 w-6 text-10',
  );
  if (chat.avatarUrl && !failed) {
    return (
      <img src={chat.avatarUrl} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer"
        onError={() => setFailed(true)} className={cn(shape, 'object-cover')} />
    );
  }
  return (
    <span className={shape} aria-hidden>
      {initialOf(name)}
    </span>
  );
}

function ChatRow({
  channel,
  chat,
  name,
  open,
  permissionOnly,
  disabled,
  onToggle,
  onSave,
  onResume,
}: {
  channel: PersonalReplyTargetChannel;
  chat: ImChatSettingsView;
  name: string;
  open: boolean;
  permissionOnly: boolean;
  disabled: boolean;
  onToggle: () => void;
  onSave: (patch: ImChatSettingsPatch) => Promise<boolean>;
  onResume: () => void;
}) {
  const { t } = useTranslation();
  const video = !permissionOnly && channel === 'feishu' && chat.kind === 'group' && typeof chat.receiveTopicVideos === 'boolean';
  const canManageMembers = typeof window.electronAPI.maker.imChatSettingsResumeMembers === 'function';
  const editable = video || canManageMembers || chat.members;
  const memberStatus = canManageMembers
    ? (chat.membersPaused ? `${K}.members.pausedChip` : `${K}.members.chip`)
    : `${K}.members.stored`;
  const statusText = [
    t(chat.members ? memberStatus : `${K}.members.ownerOnly`),
    video && chat.receiveTopicVideos && t(`${K}.topicVideos.label`),
  ].filter(Boolean).join(' · ');
  const Header = editable ? 'button' : 'div';
  return (
    <div className="border-t border-[var(--settings-theme-card-border)] first:border-t-0" data-im-chat={chat.chatId}>
      <Header
        {...(editable ? {
          type: 'button' as const,
          'data-settings-search-action': 'Open or close settings for the selected chat',
          'aria-expanded': open,
          'aria-label': t(`${K}.expandAria`, { name }),
          onClick: onToggle,
        } : {})}
        className={cn(
          'grid min-h-12 w-full grid-cols-[minmax(0,1fr)_14px] items-center gap-x-2.5 gap-y-0.5 px-4 py-2.5 text-left min-[520px]:grid-cols-[minmax(0,1fr)_minmax(0,auto)_14px] outline-none',
          editable && 'transition-colors duration-[var(--motion-fast)] hover:bg-[var(--surface-hover-soft)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]',
          editable && open && 'bg-[var(--surface-hover-soft)]',
        )}
      >
        <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-2">
          <ChatAvatar chat={chat} name={name} />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="text-13 font-medium leading-[1.45] text-[var(--text-primary)] [overflow-wrap:anywhere]">{name}</span>
          </span>
        </span>
        <span className={cn(
          'col-start-1 row-start-2 pl-8 text-left text-12 leading-[1.5] [overflow-wrap:anywhere] min-[520px]:col-start-2 min-[520px]:row-start-1 min-[520px]:max-w-[220px] min-[520px]:pl-0 min-[520px]:text-right',
          chat.membersPaused ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary-mid)]',
        )}>
          {statusText}
        </span>
        {editable && <ChevronDown size={14} aria-hidden
          className={cn('col-start-2 row-start-1 text-[var(--text-secondary)] transition-transform duration-[var(--motion-fast)] min-[520px]:col-start-3', open && 'rotate-180')} />}
      </Header>
      <Collapse open={open && editable}>
        {open && editable && (
          <div data-im-chat-editor={chat.chatId}
            className="flex flex-col gap-2.5 border-t border-[var(--settings-theme-card-border)] px-4 pb-3.5 pt-3">
            {canManageMembers ? (
              <ChatMembersField channel={channel} chat={chat} name={name} disabled={disabled}
                onSave={onSave} onResume={onResume} />
            ) : chat.members && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 flex-1 text-12 leading-[1.5] text-[var(--text-secondary)]">
                  {t(`${K}.members.revokeHint`)}
                </span>
                <Button size="sm" variant="secondary" disabled={disabled} data-settings-search-action="Revoke group access"
                  onClick={() => void onSave({ members: false })}>
                  {t(`${K}.members.revoke`)}
                </Button>
              </div>
            )}
            {video && (
              <label className="col-span-full grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-2 py-0.5">
                <Checkbox data-setting-id={imBotSettings.feishuGroups.id} className="mt-0.5"
                  checked={chat.receiveTopicVideos === true} disabled={disabled}
                  onChange={(event) => void onSave({ receiveTopicVideos: event.currentTarget.checked })} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-13 leading-[1.5] text-[var(--text-primary)]">{t(`${K}.topicVideos.label`)}</span>
                  <span className="text-12 leading-[1.5] text-[var(--text-secondary-mid)]">{t(`${K}.topicVideos.hint`)}</span>
                </span>
              </label>
            )}
          </div>
        )}
      </Collapse>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <span className="text-12 leading-[1.5] text-[var(--text-secondary-mid)]">{label}</span>
      {children}
    </div>
  );
}

function ChatMembersField({
  channel, chat, name, disabled, onSave, onResume,
}: Pick<Parameters<typeof ChatRow>[0], 'channel' | 'chat' | 'name' | 'disabled' | 'onSave' | 'onResume'>) {
  const { t } = useTranslation();
  const setting = channel === 'feishu' ? imBotSettings.feishuGroups : imBotSettings[channel];
  const { confirm } = useConfirmDialog();
  // The confirmation dialog can outlive this BOT or a refreshed group list.
  const activeChat = useRef<ImChatSettingsView | null>(null);
  useEffect(() => {
    activeChat.current = chat;
    return () => { activeChat.current = null; };
  }, [chat]);
  const limit = chat.memberLimit ?? IM_CHAT_MEMBER_BREAKER_LIMIT;
  const unlimited = limit === IM_CHAT_MEMBER_UNLIMITED;
  const vars = { limit };
  const limitOptions = IM_CHAT_MEMBER_LIMITS.map((value) => ({
    value: String(value),
    label: value === IM_CHAT_MEMBER_UNLIMITED
      ? t(`${K}.members.limit.unlimited`)
      : t(value === IM_CHAT_MEMBER_BREAKER_LIMIT ? `${K}.members.limit.default` : `${K}.members.limit.times`, { limit: value }),
  }));
  const changeLimit = async (value: string) => {
    const next = Number(value);
    if (!isImChatMemberLimit(next) || next === limit) return;
    if (next === IM_CHAT_MEMBER_UNLIMITED && !(await confirm({
      title: t(`${K}.members.unlimitedConfirm.title`, { name }),
      description: t(`${K}.members.unlimitedConfirm.description`),
      confirmText: t(`${K}.members.unlimitedConfirm.confirm`),
      cancelText: t(`${K}.members.unlimitedConfirm.cancel`),
      confirmVariant: 'destructive',
    }))) return;
    if (activeChat.current === chat) await onSave({ memberLimit: next });
  };
  return (
    <>
      <label className="col-span-full grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-2 py-0.5">
        <Checkbox data-setting-id={setting.id} className="mt-0.5" checked={chat.members} disabled={disabled}
          onChange={(event) => void onSave({ members: event.currentTarget.checked })} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-13 leading-[1.5] text-[var(--text-primary)]">{t(`${K}.members.label`)}</span>
          <span className="text-12 leading-[1.5] text-[var(--text-secondary-mid)]">{t(`${K}.members.hint`)}</span>
          {chat.members && !chat.membersPaused && (
            <span className="text-12 leading-[1.5] text-[var(--text-secondary-mid)]">{t(unlimited ? `${K}.members.guardUnlimited` : `${K}.members.guard`, vars)}</span>
          )}
        </span>
      </label>
      {chat.members && (
        <div className="col-span-full max-w-[280px] pl-6">
          <Field label={t(`${K}.members.limit.label`)}>
            <Select data-setting-id={setting.id} label={t(`${K}.members.limit.label`)} value={String(limit)} options={limitOptions}
              className="w-full" disabled={disabled || chat.membersPaused} onValueChange={(value) => void changeLimit(value)} />
          </Field>
        </div>
      )}
      {chat.members && chat.membersPaused && (
        <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-2 pl-6">
          <span className="min-w-[200px] flex-1 text-12 leading-[1.5] text-[var(--text-primary)]" role="status">
            {t(`${K}.members.paused`, vars)}
          </span>
          <Button data-settings-search-action="Resume member questions in this chat" size="sm" variant="secondary" disabled={disabled} onClick={onResume}>{t(`${K}.members.resume`)}</Button>
        </div>
      )}
    </>
  );
}
