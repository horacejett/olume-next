import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import { Button } from '@/components/ui/button';
import { SettingsTextInput } from './SettingsTextInput';
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_ROW_CLASS,
  SETTINGS_ROW_HINT_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from './settingsRowClasses';
import type { LegacyImportRequest, LegacyOlumeImportApi } from '../../../shared/legacyOlumeImport';
import type {
  LegacyScheduleCandidate,
  LegacyScheduleDraft,
} from '../../../shared/legacyOlumeSchedules';
import {
  reviewLegacySchedule,
  reviewLegacyScheduleRebuild,
  validLegacyScheduleTimezone,
} from '../../../shared/legacyScheduleReview';
const RebuildDialog = lazy(() =>
  import('./LegacyScheduleRebuildDialog').then((module) => ({
    default: module.LegacyScheduleRebuildDialog,
  })),
);

function ScheduleDetails({
  candidate,
  timezone,
}: {
  candidate: LegacyScheduleCandidate;
  timezone: string;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const rule = candidate.rule;
  const kindLabel =
    rule?.kind === 'interval' && rule.activeWindowStart ? 'intervalWindow' : rule?.kind;
  const review = reviewLegacySchedule(candidate, timezone, Date.now());
  return (
    <div className={`${SETTINGS_ROW_HINT_CLASS} space-y-1 break-words`}>
      {rule && (
        <>
          <p>
            {t(`schedules.kinds.${kindLabel}`, {
              time: rule.timeOfDay,
              minutes: rule.intervalMinutes,
              day: rule.dayOfMonth,
              weekday: t(`schedules.weekdays.${rule.dayOfWeek ?? 0}`),
              date: rule.scheduledAt ? new Date(rule.scheduledAt).toISOString() : '',
            })}
          </p>
          <p>
            {t(rule.wasActive ? 'schedules.wasOn' : 'schedules.wasOff')} ·{' '}
            {t(`schedules.session.${rule.sessionMode}`)}
          </p>
          {rule.activeWindowStart && (
            <p>
              {t('schedules.window', { start: rule.activeWindowStart, end: rule.activeWindowEnd })}
            </p>
          )}
          {!!rule.activeWeekdays?.length && (
            <p>
              {t('schedules.days', {
                days: rule.activeWeekdays.map((day) => t(`schedules.weekdays.${day}`)).join(' · '),
              })}
            </p>
          )}
          <p>
            {t('schedules.runs', {
              count: rule.runCount,
              limit: rule.maxRuns ?? t('schedules.unlimited'),
            })}
          </p>
          {rule.completedAt && (
            <p>{t('schedules.completed', { date: new Date(rule.completedAt).toISOString() })}</p>
          )}
        </>
      )}
      <p className="font-medium">
        {t(review.timing ? 'schedules.compatible' : 'schedules.reviewRequired')}
      </p>
      {review.reasons.map((reason) => (
        <p key={reason}>{t(`schedules.reasons.${reason}`)}</p>
      ))}
    </div>
  );
}

export function LegacyOlumeScheduleDrafts({
  api,
  candidates = [],
  token,
  disabled = false,
}: {
  api: LegacyOlumeImportApi;
  candidates?: LegacyScheduleCandidate[];
  token?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const [drafts, setDrafts] = useState<LegacyScheduleDraft[]>([]);
  const [selected, setSelected] = useState('');
  const [timezone, setTimezone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState('');
  const [editing, setEditing] = useState<{ draft: LegacyScheduleDraft; name: string }>();
  const [rebuilding, setRebuilding] = useState<LegacyScheduleDraft>();
  const owner = useRef(getDataOwnerGeneration());
  const sequence = useRef(0);
  const alive = useRef(true);
  const selectedKey = candidates.some((item) => item.key === selected && item.eligible)
    ? selected
    : candidates.find((item) => item.eligible)?.key;
  const run = async (request: LegacyImportRequest) => {
    if (!isDataOwnerGenerationCurrent(owner.current)) return false;
    const stamp = getDataOwnerGeneration();
    const turn = ++sequence.current;
    const current = () =>
      alive.current && turn === sequence.current && isDataOwnerGenerationCurrent(stamp);
    setBusy(true);
    setError('');
    try {
      const reply = await api.request(request);
      if (!current()) return false;
      if (!reply.ok) {
        const issues = {
          TARGET_CHANGED: 'targetChanged',
          SOURCE_CHANGED: 'changed',
          OWNER_CHANGED: 'expired',
          PREVIEW_EXPIRED: 'expired',
          CANCELLED: 'cancelled',
        } as const;
        setError(issues[reply.code as keyof typeof issues] ?? 'failed');
        return false;
      }
      if (reply.scheduleDrafts) {
        const next = reply.scheduleDrafts;
        setDrafts((previous) => [
          ...previous.filter((item) => !next.some((value) => value.id === item.id)),
          ...next,
        ]);
      }
      if (request.action === 'open-schedule') setOpened(request.id);
      if (request.action === 'rename-schedule') setEditing(undefined);
      return true;
    } catch {
      if (current()) setError('failed');
      return false;
    } finally {
      if (current()) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void run({ action: 'list-schedules' });
    return () => {
      alive.current = false;
      ++sequence.current;
    };
  }, [api]);
  useEffect(() => {
    setTimezone('');
    setSelected('');
  }, [token]);
  if (!isDataOwnerGenerationCurrent(owner.current)) return null;
  return (
    <section className="space-y-3" aria-label={t('schedules.title')}>
      <h3 className={SETTINGS_SECTION_TITLE_CLASS}>{t('schedules.title')}</h3>
      <p className={SETTINGS_ROW_HINT_CLASS}>{t('schedules.hint')}</p>
      <p className={SETTINGS_ROW_HINT_CLASS}>{t('schedules.rebuild.notice')}</p>
      {error && (
        <p role="alert" className="text-13 text-[var(--text-danger)]">
          {t(`issues.${error}`)}
        </p>
      )}
      {candidates.length > 0 && (
        <>
          <label className="block space-y-2 text-13">
            <span>{t('schedules.timezone')}</span>
            <SettingsTextInput
              value={timezone}
              onChange={setTimezone}
              disabled={busy || disabled}
              aria-label={t('schedules.timezone')}
              list="legacy-schedule-timezones"
              placeholder="Asia/Shanghai"
            />
            <datalist id="legacy-schedule-timezones">
              {['Asia/Shanghai', 'Asia/Tokyo', 'America/New_York', 'Europe/London', 'UTC'].map(
                (zone) => (
                  <option key={zone} value={zone} />
                ),
              )}
            </datalist>
            <span className={`block ${SETTINGS_ROW_HINT_CLASS}`}>
              {t('schedules.timezoneHint')}
            </span>
          </label>
          <fieldset
            aria-label={t('schedules.select')}
            className={SETTINGS_CARD_CLASS}
            disabled={busy || disabled}
          >
            {candidates.map((item, index) => (
              <label key={item.key} className={`${SETTINGS_ROW_CLASS} block`}>
                <div className="flex gap-3">
                  <input
                    type="radio"
                    name="legacy-schedule"
                    checked={selectedKey === item.key}
                    disabled={!item.eligible}
                    onChange={() => setSelected(item.key)}
                    className="mt-1 accent-[var(--text-primary)]"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="text-13 font-medium break-words">
                      {item.name || t('schedules.unnamed', { number: index + 1 })}
                    </p>
                    <ScheduleDetails candidate={item} timezone={timezone} />
                  </div>
                </div>
              </label>
            ))}
          </fieldset>
          <Button
            variant="cta"
            disabled={
              busy || disabled || !token || !selectedKey || !validLegacyScheduleTimezone(timezone)
            }
            onClick={() =>
              token &&
              selectedKey &&
              void run({ action: 'import-schedule', token, key: selectedKey, timezone })
            }
          >
            {t('schedules.import')}
          </Button>
        </>
      )}
      {drafts.length > 0 && (
        <div className={SETTINGS_CARD_CLASS}>
          {drafts.map((draft) => (
            <div key={draft.id} className={`${SETTINGS_ROW_CLASS} flex-wrap gap-3`}>
              <div className="min-w-0 w-full space-y-1 sm:w-auto sm:flex-1">
                <p className="text-13 font-medium break-words">
                  {draft.candidate.name} · {t(`schedules.states.${draft.state}`)}
                </p>
                <p className={SETTINGS_ROW_HINT_CLASS}>
                  {t('schedules.timezone')}: {draft.review.timezone}
                </p>
              </div>
              {['draft', 'modified'].includes(draft.state) && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy || disabled}
                    onClick={() =>
                      void run({ action: 'open-schedule', id: draft.id, revision: draft.revision })
                    }
                  >
                    {t('schedules.open')}
                  </Button>
                  <Button
                    disabled={busy || disabled || !!draft.rebuild}
                    onClick={() => setEditing({ draft, name: draft.candidate.name ?? '' })}
                  >
                    {t('providers.rename')}
                  </Button>
                </div>
              )}
              {!draft.rebuild && ['draft', 'interrupted'].includes(draft.state) && (
                <Button
                  disabled={busy || disabled}
                  onClick={() =>
                    void run({ action: 'undo-schedule', id: draft.id, revision: draft.revision })
                  }
                >
                  {t('providers.undo')}
                </Button>
              )}
              {!draft.rebuild && ['draft', 'modified'].includes(draft.state) && (
                <Button
                  disabled={
                    busy ||
                    disabled ||
                    !reviewLegacyScheduleRebuild(draft.candidate, draft.review.timezone).timing
                  }
                  onClick={() => setRebuilding(draft)}
                >
                  {t('schedules.rebuild.open')}
                </Button>
              )}
              {draft.rebuild && (
                <div className="w-full space-y-2 text-13">
                  <p>{t(`schedules.rebuild.states.${draft.rebuild.state}`)}</p>
                  {draft.rebuild.state !== 'undone' && (
                    <div className="flex flex-wrap gap-2">
                      <Link
                        className="underline"
                        to={`/cc-agent/scheduled?focus=${encodeURIComponent(draft.rebuild.scheduleId)}`}
                      >
                        {t('schedules.rebuild.view')}
                      </Link>
                      {draft.rebuild.state === 'preparing' && (
                        <Button
                          disabled={busy || disabled}
                          onClick={() =>
                            void run({
                              action: 'recover-schedule',
                              id: draft.id,
                              revision: draft.revision,
                            })
                          }
                        >
                          {t('schedules.rebuild.recover')}
                        </Button>
                      )}
                      <Button
                        disabled={busy || disabled}
                        onClick={() =>
                          void run({
                            action: 'undo-rebuilt-schedule',
                            id: draft.id,
                            revision: draft.revision,
                          })
                        }
                      >
                        {t('schedules.rebuild.undo')}
                      </Button>
                    </div>
                  )}
                  <p className={SETTINGS_ROW_HINT_CLASS}>{t('schedules.rebuild.undoHint')}</p>
                </div>
              )}
              {opened === draft.id && ['draft', 'modified'].includes(draft.state) && (
                <div className="w-full min-w-0 space-y-3">
                  <ScheduleDetails candidate={draft.candidate} timezone={draft.review.timezone} />
                  <details className={SETTINGS_ROW_HINT_CLASS}>
                    <summary className="cursor-pointer py-1">{t('schedules.prompt')}</summary>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words py-2 font-sans">
                      {draft.candidate.prompt}
                    </pre>
                  </details>
                </div>
              )}
              {editing?.draft.id === draft.id && (
                <form
                  className="flex w-full flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run({
                      action: 'rename-schedule',
                      id: draft.id,
                      revision: editing.draft.revision,
                      name: editing.name,
                    });
                  }}
                >
                  <SettingsTextInput
                    aria-label={t('providers.name')}
                    value={editing.name}
                    maxLength={80}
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
      <p className={SETTINGS_ROW_HINT_CLASS}>{t('schedules.undoHint')}</p>
      {rebuilding && (
        <Suspense fallback={<p>{t('working')}</p>}>
          <RebuildDialog
            draft={rebuilding}
            onClose={() => {
              setRebuilding(undefined);
              void run({ action: 'list-schedules' });
            }}
            onSubmit={async (input) => {
              const ok = await run({
                action: 'rebuild-schedule',
                id: rebuilding.id,
                revision: rebuilding.revision,
                input,
                reviewed: true,
              });
              if (!ok) throw new Error(t('schedules.rebuild.failed'));
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
