// Copyright 2026 XD Inc. Apache-2.0.
// Adapted from makecindy/cindy v0.1.206 PluginEngineProviders (ModelRow, EngineModels).
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

import {
  PLUGIN_ENGINE_NAME_MAX,
  isPluginEngineEffort,
  type PluginEngineModel,
  type PluginEnginePrefsInput,
  type PluginEngineView,
} from '../../../shared/pluginEngines';

type Patch = Omit<PluginEnginePrefsInput, 'key' | 'ownerStamp'>;

export function LocalPluginEnginePreferences({ engine }: { engine: PluginEngineView }) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const [pending, setPending] = useState<typeof owner>();
  const [failed, setFailed] = useState<typeof owner>();
  const [draft, setDraft] = useState<{ owner: typeof owner; key: string; name: string }>();
  const name = draft?.owner === owner && draft.key === engine.key ? draft.name : engine.name;
  const busy = pending === owner;
  const off = engine.disabledModels ?? [];
  const total = engine.models.length + off.length;

  async function save(patch: Patch) {
    if (busy || !isDataOwnerGenerationCurrent(owner)) return;
    setPending(owner);
    setFailed(undefined);
    try {
      await window.electronAPI.maker.setPluginEnginePrefs({
        key: engine.key, ...patch, ownerStamp: { dataOwnerId: owner.dataOwnerId, ownerGeneration: owner.generation },
      });
      if (isDataOwnerGenerationCurrent(owner) && patch.name !== undefined) setDraft(undefined);
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) setFailed(owner);
    } finally {
      setPending(prior => prior === owner ? undefined : prior);
    }
  }

  function renderRow(model: PluginEngineModel, enabled: boolean) {
    const displayName = model.displayName || model.id;
    const saved = engine.modelEfforts?.[model.id];
    return (
      <li
        key={model.id}
        data-plugin-engine-model={model.id}
        className="flex flex-wrap items-center gap-3 rounded-lg py-2 text-13"
        style={{ color: enabled ? 'var(--text-primary)' : 'var(--text-secondary)' }}
      >
        <span className="min-w-0 flex-1 basis-32">
          <span className="block break-words">{displayName}</span>
          {model.id !== displayName && (
            <span className="block break-all text-12 font-normal text-[var(--text-tertiary)]">{model.id}</span>
          )}
        </span>
        <div className="flex max-w-full items-center gap-3">
          {!!model.efforts?.length && (
            <Select
              label={t('settings.providers.models.advanced.defaultEffort') + ' · ' + displayName}
              value={saved && model.efforts.includes(saved) ? saved : 'default'}
              disabled={busy}
              options={[
                { value: 'default', label: t('settings.pluginEngine.pluginDefault') },
                ...model.efforts.map(value => ({ value, label: t('effortLevels.' + value) })),
              ]}
              onValueChange={value => {
                if (value === 'default' || isPluginEngineEffort(value)) {
                  void save({ modelEffort: { id: model.id, effort: value === 'default' ? null : value } });
                }
              }}
            />
          )}
          <Switch
            checked={enabled}
            disabled={busy}
            aria-label={t('settings.pluginEngine.modelSwitchAria', { model: displayName })}
            onCheckedChange={next => void save({ models: { ids: [model.id], disabled: !next } })}
          />
        </div>
      </li>
    );
  }

  return (
    <div className="mt-5 flex flex-col gap-3 border-t pt-4 text-13">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={event => {
          event.preventDefault();
          if (name !== engine.name) void save({ name: name.trim() || null });
        }}
      >
        <span>{t('settings.pluginEngine.displayName')}</span>
        <Input
          ariaLabel={t('settings.pluginEngine.displayName')}
          size="sm" className="min-w-0 flex-1 basis-36" maxLength={PLUGIN_ENGINE_NAME_MAX}
          value={name} placeholder={engine.declaredName ?? engine.name} disabled={busy}
          onChange={value => setDraft({ owner, key: engine.key, name: value })}
        />
        <Button type="submit" variant="secondary" disabled={busy || name === engine.name}>
          {t('settings.pluginEngine.saveName')}
        </Button>
      </form>
      <label className="flex min-h-8 items-center justify-between gap-3">
        {t('settings.providers.menu.enableProvider')}
        <Switch checked={!engine.suspended} disabled={busy} onCheckedChange={next => void save({ suspended: !next })} />
      </label>
      <label className="flex min-h-8 items-center justify-between gap-3">
        {t('settings.providers.menu.showProvider')}
        <Switch checked={!engine.hidden} disabled={busy} onCheckedChange={next => void save({ hidden: !next })} />
      </label>
      {failed === owner && <p role="alert" className="text-[var(--error-fg)]">{t('settings.pluginEngine.saveFailed')}</p>}
      {total > 0 && (
        <div className="border-t pt-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">{t('settings.providers.remote.modelsTitle')}</span>
            <span className="text-12 tabular-nums text-[var(--text-tertiary)]">
              {t('settings.providers.models.modelCount', { count: engine.models.length })}
            </span>
          </div>
          <ul data-testid="plugin-engine-models">
            {engine.models.map(model => renderRow(model, true))}
          </ul>
          {off.length > 0 && (
            <div role="group" aria-label={t('settings.providers.models.disabledGroup')}>
              <span className="block pt-2 text-12 font-medium text-[var(--text-secondary)]">
                {t('settings.providers.models.disabledGroup')}
              </span>
              <ul data-testid="plugin-engine-models-off">
                {off.map(model => renderRow(model, false))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
