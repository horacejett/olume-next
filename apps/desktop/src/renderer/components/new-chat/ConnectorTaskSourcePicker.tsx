import { useEffect, useState, useSyncExternalStore } from 'react';
import { Database } from 'lucide-react';
import { toast } from '@/lib/toast';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { useStableTranslation } from '@/hooks/useStableTranslation';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ConnectorTaskSourceState } from '../../../shared/connectorTaskSources';

export interface ConnectorDraftSource {
  choice: string | null;
  select: (choice: string | null) => void;
}

export function ConnectorTaskSourcePicker({ sessionId, disabled, draft }: {
  sessionId: string | null;
  disabled: boolean;
  draft?: ConnectorDraftSource;
}) {
  const { t } = useStableTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const [snapshot, setSnapshot] = useState<{ owner: typeof owner; state: ConnectorTaskSourceState | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const state = snapshot?.owner === owner ? snapshot.state : null;
  const remember = (result: ConnectorTaskSourceState | null) => {
    if (isDataOwnerGenerationCurrent(owner)) setSnapshot({ owner, state: result });
  };

  useEffect(() => {
    let active = true;
    const api = window.electronAPI?.ghosts?.connectorTaskSource;
    if (api) void api(sessionId).then((result) => {
      if (active && isDataOwnerGenerationCurrent(owner)) setSnapshot({ owner, state: result });
    }).catch(() => {});
    return () => { active = false; };
  }, [owner, sessionId]);

  if (!state || (!state.sources.length && !state.selectionUnavailable && !draft?.choice)) return null;
  const copy = 'settings.ghosts.connectorTaskSource';
  const label = t(`${copy}.label`);
  const selectedId = draft ? draft.choice : state.selectedId;
  const currentSource = state.sources.find((source) => source.id === selectedId && source.state === 'connected');
  const unavailable = state.selectionUnavailable || (selectedId !== null && !currentSource);
  const selected = unavailable ? t(`${copy}.unavailable`) : currentSource?.label ?? t(`${copy}.automatic`);

  async function choose(value: string) {
    if (draft) {
      draft.select(value || null);
      return;
    }
    if (!sessionId) return;
    setSaving(true);
    try {
      remember(await window.electronAPI.ghosts.connectorTaskSource(sessionId, value || null));
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t(`${copy}.saveFailed`));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DropdownMenu onOpenChange={(open) => {
      if (open) void window.electronAPI.ghosts.connectorTaskSource(sessionId).then(remember).catch(() => {
        if (isDataOwnerGenerationCurrent(owner)) toast.error(t(`${copy}.loadFailed`));
      });
    }}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`${label} · ${selected}`} title={`${label} · ${selected}`}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          disabled={disabled || saving}>
          <Database size={16} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={unavailable ? undefined : selectedId ?? ''}
          onValueChange={(value) => { void choose(value); }}>
          <DropdownMenuRadioItem value="">{t(`${copy}.automatic`)}</DropdownMenuRadioItem>
          {state.sources.map((source) => (
            <DropdownMenuRadioItem key={source.id} value={source.id} disabled={source.state !== 'connected'}>
              {source.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
