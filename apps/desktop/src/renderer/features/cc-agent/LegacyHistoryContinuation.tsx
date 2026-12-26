import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { LegacyPiStatus } from '@/components/LegacyPiStatus';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import {
  isLegacyOlumeHistorySession,
  type LegacyHistoryContinuation as Continuation,
  type LegacyPiSummary,
} from '../../../shared/legacyOlumeImport';

export function LegacyHistoryContinuation({
  sessionId,
  enabled: local,
  onOpen,
}: {
  sessionId: string;
  enabled: boolean;
  onOpen: (continuation: Continuation) => void;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const [archiveOwner] = useState(owner.dataOwnerId);
  const enabled = local && owner.dataOwnerId === archiveOwner && isLegacyOlumeHistorySession(sessionId);
  const [busy, setBusy] = useState<'project' | 'default'>();
  const [pi, setPi] = useState<LegacyPiSummary>();
  const [error, setError] = useState('');
  const pending = useRef(false);
  const navigation = useRef(0);

  useLayoutEffect(() => {
    const generation = ++navigation.current;
    setPi(undefined);
    setError('');
    setBusy(undefined);
    pending.current = false;
    if (!enabled) return;
    // 只读查询单条记录。历史摘要暂时不可用时仍能从原入口继续。
    void window.electronAPI.legacyOlumeImport.request({ action: 'inspect-history', id: sessionId })
      .then(reply => {
        if (!reply.ok || navigation.current !== generation || !isDataOwnerGenerationCurrent(owner)) return;
        const receipt = reply.receipts?.find(item => item.id === sessionId);
        if (receipt?.pi && (receipt.state === 'committed' || receipt.state === 'modified')) setPi(receipt.pi);
      })
      .catch(() => { /* 不把读取提示失败当成任务接续失败。 */ });
    return () => { navigation.current++; };
  }, [sessionId, enabled, owner]);

  async function continueHistory(inProject: boolean) {
    if (!enabled || pending.current || !isDataOwnerGenerationCurrent(owner)) return;
    const generation = navigation.current;
    const isCurrent = () => navigation.current === generation && isDataOwnerGenerationCurrent(owner);
    pending.current = true;
    setBusy(inProject ? 'project' : 'default');
    setError('');
    try {
      const directory = inProject ? await window.electronAPI.createProjectFromTask.chooseParent() : null;
      if (!isCurrent() || (inProject && !directory)) return;
      const reply = await window.electronAPI.legacyOlumeImport.request({
        action: 'continue-history',
        id: sessionId,
      });
      if (!isCurrent()) return;
      if (!reply.ok || !reply.continuation?.id || isLegacyOlumeHistorySession(reply.continuation.id)) {
        const key = !reply.ok && reply.code === 'MODEL_REQUIRED' ? 'continueModelRequired'
          : !reply.ok && reply.code === 'EMPTY_HISTORY' ? 'continueEmptyHistory' : 'continueFailed';
        setError(t(key));
        return;
      }

      const task = reply.continuation;
      if (directory) {
        // 绝不移动已有任务。用户打开选择器后，接续信息可能已在另一窗口撤回。
        if (task.reused || !task.pi) {
          toast.warning(t(task.reused ? 'pi.reused' : 'pi.reselect'));
        } else {
          try {
            await window.electronAPI.createProjectFromTask.move(task.id, directory);
          } catch {
            if (isCurrent()) toast.warning(t('pi.reselect'));
          }
          if (!isCurrent()) return;
        }
      }
      if (task.pi === 'text' && !task.reused) toast.info(t('pi.text'), { duration: 5000 });
      onOpen(task);
    } catch {
      if (isCurrent()) setError(t('continueFailed'));
    } finally {
      if (isCurrent()) {
        pending.current = false;
        setBusy(undefined);
      }
    }
  }

  return (
    <div className="px-4 py-3 text-13 text-[var(--text-secondary)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="status" className="min-w-0 flex-[1_1_20rem] space-y-1">
          {pi ? (
            <>
              <LegacyPiStatus pi={pi} />
              <p className="text-[var(--text-secondary-mid)]">
                {t('pi.boundary')} {pi.hasDirectory && t('pi.directory')}
              </p>
            </>
          ) : <p>{t('readOnly')}</p>}
        </div>
        {enabled && (
          <div className="flex min-w-0 flex-wrap gap-2">
            {pi && (
              <Button
                type="button" variant="secondary" disabled={!!busy} loading={busy === 'project'}
                onClick={() => void continueHistory(true)}
              >
                {t('pi.choose')}
              </Button>
            )}
            <Button
              type="button" variant={pi ? 'primary' : 'secondary'} disabled={!!busy} loading={busy === 'default'}
              onClick={() => void continueHistory(false)}
            >
              {t('continueHistory')}
            </Button>
          </div>
        )}
      </div>
      {enabled && error && <p role="alert" className="mt-2">{error}</p>}
    </div>
  );
}
