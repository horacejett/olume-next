import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CustomProviderConfig } from '@cindy/model-providers';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import { Button } from '@/components/ui/button';
import { SettingsTextInput } from './SettingsTextInput';
import { ProviderConnectionDialog } from './ProviderConnectionDialog';
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_ROW_CLASS,
  SETTINGS_ROW_HINT_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from './settingsRowClasses';
import type {
  LegacyImportRequest,
  LegacyOlumeImportApi,
  LegacyProviderCandidate,
  LegacyProviderDraft,
} from '../../../shared/legacyOlumeImport';

export function LegacyOlumeProviderDrafts({
  api,
  candidates = [],
  token,
  disabled = false,
}: {
  api: LegacyOlumeImportApi;
  candidates?: LegacyProviderCandidate[];
  token?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const [drafts, setDrafts] = useState<LegacyProviderDraft[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ draft: LegacyProviderDraft; name: string }>();
  const [prefill, setPrefill] = useState<CustomProviderConfig>();
  const sequence = useRef(0);
  const owner = useRef(getDataOwnerGeneration());
  const alive = useRef(true);
  const selectedKey = candidates.some((item) => item.key === selected && item.eligible)
    ? selected
    : candidates.find((item) => item.eligible)?.key;
  const run = async (request: LegacyImportRequest) => {
    const turn = ++sequence.current;
    const stamp = getDataOwnerGeneration();
    if (!isDataOwnerGenerationCurrent(owner.current)) return;
    setBusy(true);
    setError('');
    const current = () =>
      alive.current && turn === sequence.current && isDataOwnerGenerationCurrent(stamp);
    try {
      const reply = await api.request(request);
      if (!current()) return;
      if (!reply.ok) {
        const issue = {
          TARGET_CHANGED: 'targetChanged',
          SOURCE_CHANGED: 'changed',
          OWNER_CHANGED: 'expired',
          PREVIEW_EXPIRED: 'expired',
        } as const;
        setError(issue[reply.code as keyof typeof issue] ?? 'failed');
      } else {
        if (reply.providerDrafts)
          setDrafts((previous) => [
            ...previous.filter(
              (item) => !reply.providerDrafts!.some((next) => next.id === item.id),
            ),
            ...reply.providerDrafts!,
          ]);
        if (reply.providerConfig) setPrefill(reply.providerConfig);
        if (request.action === 'rename-provider') setEditing(undefined);
      }
    } catch {
      if (current()) setError('failed');
    } finally {
      if (current()) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void run({ action: 'list-providers' });
    return () => {
      alive.current = false;
      ++sequence.current;
    };
  }, [api]);
  if (!isDataOwnerGenerationCurrent(owner.current)) return null;
  return (
    <section className="space-y-3" aria-label={t('providers.title')}>
      <h3 className={SETTINGS_SECTION_TITLE_CLASS}>{t('providers.title')}</h3>
      <p className={SETTINGS_ROW_HINT_CLASS}>{t('providers.hint')}</p>
      {error && (
        <p role="alert" className="text-13 text-[var(--text-danger)]">
          {t(`issues.${error}`)}
        </p>
      )}
      {candidates.length > 0 && (
        <>
          <fieldset
            aria-label={t('providers.select')}
            className={SETTINGS_CARD_CLASS}
            disabled={busy || disabled}
          >
            {candidates.map((item, index) => (
              <label key={item.key} className={`${SETTINGS_ROW_CLASS} block`}>
                <div className="flex gap-3">
                  <input
                    type="radio"
                    name="legacy-provider"
                    checked={selectedKey === item.key}
                    disabled={!item.eligible}
                    onChange={() => setSelected(item.key)}
                    className="mt-1 accent-[var(--text-primary)]"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-13 font-medium break-words">
                      {item.name ||
                        (item.drawingSource
                          ? t(`providers.drawing.${item.drawingSource}`)
                          : t('providers.unnamed', { number: index + 1 }))}
                    </p>
                    <p className={`${SETTINGS_ROW_HINT_CLASS} break-all`}>
                      {item.protocol} {item.baseUrl}
                    </p>
                    <p className={SETTINGS_ROW_HINT_CLASS}>
                      {item.eligible ? t('providers.compatible') : t('providers.blocked')}
                    </p>
                    {item.wasDrawingDefault && (
                      <p className={SETTINGS_ROW_HINT_CLASS}>{t('providers.drawing.wasDefault')}</p>
                    )}
                    {item.sourceVersion && (
                      <p className={SETTINGS_ROW_HINT_CLASS}>
                        {t('providers.sourceVersion', { version: item.sourceVersion })}
                      </p>
                    )}
                    {item.reasons.map((reason) => (
                      <p key={reason} className={SETTINGS_ROW_HINT_CLASS}>
                        {t(`providers.reasons.${reason}`)}
                      </p>
                    ))}
                    <details className={SETTINGS_ROW_HINT_CLASS}>
                      <summary className="cursor-pointer py-1">
                        {t('providers.models', { count: item.models.length })}
                      </summary>
                      <ul className="space-y-1 py-2">
                        {item.models.map((model, i) => (
                          <li key={i} className="break-all">
                            {model.name} · {model.id} ·{' '}
                            {t(model.wasEnabled ? 'providers.wasOn' : 'providers.wasOff')}
                            {model.destination &&
                              ` · ${t(`providers.destination.${model.destination}`)}`}
                            {model.supportsImageInput !== undefined &&
                              ` · ${t(model.supportsImageInput ? 'providers.imageInputOn' : 'providers.imageInputOff')}`}
                          </li>
                        ))}
                      </ul>
                    </details>
                    <p className={SETTINGS_ROW_HINT_CLASS}>
                      {t('providers.omitted')}:{' '}
                      {item.omitted.map((field) => t(`providers.fields.${field}`)).join(' · ')}
                    </p>
                  </div>
                </div>
              </label>
            ))}
          </fieldset>
          <Button
            variant="cta"
            disabled={busy || disabled || !token || !selectedKey}
            onClick={() =>
              token &&
              selectedKey &&
              void run({ action: 'import-provider', token, key: selectedKey })
            }
          >
            {t('providers.import')}
          </Button>
        </>
      )}
      {drafts.length > 0 && (
        <div className={SETTINGS_CARD_CLASS}>
          {drafts.map((draft) => (
            <div key={draft.id} className={`${SETTINGS_ROW_CLASS} flex-wrap gap-3`}>
              <div className="min-w-0 w-full space-y-1 sm:w-auto sm:flex-1">
                <p className="text-13 font-medium break-words">
                  {draft.candidate.name} · {t(`providers.states.${draft.state}`)}
                </p>
                <p className={`${SETTINGS_ROW_HINT_CLASS} break-all`}>
                  {draft.candidate.protocol} {draft.candidate.baseUrl}
                </p>
              </div>
              {['draft', 'modified'].includes(draft.state) && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy || disabled}
                    onClick={() =>
                      void run({ action: 'open-provider', id: draft.id, revision: draft.revision })
                    }
                  >
                    {t('providers.configure')}
                  </Button>
                  <Button
                    disabled={busy || disabled}
                    onClick={() => setEditing({ draft, name: draft.candidate.name ?? '' })}
                  >
                    {t('providers.rename')}
                  </Button>
                </div>
              )}
              {['draft', 'interrupted'].includes(draft.state) && (
                <Button
                  disabled={busy || disabled}
                  onClick={() =>
                    void run({ action: 'undo-provider', id: draft.id, revision: draft.revision })
                  }
                >
                  {t('providers.undo')}
                </Button>
              )}
              {editing?.draft.id === draft.id && (
                <form
                  className="flex w-full flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run({
                      action: 'rename-provider',
                      id: draft.id,
                      revision: editing.draft.revision,
                      name: editing.name,
                    });
                  }}
                >
                  <SettingsTextInput
                    aria-label={t('providers.name')}
                    value={editing.name}
                    maxLength={60}
                    onChange={(name) => setEditing({ ...editing, name })}
                  />
                  <Button type="submit" disabled={busy || disabled || !editing.name.trim()}>
                    {t('providers.saveName')}
                  </Button>
                  <Button type="button" onClick={() => setEditing(undefined)}>
                    {t('cancel')}
                  </Button>
                </form>
              )}
            </div>
          ))}
        </div>
      )}
      <p className={SETTINGS_ROW_HINT_CLASS}>{t('providers.undoHint')}</p>
      {prefill && (
        <ProviderConnectionDialog
          prefill={prefill}
          onClose={() => setPrefill(undefined)}
          onSaved={() => setPrefill(undefined)}
        />
      )}
    </section>
  );
}
