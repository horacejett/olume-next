import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useInstalledGhosts } from '@/cindy-brain/useInstalledGhosts';
import { Button } from '@/components/ui/button';
import { SettingsCard, SettingsRow } from '@/components/ui/settings-rows';
import { GhostPluginIcon } from '@/features/plugin/GhostPluginIcon';
import type { InstalledGhost } from '../../../shared/ghost';
import { installedGhostStoragePart } from '../../../shared/pluginIdentity';

export function isImEntrancePlugin(ghost: InstalledGhost): boolean {
  return ghost.enabled && ghost.manifest.imEntrance === true &&
    ghost.manifest.agent?.tasks === true && ghost.manifest.agent?.targets === true;
}

export function useImEntrancePlugins(): InstalledGhost[] {
  const ghosts = useInstalledGhosts();
  return useMemo(() => ghosts.filter(isImEntrancePlugin), [ghosts]);
}

export function imEntrancePluginName(plugin: InstalledGhost): string {
  return plugin.manifest.imEntranceMetadata?.name ?? plugin.manifest.name;
}

export function imEntrancePluginSettingsRoute(pluginId: string): string {
  return `/plugins?ghost=${encodeURIComponent(pluginId)}`;
}

export function ImPluginEntrancesCard({ plugins }: { plugins: InstalledGhost[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <SettingsCard>
      {plugins.map((plugin) => {
        const storagePart = installedGhostStoragePart(plugin);
        const platform = imEntrancePluginName(plugin);
        return (
          <SettingsRow
            key={storagePart}
            media
            wrap
            lead={<GhostPluginIcon iconId={plugin.manifest.id} iconName={plugin.manifest.name} iconDataUrl={plugin.iconDataUrl} size="sm" />}
            title={platform}
            hint={t('settings.imBot.plugins.rowHint')}
            trailing={
              <Button
                type="button"
                aria-label={t('settings.imBot.plugins.openNamed', { platform })}
                data-settings-search-action="Open the installed messaging plugin"
                variant="secondary"
                size="sm"
                onClick={() => navigate(imEntrancePluginSettingsRoute(storagePart))}
              >
                {t('settings.imBot.plugins.open')}
              </Button>
            }
          />
        );
      })}
    </SettingsCard>
  );
}
