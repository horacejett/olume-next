import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, GitBranch, GitCommitHorizontal, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type {
  ProjectHistoryItem,
  ProjectHistoryRequest,
  ProjectHistoryResult,
} from '../../../shared/projectHistory';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';

interface HistoryProps {
  baseRepo: string;
  branch: string;
  onClose(): void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}

type Commit = Extract<ProjectHistoryItem, { sha: string }>;
type ReadPage = (
  operation: ProjectHistoryRequest['operation'],
  active: () => boolean,
  offset?: number,
  sha?: string,
) => Promise<ProjectHistoryResult | undefined>;

function release(id: string) {
  // 关闭时主框架或账号可能已失效，主进程也会在失效时回收预览。
  void window.electronAPI.closeWorktreeProjectQuery(id).catch(() => {});
}

export function ProjectHistoryDialog({ baseRepo, branch, onClose, returnFocus }: HistoryProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Commit>();
  const [expired, setExpired] = useState(false);
  const [owner] = useState(getDataOwnerGeneration);
  const preview = useRef<{ snapshotId?: string; openId?: string }>({});
  const commitButton = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (selected) backButton.current?.focus();
    else commitButton.current?.focus();
  }, [selected]);

  const reset = useCallback(() => {
    const id = preview.current.snapshotId ?? preview.current.openId;
    preview.current = {};
    if (id) release(id);
  }, []);
  useLayoutEffect(() => reset, [reset]);

  const readPage: ReadPage = useCallback(
    async (operation, active, offset, sha) => {
      const current = preview.current;
      if (!isDataOwnerGenerationCurrent(owner)) return;
      if (!current.snapshotId) {
        if (current.openId) release(current.openId);
        current.openId = crypto.randomUUID();
      }
      const result = await window.electronAPI
        .worktreeProjectQuery({
          baseRepo,
          branch,
          operation,
          ...(current.snapshotId ? { snapshotId: current.snapshotId } : { openId: current.openId }),
          ...(sha && { sha }),
          ...(offset !== undefined && { offset }),
        })
        .catch(() => ({ ok: false, reason: 'unavailable' }) as const);
      // 首次授权可能在关窗或切账号后才返回，这时也要归还刚分配的快照。
      if (preview.current !== current || !active() || !isDataOwnerGenerationCurrent(owner)) {
        if (result.ok && !current.snapshotId) release(result.snapshotId);
        return;
      }
      if (result.ok) current.snapshotId = result.snapshotId;
      else if (result.reason === 'cancelled') onClose();
      else if (result.reason === 'expired') {
        reset();
        setExpired(true);
        setSelected(undefined);
      }
      return result;
    },
    [baseRepo, branch, onClose, owner, reset],
  );

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-50" />
        <Dialog.Content
          onPointerDownOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus.current?.focus();
          }}
          className="modal-panel fixed left-1/2 top-1/2 z-50 flex h-[520px] max-h-[88vh] w-[580px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden text-13 text-foreground"
        >
          <header className="flex items-center gap-2 border-b border-border p-4">
            {selected && (
              <Button
                type="button"
                ref={backButton}
                variant="secondary"
                tone="quiet"
                compact
                aria-label={t('newChat.projectHistory.back')}
                onClick={() => setSelected(undefined)}
              >
                <ChevronLeft size={16} aria-hidden />
              </Button>
            )}
            <Dialog.Title className="shrink-0 text-15 font-medium text-[var(--confirm-title)]">
              {t('newChat.projectHistory.title')}
            </Dialog.Title>
            <Dialog.Description className="flex min-w-0 items-center gap-1 text-[var(--confirm-desc)]">
              <GitBranch size={14} className="shrink-0" aria-hidden />
              <bdi className="truncate" title={branch}>
                {branch}
              </bdi>
            </Dialog.Description>
            <Dialog.Close asChild>
              <Button
                type="button"
                variant="secondary"
                tone="quiet"
                compact
                className="ml-auto"
                aria-label={t('newChat.projectHistory.close')}
              >
                <X size={16} aria-hidden />
              </Button>
            </Dialog.Close>
          </header>
          {expired ? (
            <div
              className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center"
              role="alert"
            >
              {t('newChat.projectHistory.expired')}
              <Button type="button" variant="secondary" onClick={() => setExpired(false)}>
                {t('newChat.projectHistory.reload')}
              </Button>
            </div>
          ) : (
            <>
              <div hidden={!!selected} className="min-h-0 flex-1 overflow-y-auto p-2">
                <HistoryList
                  operation="snapshot_log"
                  readPage={readPage}
                  onSelect={(item, button) => {
                    commitButton.current = button;
                    setSelected(item);
                  }}
                />
              </div>
              {selected && (
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                  <div className="select-text break-words">
                    <h3 className="text-14 font-medium [overflow-wrap:anywhere]" dir="auto">
                      {selected.subject}
                    </h3>
                    <p className="mt-1 break-all font-mono text-12 text-muted-foreground">
                      {selected.sha}
                    </p>
                  </div>
                  <section>
                    <h3 className="mb-1 font-medium">{t('newChat.projectHistory.branches')}</h3>
                    <HistoryList
                      operation="snapshot_branches"
                      sha={selected.sha}
                      readPage={readPage}
                    />
                  </section>
                  <section>
                    <h3 className="mb-1 font-medium">{t('newChat.projectHistory.files')}</h3>
                    <HistoryList operation="snapshot_show" sha={selected.sha} readPage={readPage} />
                  </section>
                </div>
              )}
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface ListProps {
  operation: ProjectHistoryRequest['operation'];
  sha?: string;
  readPage: ReadPage;
  onSelect?(commit: Commit, button: HTMLButtonElement): void;
}

// 三个列表使用各自的游标和重试状态，切换提交时销毁旧详情，保留历史滚动位置。
function HistoryList({ operation, sha, readPage, onSelect }: ListProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ProjectHistoryItem[]>([]);
  const [next, setNext] = useState<number | null>();
  const [status, setStatus] = useState<'loading' | 'failed' | 'ready'>('loading');
  const sequence = useRef(0);
  const load = useCallback(
    async (offset?: number) => {
      const request = ++sequence.current;
      const active = () => sequence.current === request;
      setStatus('loading');
      // 跳过 StrictMode 首轮立即撤销的挂载，避免重复弹出原生授权窗口。
      await Promise.resolve();
      if (!active()) return;
      const response = await readPage(operation, active, offset, sha);
      if (!response) return;
      if (!response.ok) {
        if (response.reason === 'unavailable') setStatus('failed');
        return;
      }
      setItems((previous) => [...previous, ...response.items]);
      setNext(response.nextOffset);
      setStatus('ready');
    },
    [operation, readPage, sha],
  );

  useLayoutEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  const labels = {
    A: t('newChat.projectHistory.added'),
    M: t('newChat.projectHistory.modified'),
    D: t('newChat.projectHistory.deleted'),
  };

  return (
    <>
      <ul className="space-y-0.5">
        {items.map((item) => {
          if ('sha' in item)
            return (
              <li key={item.sha}>
                <button
                  type="button"
                  onClick={(event) => onSelect?.(item, event.currentTarget)}
                  className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-accent active:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <GitCommitHorizontal
                    size={16}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <bdi
                    className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]"
                    title={item.subject}
                  >
                    {item.subject}
                  </bdi>
                  <span className="font-mono text-12 text-muted-foreground">
                    {item.sha.slice(0, 8)}
                  </span>
                  <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </li>
            );
          if ('branch' in item)
            return (
              <li key={item.branch} className="flex items-center gap-2 py-1">
                <GitBranch size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                <bdi className="select-text break-all">{item.branch}</bdi>
              </li>
            );
          return (
            <li key={item.path} className="flex items-start gap-3 py-1">
              <span className="shrink-0 text-muted-foreground">{labels[item.status]}</span>
              <bdi className="select-text break-all font-mono text-12 leading-5">{item.path}</bdi>
            </li>
          );
        })}
      </ul>
      {status === 'loading' && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 py-3 text-muted-foreground"
        >
          <Spinner size={14} />
          {t('newChat.projectHistory.loading')}
        </div>
      )}
      {status === 'failed' && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-2 py-3">
          {t('newChat.projectHistory.failed')}
          <Button
            variant="secondary"
            size="sm"
            type="button"
            compact
            onClick={() => void load(next ?? undefined)}
          >
            {t('commonUi.retry')}
          </Button>
        </div>
      )}
      {status === 'ready' && !items.length && (
        <p className="py-3 text-muted-foreground">
          {operation === 'snapshot_log' && t('newChat.projectHistory.empty')}
          {operation === 'snapshot_show' && t('newChat.projectHistory.noFiles')}
          {operation === 'snapshot_branches' && t('newChat.projectHistory.noBranches')}
        </p>
      )}
      {status === 'ready' && next != null && (
        <div className="flex justify-center py-2">
          <Button
            type="button"
            compact
            size="sm"
            variant="secondary"
            onClick={() => void load(next)}
          >
            {t('newChat.projectHistory.more')}
          </Button>
        </div>
      )}
    </>
  );
}
