import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { SessionImportSection } from './SessionImportSection';
import { LegacyOlumeImportSection } from './LegacyOlumeImportSection';

export function LegacyOlumeImportSettings() {
  const { t } = useTranslation('legacyOlumeImport');
  const navigate = useNavigate();
  const [legacy, setLegacy] = useState(false);
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('source')}>
        <Button
          aria-pressed={!legacy}
          variant={legacy ? 'secondary' : 'primary'}
          onClick={() => setLegacy(false)}
        >
          {t('native')}
        </Button>
        <Button
          aria-pressed={legacy}
          variant={legacy ? 'primary' : 'secondary'}
          onClick={() => setLegacy(true)}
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
