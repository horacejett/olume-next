import { useTranslation } from 'react-i18next';
import type { LegacyPiSummary } from '../../shared/legacyOlumeImport';

/** 仅展示已核对的摘要。项目名不是目录授权，不能用它拼接本机路径。 */
export function LegacyPiStatus({ pi }: { pi: LegacyPiSummary }) {
  const { t } = useTranslation('legacyOlumeImport');
  return (
    <p className="[overflow-wrap:anywhere] text-13 leading-relaxed text-[var(--text-secondary-mid)]">
      <span className="font-medium text-[var(--text-primary)]">{t(`pi.${pi.state}`)}</span>
      {pi.projectName && <> · <bdi>{pi.projectName}</bdi></>}
      {pi.child && <> · {t('pi.child')}</>}
      {pi.interrupted && <> · {t('pi.interrupted')}</>}
    </p>
  );
}
