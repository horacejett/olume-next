import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { LegacyConnectorReview, LegacyHistoryContinuation as Continuation } from '../../../shared/legacyOlumeImport';

import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';

export function LegacyHistoryContinuation({
  sessionId,
  enabled,
  onOpen,
}: {
  sessionId: string;
  enabled: boolean;
  onOpen: (continuation: Continuation) => void;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<LegacyConnectorReview | null>(null);
  const [choice, setChoice] = useState('');
  const pending = useRef(false);
  const navigation = useRef(0);

  useLayoutEffect(() => () => {
    navigation.current += 1;
  }, [sessionId, enabled]);

  async function continueHistory(connectorSource?: string | null) {
    if (!enabled || pending.current) return;
    const owner = getDataOwnerGeneration();
    const generation = navigation.current;
    const isCurrent = () =>
      navigation.current === generation && isDataOwnerGenerationCurrent(owner);
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = await window.electronAPI.legacyOlumeImport.request({
        action: 'continue-history',
        id: sessionId,
        ...(connectorSource !== undefined ? { connectorSource } : {}),
      });
      if (!isCurrent()) return;
      if (reply.ok && reply.connectorReview) {
        setReview(reply.connectorReview);
        setChoice('');
      } else if (reply.ok && reply.continuation) {
        onOpen(reply.continuation);
      } else {
        const key = !reply.ok && reply.code === 'MODEL_REQUIRED' ? 'continueModelRequired'
          : !reply.ok && reply.code === 'EMPTY_HISTORY' ? 'continueEmptyHistory' : 'continueFailed';
        setError(t(key));
      }
    } catch {
      if (isCurrent()) setError(t('continueFailed'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="px-4 py-3 text-13 text-[var(--text-secondary)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status">{t('readOnly')}</p>
        {enabled && !review && (
          <Button type="button" variant="secondary" loading={busy} onClick={() => void continueHistory()}>
            {t('continueHistory')}
          </Button>
        )}
      </div>
      {enabled && review && (
        <div className="mt-3 space-y-2">
          <label className="block space-y-1">
            <span>{t('continueConnectorReview')}</span>
            {review.sources.length > 0 && (
              <select
                className="h-8 w-full max-w-72 rounded-md border border-border bg-background px-2 text-foreground"
                value={choice}
                disabled={busy}
                onChange={(event) => setChoice(event.target.value)}
              >
                <option value="">{t('continueConnectorSelect')}</option>
                {review.sources.map((source) => <option key={source.id} value={source.id}>{source.label}</option>)}
              </select>
            )}
          </label>
          <div className="flex flex-wrap gap-2">
            {review.sources.length > 0 && (
              <Button type="button" variant="secondary" disabled={!choice} loading={busy} onClick={() => void continueHistory(choice)}>
                {t('continueConnectorConfirm')}
              </Button>
            )}
            <Button type="button" variant="secondary" tone="quiet" disabled={busy} onClick={() => void continueHistory(null)}>
              {t('continueConnectorLater')}
            </Button>
          </div>
        </div>
      )}
      {enabled && error && <p role="alert" className="mt-2">{error}</p>}
    </div>
  );
}
