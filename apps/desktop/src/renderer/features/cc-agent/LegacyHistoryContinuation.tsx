import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';

type Continuation = { id: string; truncated: boolean };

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
  const pending = useRef(false);
  const navigation = useRef(0);

  useLayoutEffect(() => () => {
    navigation.current += 1;
  }, [sessionId, enabled]);

  async function continueHistory() {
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
      });
      if (!isCurrent()) return;
      if (reply.ok && reply.continuation) {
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
        {enabled && (
          <Button type="button" variant="secondary" loading={busy} onClick={continueHistory}>
            {t('continueHistory')}
          </Button>
        )}
      </div>
      {enabled && error && <p role="alert" className="mt-2">{error}</p>}
    </div>
  );
}
