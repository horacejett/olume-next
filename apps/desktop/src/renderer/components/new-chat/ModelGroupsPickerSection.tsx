import { useEffect, useRef } from 'react';
import { Sparkles } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { COMPOSER_MENU_ROW, menuRowAttrs } from '@/components/ui/menu-row';
import { cn } from '@/lib/utils';
import { modelGroupRouteEffort, type ModelGroupSelection, type ModelGroupsConfig } from '../../../shared/modelGroups';

export interface ModelGroupsPickerProps {
  config: ModelGroupsConfig;
  active: ModelGroupSelection | null;
  managedMeta?: import('../../../shared/modelGroups').ModelGroupSessionBindingView | null;
  onDetach?(): Promise<boolean>;
  detachDisabled?: boolean;
  onSelect(selection: ModelGroupSelection | null): void | boolean | Promise<void | boolean>;
}

export function isModelGroupSelected(active: ModelGroupSelection | null | undefined, row: ModelGroupSelection): boolean {
  return !!active && active.type === row.type && active.id === row.id && (active.deviceId ?? null) === (row.deviceId ?? null);
}

interface PickerRow {
  selection: ModelGroupSelection;
  name: string;
  note?: string;
  hint: string;
  hintWithoutEffort: string;
  effortLabel?: string;
  parent?: { id: string; name: string };
}

export function useModelGroupPickerRows(config: ModelGroupsConfig, deviceId?: string): PickerRow[] {
  const { t } = useTranslation();
  return buildModelGroupPickerRows(config, t, deviceId);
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

function matches(rows: readonly PickerRow[], query: string): PickerRow[] {
  const needle = query.trim().toLowerCase();
  return needle ? rows.filter((row) => `${row.name} ${row.note ?? ''} ${row.hint}`.toLowerCase().includes(needle)) : [...rows];
}

export function matchModelGroupRows(rows: readonly PickerRow[], query: string): number {
  return matches(rows, query).length;
}

export function ModelGroupIcon({ size }: { size: number }) {
  return <Sparkles size={size} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />;
}

export function ModelGroupsPickerSection({ picker, query, onPicked }: {
  picker: ModelGroupsPickerProps;
  query: string;
  onPicked(): void;
}) {
  const { t } = useTranslation();
  const mountedRef = useRef(false);
  const selectionInFlight = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const rows = matches(useModelGroupPickerRows(picker.config), query);
  const applyChoice = async (selection: ModelGroupSelection | null) => {
    if (selectionInFlight.current) return;
    selectionInFlight.current = true;
    try {
      const applied = await (selection ? picker.onSelect(selection) : picker.onDetach?.());
      if (applied !== false && mountedRef.current) onPicked();
    } catch {
      return;
    } finally {
      selectionInFlight.current = false;
    }
  };
  if (!rows.length) return null;
  const title = t('modelGroups.title');
  return (
    <div role="group" aria-label={title}>
      {picker.onDetach && picker.managedMeta && (
        <div
          data-model-group-managed-banner
          className="mx-2 mb-1 mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle,var(--bg-subtle))] px-2.5 py-1.5 text-12 text-[var(--text-secondary)]"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <ModelGroupIcon size={13} />
            <span className="min-w-0 truncate">
              {t('modelGroups.picker.managedBy', { name: picker.managedMeta.routeName })}
            </span>
          </span>
          <button
            type="button"
            data-model-group-detach
            disabled={picker.detachDisabled}
            onClick={() => void applyChoice(null)}
            className="shrink-0 rounded px-1.5 py-0.5 text-11 font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:text-[var(--text-tertiary)]"
          >
            {t('modelGroups.picker.detach')}
          </button>
        </div>
      )}
      <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-12 font-medium leading-[1.33] text-[var(--cmd-palette-item-meta,var(--text-tertiary))]">
        <span title={title} className="truncate">{title}</span>
      </div>
      {rows.map((row) => {
        const selected = isModelGroupSelected(picker.active, row.selection);
        const choose = () => void applyChoice(row.selection);
        return (
          <div
            key={row.selection.id}
            role="option"
            aria-selected={selected}
            tabIndex={0}
            data-model-group={`${row.selection.type}:${row.selection.id}`}
            data-state={selected ? 'checked' : undefined}
            {...menuRowAttrs()}
            onClick={choose}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              choose();
            }}
            className={cn(
              COMPOSER_MENU_ROW,
              'group/row flex w-full cursor-pointer flex-col px-3 py-2',
              selected && 'bg-sidebar-item-hover data-[menu-active]:bg-transparent',
            )}
          >
            <div className="flex items-center gap-2">
              <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                <ModelGroupIcon size={16} />
              </span>
              <span title={row.name} className="min-w-0 truncate font-medium leading-5">{row.name}</span>
            </div>
            {row.hint && (
              <div title={row.hint} className="min-w-0 max-w-[36ch] truncate pl-[26px] pt-px text-12 font-normal leading-[1.4] text-[var(--text-secondary)]">
                {row.hint}
              </div>
            )}
            {row.note && (
              <div
                data-model-group-note
                title={row.note}
                className="min-w-0 max-w-[36ch] truncate pl-[26px] pt-px text-12 font-normal leading-[1.4] text-[var(--text-tertiary)]"
              >
                {row.note}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
