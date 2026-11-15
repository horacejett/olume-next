import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { SessionImportSection } from './SessionImportSection';
import { LegacyOlumeImportSection } from './LegacyOlumeImportSection';

export function LegacyOlumeImportSettings() {
  const { t } = useTranslation('legacyOlumeImport');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const legacy = searchParams.get('source') === 'legacy-olume';
  const selectSource = (useLegacy: boolean) => {
    if (useLegacy === legacy) return;
    const next = new URLSearchParams(searchParams);
    if (useLegacy) next.set('source', 'legacy-olume');
    else next.delete('source');
    setSearchParams(next, { replace: true });
  };
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('source')}>
        <Button
          aria-pressed={!legacy}
          variant={legacy ? 'secondary' : 'primary'}
          onClick={() => selectSource(false)}
        >
          {t('native')}
        </Button>
        <Button
          aria-pressed={legacy}
          variant={legacy ? 'primary' : 'secondary'}
          onClick={() => selectSource(true)}
        >
          {t('title')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {legacy ? (
          <LegacyOlumeImportSection onOpen={(id) => navigate(`/cc-agent/${id}`)} />
        ) : (
          <SessionImportSection />
        )}
      </div>
    </div>
  );
}
