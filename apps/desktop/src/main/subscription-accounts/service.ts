import { runDesktopProviderWork } from '../provider-group/writeBarrierCore.js';
import { type SubscriptionPoolReadCommand, isSubscriptionProvider } from '../../shared/subscriptionAccounts.js';
import { readSubscriptionPool, runSubscriptionAccountCommand } from './runtime.js';
import { getMakerIfReady } from '../maker-host/index.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getSessionProvider } from '../maker-host/session-provider-store.js';
import { readAccountBinding } from './store.js';

export function executeSubscriptionAccountCommand(command: SubscriptionPoolReadCommand, assertLinkedAccess?: () => void) {
  return runDesktopProviderWork(() => executeAccountCommand(command, assertLinkedAccess));
}

async function executeAccountCommand(command: SubscriptionPoolReadCommand, assertLinkedAccess?: () => void) {
  const owner = activeOwnerScopeKey();
  const assertCurrent = () => {
    if (owner !== activeOwnerScopeKey() || isAppSessionBoundaryPending()) throw new Error('Subscription accounts changed');
  };
  assertCurrent();
  let result = await runSubscriptionAccountCommand(command, assertLinkedAccess);
  assertCurrent();
  const kind = result.kind ?? (isSubscriptionProvider(command.providerId) ? command.providerId : undefined);
  if (
    command.taskId &&
    command.providerId === kind &&
    result.configured &&
    result.boundAccountId === null &&
    kind
  ) {
    const maker = getMakerIfReady();
    const meta = await maker?.getSessionMeta(command.taskId);
    if (owner !== activeOwnerScopeKey() || isAppSessionBoundaryPending())
      throw new Error('Subscription accounts changed');
    const providerId = getSessionProvider(command.taskId);
    if (
      !maker ||
      (meta?.sdkSessionId &&
        !meta.remoteHostId &&
        !meta.agentDeviceId &&
        (!providerId || providerId === command.providerId) &&
        (kind === 'openai' || meta.agentKind === 'claude-code'))
    ) {
      result.boundAccountId = meta?.sdkSessionId
        ? readAccountBinding(`native:${meta.sdkSessionId}`, kind)?.accountId
        : undefined;
      if (result.boundAccountId && !result.accounts.some(account => account.id === result.boundAccountId)) {
        result = await readSubscriptionPool(command.providerId, false, command.taskId, meta?.sdkSessionId);
        assertCurrent();
      }
    }
  }
  return result;
}
