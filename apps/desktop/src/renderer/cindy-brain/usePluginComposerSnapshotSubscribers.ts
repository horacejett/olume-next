import { useMemo } from 'react';
import { GHOST_COMPOSER_STATE_TOPIC } from '@cindy/plugin-protocol';
import { ghostInstallApprovalToken, ghostTaskEventApproved, type InstalledGhost } from '../../shared/ghost';
import { installedGhostStoragePart } from '../../shared/pluginIdentity';
import { useInstalledGhosts } from './useInstalledGhosts';

// v0.1.206 PluginUiContributions, using the desktop's existing installed-plugin cache.
export function composerSubscribers(ghosts: readonly InstalledGhost[]): string {
  const subscribers: string[] = [];
  for (const ghost of ghosts) {
    if (!ghost.enabled || !ghostTaskEventApproved(ghost, GHOST_COMPOSER_STATE_TOPIC)) continue;
    subscribers.push(JSON.stringify([installedGhostStoragePart(ghost), ghostInstallApprovalToken(ghost.approval)]));
  }
  return subscribers.sort().join('\n');
}

export function usePluginComposerSnapshotSubscribers(enabled: boolean) {
  const ghosts = useInstalledGhosts(enabled);
  return useMemo(() => composerSubscribers(ghosts), [ghosts]);
}
