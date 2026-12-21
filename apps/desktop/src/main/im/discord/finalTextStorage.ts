import type { DiscordFinalTextStorage } from '@cindy/im';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../../appSessionState';
import { ownerScopedImSecretRevision, ownerScopedImUserDataPath } from '../ownerScopedStorage';
import { personalDiscordFinalTextAuthorization } from './channelAccessStore';
import { createDiscordFinalTextStorage } from './finalTextStorageCore';

export function personalDiscordFinalTextStorage(): DiscordFinalTextStorage {
  const owner = activeOwnerScopeKey();
  return createDiscordFinalTextStorage({
    root: ownerScopedImUserDataPath('discord-final-text'),
    connectionKey: 'personal',
    secretPrefix: '',
    assertCurrent() {
      if (isAppSessionBoundaryPending() || owner !== activeOwnerScopeKey()) throw new Error('DISCORD_ACCOUNT_CHANGED');
    },
    secretRevision: ownerScopedImSecretRevision,
    authorizationStamp: personalDiscordFinalTextAuthorization,
  });
}
