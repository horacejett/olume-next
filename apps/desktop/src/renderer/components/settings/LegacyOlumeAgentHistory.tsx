import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LegacyAgentCandidate, Reason } from '../../../shared/legacyOlumeImport';
import { LegacyPiStatus } from '@/components/LegacyPiStatus';
import { Button } from '../ui/button';
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_ROW_CLASS,
  SETTINGS_ROW_HINT_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from './settingsRowClasses';

function reasonKey(reason: Reason): string {
  switch (reason) {
    case 'AGENT_TOOL_SEQUENCE':
      return 'tools';
    case 'AGENT_ATTACHMENT_UNVERIFIED':
      return 'attachment';
    case 'AGENT_CONTEXT_REVIEW_REQUIRED':
      return 'context';
    case 'AGENT_TIMELINE_NORMALIZED':
      return 'timeline';
    case 'EXTERNAL_PATH_NOT_READ':
      return 'paths';
    case 'TRUNCATED_HISTORY':
      return 'truncated';
    case 'UNSUPPORTED_MESSAGE':
      return 'unsupported';
    case 'MISSING_FILE':
    case 'SIZE_MISMATCH':
    case 'PATH_REJECTED':
    case 'PATH_COLLISION':
    case 'SYMLINK_REJECTED':
      return 'file';
    case 'LIMIT_EXCEEDED':
      return 'limit';
    default:
      return 'invalid';
  }
}

export function LegacyOlumeAgentHistory({
  candidates,
  disabled,
  onImport,
}: {
  candidates: LegacyAgentCandidate[];
  disabled: boolean;
  onImport: (key: string) => void;
}) {
  const { t } = useTranslation('legacyOlumeImport');
  const [selected, setSelected] = useState('');
  const current =
    candidates.find((item) => item.key === selected && item.eligible) ??
    candidates.find((item) => item.eligible);
  if (!candidates.length) return null;
  return (
    <section className="space-y-3" aria-label={t('agents.title')}>
      <h3 className={SETTINGS_SECTION_TITLE_CLASS}>{t('agents.title')}</h3>
      <p className={SETTINGS_ROW_HINT_CLASS}>{t('agents.hint')}</p>
      <fieldset className={`${SETTINGS_CARD_CLASS} min-w-0`} disabled={disabled} aria-label={t('agents.select')}>
        {candidates.map((item, index) => (
          <label key={item.key} className={`${SETTINGS_ROW_CLASS} items-start gap-3`}>
            <input
              type="radio"
              className="mt-1 accent-[var(--text-primary)]"
              name="legacy-agent-history"
              value={item.key}
              checked={current?.key === item.key}
              disabled={!item.eligible}
              onChange={() => setSelected(item.key)}
            />
            <div className="min-w-0 flex-1 space-y-1 break-words">
              <p className="text-13 font-medium">
                {item.title || t('agents.unnamed', { number: index + 1 })}
              </p>
              <p className={SETTINGS_ROW_HINT_CLASS}>
                {item.eligible
                  ? t('agents.counts', {
                      count: item.messages,
                      tools: item.tools,
                      thinking: item.thinking,
                      events: item.events,
                      attachments: item.attachments,
                    })
                  : t('agents.blocked')}
              </p>
              {item.pi && <LegacyPiStatus pi={item.pi} />}
              {item.reasons.map((reason) => {
                const issue = item.issues.find((value) => value.reason === reason);
                return (
                  <p key={reason} className={SETTINGS_ROW_HINT_CLASS}>
                    {issue && issue.line > 0
                      ? `${t('agents.line', { number: issue.line })} · `
                      : ''}
                    {t(`agents.reasons.${reasonKey(reason)}`)}
                  </p>
                );
              })}
            </div>
          </label>
        ))}
      </fieldset>
      <Button
        variant="cta"
        disabled={disabled || !current}
        onClick={() => current && onImport(current.key)}
      >
        {t('agents.import')}
      </Button>
    </section>
  );
}
