import { getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { captureCodexAccountModelAccess } from '../maker-host/codex-account-auth.js';
import { readModelDisableOverrides } from '../maker-host/model-disable-store.js';
import { refreshStandaloneCodexModels } from '../maker-host/standaloneCodexRefresh.js';
import { runDesktopProviderWork } from '../provider-group/writeBarrierCore.js';
import { currentLoad, localLoad } from './localLoad.js';
import {
  accountProviderId, readCreatedSubscriptionProvidersIfReadable, readOpenAiMergedLegacyAccountsIfReadable,
  resolveSubscriptionPoolProvider,
} from './placement.js';
import { isOwnedSubscriptionAccountId, readOpenAiLegacyAccountsIfReadable, readPool } from './store.js';

type Refresh = Parameters<typeof refreshStandaloneCodexModels>[2];

// v0.1.206 rediscoverSubscriptionPoolCodexModels (#19579)。本机复用原连接的
// model/list、分页和目录写入。默认账号由 requestCodexModelBackfill 单独刷新。
function servingGroup(providerId: string, accountId: string): string | undefined {
  const created = readCreatedSubscriptionProvidersIfReadable();
  if (!created || created[providerId] || !isOwnedSubscriptionAccountId(accountId)
    || readOpenAiLegacyAccountsIfReadable()?.[providerId] !== accountId) return;
  const pool = readPool('openai');
  const member = pool?.accounts.find(account => account.id === accountId);
  if (!member || member.paused || member.linkedLogin || member.longLivedToken) return;
  const group = accountProviderId('openai', accountId);
  if (group === providerId || (group === 'openai' && pool?.disconnected)) return;
  const ref = resolveSubscriptionPoolProvider(group);
  if (ref?.kind !== 'openai' || ref.apiKey) return;
  const disabled = readModelDisableOverrides().disabledProviders;
  if (!disabled?.[providerId] && !disabled?.[group]) return group;
}

async function refreshCurrent(
  providerId: string,
  stillPlaced: () => boolean,
  run: (assertCurrent: () => void) => Promise<boolean>,
): Promise<boolean> {
  const authorized = captureCodexAccountModelAccess(providerId);
  if (!authorized) return false;
  const load = localLoad(providerId);
  const assertCurrent = () => {
    if (!currentLoad(providerId, load) || !stillPlaced() || !authorized())
      throw new Error('Codex subscription changed during model discovery');
  };
  assertCurrent();
  const applied = await run(assertCurrent);
  assertCurrent();
  return applied;
}

export async function refreshMergedCodexModels(refresh: Refresh): Promise<void> {
  if (isAppSessionBoundaryPending() || !getActiveAppSession().dataOwnerId) return;
  await runDesktopProviderWork(async () => {
    const merged = readOpenAiMergedLegacyAccountsIfReadable();
    if (!merged) return;
    const results = await Promise.allSettled(Object.entries(merged).map(async ([providerId, accountId]) => {
      const group = servingGroup(providerId, accountId);
      if (!group) return;
      await refreshCurrent(providerId, () => servingGroup(providerId, accountId) === group,
        assertCurrent => refresh({ credentialMode: 'oauth-bearer', providerId, assertCurrent }));
    }));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  });
}

export async function refreshLocalStandaloneCodexModels(providerId: string, refresh: Refresh): Promise<boolean> {
  if (isAppSessionBoundaryPending() || !getActiveAppSession().dataOwnerId) return false;
  return runDesktopProviderWork(async () => {
    const aliases = readOpenAiLegacyAccountsIfReadable();
    if (!aliases) return false;
    const accountId = aliases[providerId];
    if (accountId && (!isOwnedSubscriptionAccountId(accountId)
      || accountProviderId('openai', accountId) !== providerId)) return false;
    return refreshCurrent(providerId, () => {
      const current = readOpenAiLegacyAccountsIfReadable();
      return !!current && current[providerId] === accountId;
    }, assertCurrent => refreshStandaloneCodexModels(providerId, assertCurrent, refresh));
  });
}
