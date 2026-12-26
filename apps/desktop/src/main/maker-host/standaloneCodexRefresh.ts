import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { accountProviderId, readCreatedSubscriptionProvidersIfReadable } from '../subscription-accounts/placement.js';
import { readOpenAiLegacyAccountsIfReadable, readPool } from '../subscription-accounts/store.js';
import { codexAccountState } from './codex-account-auth.js';
import { readModelDisableOverrides } from './model-disable-store.js';

// 本地 ProviderView 不一定包含旧订阅的分组标记。刷新前与分页交付前均复核，
// 避免把已经并入其他组的账号作为独立来源重新查询。
function isStandalone(providerId: string): boolean {
  if (isAppSessionBoundaryPending() || readModelDisableOverrides().disabledProviders?.[providerId]) return false;
  const created = readCreatedSubscriptionProvidersIfReadable();
  const legacy = readOpenAiLegacyAccountsIfReadable();
  if (!created || !legacy || created[providerId]) return false;
  const accountId = legacy[providerId];
  if (!accountId) return true;
  const account = readPool('openai')?.accounts.find(entry => entry.id === accountId);
  return !!account && !account.paused && !account.linkedLogin && !account.longLivedToken &&
    accountProviderId('openai', accountId) === providerId;
}

export async function refreshStandaloneCodexModels(
  providerId: string,
  assertCurrent: () => void,
  refresh: (options: { credentialMode: 'oauth-bearer'; providerId: string; assertCurrent(): void }) => Promise<boolean>,
): Promise<boolean> {
  assertCurrent();
  if (!isStandalone(providerId) || !codexAccountState(providerId).authenticated) return false;
  return refresh({
    credentialMode: 'oauth-bearer', providerId,
    assertCurrent: () => {
      assertCurrent();
      if (!isStandalone(providerId) || !codexAccountState(providerId).authenticated) {
        throw new Error('Codex subscription changed during model discovery');
      }
    },
  });
}
