import { LegacyOlumeAgentHistory } from './LegacyOlumeAgentHistory';
import { LegacyOlumeProviderDrafts } from './LegacyOlumeProviderDrafts';
import { LegacyOlumeScheduleDrafts } from './LegacyOlumeScheduleDrafts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { LegacyPiStatus } from '@/components/LegacyPiStatus';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { Button } from '@/components/ui/button';
import { emitRefresh } from '@/lib/sessionsBus';
import type {
  LegacyImportError,
  LegacyImportPreview,
  LegacyImportReceipt,
  LegacyImportRequest,
  LegacyOlumeImportApi,
} from '../../../shared/legacyOlumeImport.js';
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_ROW_CLASS,
  SETTINGS_ROW_HINT_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from './settingsRowClasses';

function issueKey(code: LegacyImportError | undefined): string {
  if (code === 'DEFAULT_SOURCE_MISSING') return 'defaultMissing';
  if (code === 'SOURCE_TARGET_OVERLAP') return 'overlap';
  if (code === 'SOURCE_CHANGED') return 'changed';
  if (code === 'CANCELLED') return 'cancelled';
  if (code === 'OWNER_CHANGED' || code === 'PREVIEW_EXPIRED') return 'expired';
  if (code === 'TARGET_CHANGED') return 'targetChanged';
  if (code === 'MISSING_FILE' || code === 'SIZE_MISMATCH') return 'attachment';
  if (code === 'PARTIAL_HISTORY' || code === 'TRUNCATED_HISTORY') return 'partial';
  if (code === 'UNSUPPORTED_MESSAGE') return 'unsupported';
  if (code === 'LIMIT_EXCEEDED') return 'limit';
  if (code === 'BUSY') return 'busy';
  return 'failed';
}
interface LegacyImportProps {
  api?: LegacyOlumeImportApi;
  onOpen: (id: string) => void;
}

export function LegacyOlumeImportSection(props: LegacyImportProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  // 切换账号时同时销毁选择、预览、收据和草稿，避免等待异步刷新时显示旧项目名。
  return <OwnerImports key={`${owner.dataOwnerId}:${owner.generation}`} owner={owner} {...props} />;
}

function OwnerImports({
  api: suppliedApi,
  onOpen,
  owner,
}: LegacyImportProps & { owner: DataOwnerGeneration }) {
  const { t, i18n } = useTranslation('legacyOlumeImport');
  const api = useMemo(() => suppliedApi ?? window.electronAPI.legacyOlumeImport, [suppliedApi]);
  const [token, setToken] = useState<string>();
  const [preview, setPreview] = useState<LegacyImportPreview>();
  const [receipts, setReceipts] = useState<LegacyImportReceipt[]>([]);
  const [selected, setSelected] = useState('');
  const [operation, setOperation] = useState<LegacyImportRequest['action']>();
  const busy = operation !== undefined;
  const [error, setError] = useState<LegacyImportError>();
  const alive = useRef(true);
  const currentOwner = () => alive.current && isDataOwnerGenerationCurrent(owner);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  useEffect(() => {
    alive.current = true;
    void api
      .request({ action: 'list' })
      .then((reply) => {
        if (alive.current && isDataOwnerGenerationCurrent(owner)) {
          if (reply.ok)
            setReceipts((current) => [
              ...(reply.receipts ?? []).filter(
                (item) => !current.some((existing) => existing.id === item.id),
              ),
              ...current,
            ]);
          else setError(reply.code);
        }
      })
      .catch(() => {
        if (alive.current && isDataOwnerGenerationCurrent(owner)) setError('IMPORT_FAILED');
      });
    return () => {
      alive.current = false;
      if (tokenRef.current)
        void api.request({ action: 'cancel', token: tokenRef.current }).catch(() => {});
    };
  }, [api, owner]);
  const run = async (request: LegacyImportRequest) => {
    if (!currentOwner()) return;
    setOperation(request.action);
    setError(undefined);
    try {
      let reply = await api.request(request);
      if (!currentOwner()) return;
      const choosingSource = request.action === 'choose' || request.action === 'choose-default';
      if (choosingSource && reply.ok && reply.token) {
        setToken(reply.token);
        tokenRef.current = reply.token;
        setPreview(undefined);
        setSelected('');
        setOperation('scan');
        reply = await api.request({ action: 'scan', token: reply.token });
      }
      if (!currentOwner()) return;
      if (!reply.ok) {
        setError(reply.code);
        if (['SOURCE_CHANGED', 'PREVIEW_EXPIRED', 'OWNER_CHANGED'].includes(reply.code))
          setPreview(undefined);
      } else {
        if (reply.preview) {
          setPreview(reply.preview);
          setSelected(reply.preview.chats.find((chat) => chat.eligible)?.key ?? '');
        }
        if (reply.receipts) {
          setReceipts((current) => [
            ...current.filter((item) => !reply.receipts?.some((next) => next.id === item.id)),
            ...reply.receipts!,
          ]);
          emitRefresh();
        }
      }
    } catch {
      if (currentOwner()) setError('IMPORT_FAILED');
    } finally {
      if (currentOwner()) setOperation(undefined);
    }
  };
  const cancel = async () => {
    if (!token || !currentOwner()) return;
    await api.request({ action: 'cancel', token }).catch(() => {});
    if (!currentOwner()) return;
    setPreview(undefined);
    setError('CANCELLED');
  };
  return (
    <div className="space-y-5 overflow-y-auto p-1 pb-6">
      <div className="space-y-2">
        <h2 className={SETTINGS_SECTION_TITLE_CLASS}>{t('title')}</h2>
        <p className="text-13 leading-relaxed text-[var(--text-secondary)]">{t('description')}</p>
      </div>
      <div className={SETTINGS_CARD_CLASS}>
        <div className={`${SETTINGS_ROW_CLASS} flex-wrap`}>
          <div className="min-w-0 flex-[1_1_14rem] space-y-1">
            <p className="text-13 font-medium">{t('folderTitle')}</p>
            <p className={SETTINGS_ROW_HINT_CLASS}>{t('folderHint')}</p>
          </div>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button
              variant={token ? 'secondary' : 'cta'}
              disabled={busy}
              onClick={() => void run({ action: 'choose-default' })}
            >
              {t('readDefault')}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void run({ action: 'choose' })}>
              {t('choose')}
            </Button>
          </div>
        </div>
        {token && (
          <div className="flex flex-wrap gap-2 px-4 pb-4">
            <Button
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                void run({ action: 'scan', token });
              }}
            >
              {t('rescan')}
            </Button>
            <Button
              disabled={busy || !preview}
              onClick={() => void run({ action: 'export', token })}
            >
              {t('export')}
            </Button>
            {(operation === 'scan' || operation === 'import' || operation === 'import-agent') && (
              <Button onClick={() => void cancel()}>{t('cancel')}</Button>
            )}
          </div>
        )}
      </div>
      {busy && (
        <p role="status" className="text-13 text-[var(--text-secondary)]">
          {t('working')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-13 text-[var(--text-danger)]">
          {t(`issues.${issueKey(error)}`)}
        </p>
      )}
      {preview && (
        <section className="space-y-3" aria-label={t('results')}>
          <h3 className={SETTINGS_SECTION_TITLE_CLASS}>{t('results')}</h3>
          <p className={SETTINGS_ROW_HINT_CLASS}>
            {t('summary', {
              count: preview.report.items.length,
              bytes: Math.ceil(preview.report.bytesRead / 1024),
            })}
          </p>
          {!preview.report.inventoryComplete && (
            <p role="status" className="text-13 text-[var(--text-secondary)]">
              {t('incomplete')}
            </p>
          )}
          <fieldset aria-label={t('selectHistory')} className={SETTINGS_CARD_CLASS} disabled={busy}>
            {preview.chats.length === 0 && (
              <p className="p-4 text-13 text-[var(--text-secondary)]">{t('empty')}</p>
            )}
            {preview.chats.map((chat, index) => (
              <label key={chat.key} className={`${SETTINGS_ROW_CLASS} cursor-pointer`}>
                <div className="flex min-w-0 items-start gap-3">
                  <input
                    type="radio"
                    name="legacy-history"
                    value={chat.key}
                    checked={selected === chat.key}
                    disabled={!chat.eligible}
                    onChange={() => setSelected(chat.key)}
                    className="mt-1 accent-[var(--text-primary)]"
                  />
                  <div className="min-w-0 space-y-1">
                    <p className="text-13 font-medium">
                      {chat.title || t('history', { number: index + 1 })}
                    </p>
                    {chat.createdAt !== undefined && (
                      <time
                        className={SETTINGS_ROW_HINT_CLASS}
                        dateTime={new Date(chat.createdAt).toISOString()}
                      >
                        {new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(
                          chat.createdAt,
                        )}
                      </time>
                    )}
                    <p className={SETTINGS_ROW_HINT_CLASS}>
                      {chat.eligible
                        ? t('counts', { messages: chat.messages, attachments: chat.attachments })
                        : t(`issues.${issueKey(chat.reasons[0])}`)}
                    </p>
                  </div>
                </div>
              </label>
            ))}
          </fieldset>
          {preview.chats.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="cta"
                disabled={busy || !selected || !token}
                onClick={() => token && void run({ action: 'import', token, key: selected })}
              >
                {t('import')}
              </Button>
              <p className={SETTINGS_ROW_HINT_CLASS}>{t('scope')}</p>
            </div>
          )}
        </section>
      )}
      {preview && (
        <LegacyOlumeAgentHistory
          candidates={preview.agents}
          disabled={busy || !token}
          onImport={(key) => token && void run({ action: 'import-agent', token, key })}
        />
      )}
      <LegacyOlumeProviderDrafts
        api={api}
        token={token}
        candidates={preview?.providers}
        disabled={busy}
      />
      <LegacyOlumeScheduleDrafts
        api={api}
        token={token}
        candidates={preview?.schedules}
        disabled={busy}
      />
      {receipts.length > 0 && (
        <section className="space-y-3" aria-label={t('imports')}>
          <h3 className={SETTINGS_SECTION_TITLE_CLASS}>{t('imports')}</h3>
          {receipts.some((item) => item.kind === 'agent' && item.state === 'committed' && !item.pi) && (
            <p className="text-13 leading-relaxed text-[var(--text-secondary-mid)]">{t('pi.upgradeHint')}</p>
          )}
          <div className={SETTINGS_CARD_CLASS}>
            {receipts.map((receipt, index) => (
              <div key={receipt.id} className={`${SETTINGS_ROW_CLASS} flex-wrap`}>
                <div className="min-w-0 flex-[1_1_14rem] space-y-1">
                  <p className="text-13 font-medium">
                    {receipt.kind === 'agent'
                      ? t('agents.unnamed', { number: index + 1 })
                      : t('imported', { number: index + 1 })}{' '}
                    · {t(`states.${receipt.state}`)}
                  </p>
                  <p className={SETTINGS_ROW_HINT_CLASS}>
                    {t('counts', { messages: receipt.messages, attachments: receipt.attachments })}
                  </p>
                  {receipt.pi && receipt.state !== 'undone' && <LegacyPiStatus pi={receipt.pi} />}
                  {receipt.piUpgrade === true && (
                    <p className="text-12 leading-relaxed text-[var(--text-secondary-mid)]">{t('pi.undoHint')}</p>
                  )}
                </div>
                {receipt.piUpgrade === true && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void run({ action: 'undo-pi-upgrade', id: receipt.id })}
                  >
                    {t('pi.undo')}
                  </Button>
                )}
                {receipt.state === 'committed' && (
                  <Button disabled={busy} onClick={() => { if (currentOwner()) onOpen(receipt.id); }}>
                    {t('open')}
                  </Button>
                )}
                {(receipt.state === 'committed' || receipt.state === 'interrupted') && (
                  <Button
                    disabled={busy}
                    onClick={() => void run({ action: 'undo', id: receipt.id })}
                  >
                    {t('undo')}
                  </Button>
                )}
              </div>
            ))}
          </div>
          <p className={SETTINGS_ROW_HINT_CLASS}>{t('undoHint')}</p>
        </section>
      )}
    </div>
  );
}
