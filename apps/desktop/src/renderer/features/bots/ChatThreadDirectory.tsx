import { useCallback, useEffect, useRef, useState } from 'react';
import { MessagesSquare, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type {
  BotGroupMemberView,
  BotGroupThreadSummary,
  ChatGroupThreadListPage,
} from '../../../shared/botGroupChat';
import { BotGroupThreadRow } from './BotGroupThreadHint';

const key = (name: string) => `bots.groupChat.server.thread.${name}`;
type Filters = { scope: 'mine' | 'all'; query: string };
type Failure = { before?: string; retryAt?: number };

interface Props {
  groupId: string;
  members: readonly BotGroupMemberView[];
  legacyThreads: readonly BotGroupThreadSummary[];
  onOpenThread: (rootId: string) => void;
}

export function ChatThreadDirectory({ onOpenThread, ...props }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingThread = useRef(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button ref={trigger} type="button" aria-label={t(key('openIndex'))}
          title={t(key('openIndex'))} style={WINDOW_NO_DRAG_STYLE}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
          <MessagesSquare size={15} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={t(key('indexTitle'))}
        onCloseAutoFocus={event => {
          if (openingThread.current) event.preventDefault();
          openingThread.current = false;
        }}
        className="w-[380px] max-w-[calc(100vw-32px)] p-0">
        {open && <ThreadDirectoryList {...props} onOpenThread={rootId => {
          trigger.current?.focus();
          openingThread.current = true;
          setOpen(false);
          onOpenThread(rootId);
        }} />}
      </PopoverContent>
    </Popover>
  );
}

function ThreadDirectoryList({ groupId, members, legacyThreads, onOpenThread }: Props) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<Filters>({ scope: 'all', query: '' });
  const [draft, setDraft] = useState('');
  const [page, setPage] = useState<ChatGroupThreadListPage | null>(null);
  const [failure, setFailure] = useState<Failure>();
  const [legacy, setLegacy] = useState(false);
  const [busy, setBusy] = useState(true);
  const [cooldown, setCooldown] = useState(false);
  const requestSequence = useRef(0);
  const loading = useRef(false);

  const readPage = useCallback(async (selection: Filters, before?: string) => {
    if (before && loading.current) return;
    const request = ++requestSequence.current;
    const owner = getDataOwnerGeneration();
    const current = () => requestSequence.current === request && isDataOwnerGenerationCurrent(owner);
    loading.current = true;
    setBusy(true);
    setFailure(undefined);
    if (!before) setPage(null);
    try {
      const chat = window.electronAPI.maker.chatServer;
      const result = await chat?.listThreads?.({
        groupId,
        scope: selection.scope,
        ...(selection.query ? { query: selection.query } : {}),
        ...(before ? { before } : {}),
      });
      if (!current()) return;
      if (!result || (!result.ok && result.errorCode === 'UNSUPPORTED_OPERATION')) {
        setLegacy(true);
        return;
      }
      if (!result.ok) {
        setFailure({ before, retryAt: result.retryAt });
        return;
      }
      setPage(previous => {
        if (!before || !previous) return result;
        const known = new Set(previous.threads.map(item => item.rootId));
        return { ...result, threads: [...previous.threads, ...result.threads.filter(item => !known.has(item.rootId))] };
      });
    } catch {
      if (current()) setFailure({ before });
    } finally {
      if (requestSequence.current === request) {
        loading.current = false;
        setBusy(false);
        if (!isDataOwnerGenerationCurrent(owner)) {
          setPage(null);
          setFailure({});
        }
      }
    }
  }, [groupId]);

  useEffect(() => {
    void readPage(filters);
    return () => {
      ++requestSequence.current;
      loading.current = false;
    };
  }, [filters, readPage]);

  useEffect(() => {
    const retryAt = failure?.retryAt;
    setCooldown(retryAt !== undefined && retryAt > Date.now());
    if (retryAt === undefined || retryAt <= Date.now()) return;
    const timer = setTimeout(() => setCooldown(false), retryAt - Date.now());
    return () => clearTimeout(timer);
  }, [failure?.retryAt]);

  const threads = legacy ? legacyThreads : page?.threads ?? [];
  const nextBefore = page?.hasMore ? page.nextBefore : null;
  const emptyKey = filters.query ? 'indexEmptySearch' : filters.scope === 'mine' ? 'indexEmptyMine' : 'indexEmptyAll';
  return (
    <>
      {!legacy && <div className="flex flex-col gap-2.5 border-b border-[var(--border-default)] px-4 py-3">
        <SegmentedControl
          aria-label={t(key('filterAria'))} fullWidth value={filters.scope}
          options={[{ value: 'all', label: t(key('filterAll')) }, { value: 'mine', label: t(key('filterMine')) }]}
          onValueChange={scope => setFilters(value => value.scope === scope ? value : { ...value, scope })}
        />
        <form className="relative flex items-center gap-1" onSubmit={event => {
          event.preventDefault();
          const query = draft.trim();
          setFilters(value => value.query === query ? value : { ...value, query });
        }}>
          <input type="search" aria-label={t(key('searchPlaceholder'))} placeholder={t(key('searchPlaceholder'))}
            value={draft} maxLength={200} onChange={event => setDraft(event.target.value)}
            className="h-8 min-w-0 flex-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 text-13 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)]" />
          <Button type="submit" variant="secondary" tone="quiet" size="xs" aria-label={t(key('searchPlaceholder'))}>
            <Search size={14} aria-hidden />
          </Button>
        </form>
      </div>}
      <div className="max-h-[360px] overflow-y-auto px-2 py-2">
        {threads.map(thread => (
          <BotGroupThreadRow key={thread.rootId} thread={thread} members={members} onOpen={() => onOpenThread(thread.rootId)} />
        ))}
        {!threads.length && !busy && !failure && !legacy &&
          <p className="px-3 py-5 text-center text-13 text-[var(--text-secondary)]">{t(key(emptyKey))}</p>}
        {busy ? <div role="status" aria-label={t(key('loadingMore'))} className="flex justify-center py-4"><Spinner size={16} /></div>
          : failure ? <Button type="button" size="sm" variant="secondary" tone="quiet" disabled={cooldown}
              onClick={() => void readPage(filters, failure.before)} className="w-full">{t(key('loadFailed'))}</Button>
          : !legacy && nextBefore ? <Button type="button" size="sm" variant="secondary" tone="quiet"
              onClick={() => void readPage(filters, nextBefore)} className="w-full">{t(key('loadMore'))}</Button>
          : null}
      </div>
    </>
  );
}
