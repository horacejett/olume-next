import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Layers, Pencil, Trash2, Unlink } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button } from '@/components/ui/button';
import { useOptionalConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { toast } from '@/lib/toast';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { previewModelGroup, refreshModelGroups, saveModelGroups, useModelGroups } from '@/features/model-groups/modelGroupsClient';
import type { BotHarness, BotModelRoute } from '../../../shared/botModelChain';
import {
  MODEL_GROUP_LIMITS, modelGroupRouteEffort, sanitizeLocalCustomModelGroupSelection,
  type ModelGroupCandidate, type ModelGroupRoute, type ModelGroupSelection, type ModelGroupsConfig,
} from '../../../shared/modelGroups';
import { useBotTranslation } from './botPronounContext';

interface PickerRow {
  selection: ModelGroupSelection;
  name: string;
  note?: string;
  hint: string;
  hintWithoutEffort: string;
  effortLabel?: string;
  parent?: { id: string; name: string };
}

export function buildModelGroupPickerRows(config: ModelGroupsConfig, t: TFunction, deviceId?: string): PickerRow[] {
  return config.routes.filter((route) => !route.hidden).map((route) => {
    const effort = modelGroupRouteEffort(route);
    const effortLabel = effort ? t(`effortLevels.${effort}`, { defaultValue: effort }) : undefined;
    const baseParts = [
      t('modelGroups.sourceCount', { count: route.candidates.length }),
      t(`modelGroups.strategy.${route.strategy}.title`),
    ];
    const note = !route.parent && route.note ? route.note.replace(/\s+/g, ' ').trim() : undefined;
    return {
      selection: { type: 'route', id: route.id, ...(deviceId ? { deviceId } : {}) },
      name: route.name,
      ...(note ? { note } : {}),
      hint: [...baseParts, effortLabel].filter(Boolean).join(' · '),
      hintWithoutEffort: baseParts.filter(Boolean).join(' · '),
      ...(effortLabel ? { effortLabel } : {}),
      ...(route.parent ? { parent: route.parent } : {}),
    };
  });
}

// 复用当前桌面的首选及备用模型编辑器，按用户已确认的来源顺序建组。
function localCandidates(routes: readonly BotModelRoute[]): ModelGroupCandidate[] {
  return routes.flatMap(route => {
    if (!route.providerId || !route.model || route.agentDeviceId || route.modelGroup) return [];
    return [{
      agentKind: route.harness === 'claude' ? 'cc' : route.harness,
      providerId: route.providerId,
      model: route.model,
      ...(route.effort ? { effort: route.effort } : {}),
    }];
  });
}

export function BotModelGroupPicker({ routes, disabled, vendors, onChange }: {
  routes: readonly BotModelRoute[];
  disabled: boolean;
  vendors: readonly ('pi' | 'cc' | 'codex')[];
  onChange: (patch: Partial<BotModelRoute>) => void;
}) {
  const { t } = useBotTranslation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const dialog = useOptionalConfirmDialog();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { config, loaded, loadFailed } = useModelGroups();
  const currentId = routes[0]?.modelGroup;
  const rows = buildModelGroupPickerRows(config, t).filter(row => sanitizeLocalCustomModelGroupSelection(row.selection));
  const chosen = rows.find(row => row.selection.id === currentId);
  const candidates = localCandidates(routes);
  const canSave = routes.length > 0 && candidates.length === routes.length;
  const pickSeq = useRef(0);
  const latest = useRef({ onChange, disabled, routes });
  latest.current = { onChange, disabled, routes };
  useEffect(() => {
    const off = subscribeDataOwnerGeneration(() => {
      pickSeq.current += 1;
      setPending(false);
      setName('');
      setEditing(null);
      setError('');
      setOpen(false);
    });
    return () => { off(); pickSeq.current += 1; };
  }, []);

  async function pickGroup(selection: ModelGroupSelection, groupName: string) {
    const owner = getDataOwnerGeneration();
    const seq = ++pickSeq.current;
    setPending(true);
    setError('');
    const result = await previewModelGroup(selection);
    if (seq !== pickSeq.current) return;
    setPending(false);
    if (!isDataOwnerGenerationCurrent(owner) || latest.current.disabled
      || JSON.stringify(latest.current.routes) !== JSON.stringify(routes)) return;
    if (result?.outcome !== 'routed' || result.route.agentKind === 'acp' || !vendors.includes(result.route.agentKind)) {
      setError(t('modelGroups.picker.chooseUnavailable', { name: groupName }));
      return;
    }
    const { route } = result;
    const harness: BotHarness = result.route.agentKind === 'cc' ? 'claude' : result.route.agentKind;
    latest.current.onChange({
      harness,
      model: route.model,
      providerId: route.providerId,
      effort: route.effort ?? '',
      fastMode: false,
      agentDeviceId: null,
      modelGroup: selection.id,
    });
    setOpen(false);
  }

  async function saveRoute() {
    if ((!editing && !canSave) || !name.trim() || pending || disabled) return;
    const owner = getDataOwnerGeneration();
    const seq = ++pickSeq.current;
    const route: ModelGroupRoute = {
      id: editing ?? crypto.randomUUID(),
      name: name.trim(),
      strategy: 'order',
      candidates,
    };
    setPending(true);
    setError('');
    try {
      await saveModelGroups(latest => ({
        ...latest,
        routes: editing
          ? latest.routes.map(current => current.id === editing ? { ...current, name: route.name } : current)
          : [...latest.routes, route],
      }));
      if (seq !== pickSeq.current || !isDataOwnerGenerationCurrent(owner)) return;
      setName('');
      setEditing(null);
    } catch {
      if (seq === pickSeq.current && isDataOwnerGenerationCurrent(owner)) setError(t('modelGroups.settings.saveFailed'));
    } finally {
      if (seq === pickSeq.current) setPending(false);
    }
  }

  async function removeRoute(row: PickerRow) {
    if (!dialog || disabled || pending) return;
    const owner = getDataOwnerGeneration();
    if (!await dialog.confirm({
      title: t('modelGroups.settings.deleteRouteConfirmTitle', { name: row.name }),
      description: t('modelGroups.settings.deleteRouteConfirmDescription'),
      confirmText: t('modelGroups.settings.delete'),
      cancelText: t('modelGroups.settings.cancel'),
      confirmVariant: 'destructive',
    }) || !isDataOwnerGenerationCurrent(owner)) return;
    try {
      await saveModelGroups(latest => ({ ...latest, routes: latest.routes.filter(item => item.id !== row.selection.id) }));
      if (isDataOwnerGenerationCurrent(owner) && !latest.current.disabled
        && latest.current.routes[0]?.modelGroup === row.selection.id) {
        latest.current.onChange({ modelGroup: undefined });
      }
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t('modelGroups.settings.saveFailed'));
    }
  }

  return (
    <Popover open={open} onOpenChange={next => {
      if (next && disabled) return;
      if (next) void refreshModelGroups();
      else { pickSeq.current += 1; setPending(false); setName(''); setEditing(null); }
      setError('');
      setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <Button compact variant="secondary" tone="quiet" type="button" size="sm"
          className="max-w-full" disabled={disabled} aria-label={t('modelGroups.title')}>
          <Layers size={14} />
          <span className="truncate">{chosen?.name ?? t('modelGroups.title')}</span>
          <ChevronDown size={12} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] space-y-3" aria-label={t('modelGroups.title')}>
        <p className="text-13 font-medium">{t('modelGroups.title')}</p>
        {loadFailed ? (
          <button type="button" className="text-12 underline" onClick={() => void refreshModelGroups()}>{t('bots.modelChain.retryGroup')}</button>
        ) : null}
        <div className="max-h-56 space-y-1 overflow-y-auto" aria-busy={pending || !loaded}>
          {rows.map(row => (
            <div key={row.selection.id} className="flex min-w-0 items-center gap-1">
              <button type="button" disabled={pending || disabled || !!editing}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--surface-hover)]"
                aria-pressed={currentId === row.selection.id}
                onClick={() => void pickGroup(row.selection, row.name)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-13">{row.name}</span>
                  <span className="block text-12 text-[var(--text-secondary)]">{row.hint}</span>
                </span>
                {currentId === row.selection.id && <Check size={14} />}
              </button>
              <Button type="button" compact size="sm" variant="secondary" tone="quiet" disabled={pending || disabled}
                aria-label={t('modelGroups.settings.rename', { name: row.name })}
                onClick={() => { setEditing(row.selection.id); setName(row.name); setError(''); }}>
                <Pencil size={13} />
              </Button>
              {dialog && <Button type="button" compact size="sm" variant="secondary" tone="quiet" disabled={pending || disabled || !!editing}
                aria-label={t('modelGroups.settings.deleteRouteConfirmTitle', { name: row.name })}
                onClick={() => void removeRoute(row)}>
                <Trash2 size={13} />
              </Button>}
            </div>
          ))}
        </div>
        {currentId && !editing ? (
          <Button type="button" disabled={pending || disabled} compact size="sm" variant="secondary" tone="quiet"
            onClick={() => { onChange({ modelGroup: undefined }); setOpen(false); }}>
            <Unlink size={14} />{t('bots.modelChain.detachGroup')}
          </Button>
        ) : canSave || editing ? (
          <div className="space-y-2">
            {!editing && <p className="text-12 text-[var(--text-secondary)]">{t('bots.modelChain.groupHint')}</p>}
            <Input key={editing ?? 'new'} autoFocus={!!editing} size="sm" ariaLabel={t('modelGroups.settings.name')} placeholder={t('modelGroups.settings.name')}
              value={name} onChange={setName} disabled={!loaded || pending || disabled}
              maxLength={MODEL_GROUP_LIMITS.name} onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void saveRoute();
              }} />
            <Button type="button" compact size="sm" variant="secondary" onClick={() => void saveRoute()}
              disabled={!loaded || pending || disabled || !name.trim()}>{t(editing ? 'modelGroups.settings.save' : 'bots.modelChain.saveGroup')}</Button>
            {editing && <Button type="button" compact size="sm" variant="secondary" tone="quiet" disabled={pending}
              onClick={() => { setEditing(null); setName(''); setError(''); }}>{t('modelGroups.settings.cancel')}</Button>}
          </div>
        ) : <p className="text-12 text-[var(--text-secondary)]">{t('bots.modelChain.chooseLocal')}</p>}
        {error && <p role="alert" className="text-12 text-[var(--text-danger)]">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}
