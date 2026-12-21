import { isDeepStrictEqual } from 'node:util';
import {
  isSubscriptionProvider, type SubscriptionProvider, type SubscriptionSettingsWrite,
} from '../../shared/subscriptionAccounts.js';
import { getActiveAppSession } from '../appSessionState.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { apiKeyPoolMembers, saveApiKeyPoolMembers } from './apiKeyMembers.js';
import { parseSubscriptionAccountCommand } from './commands.js';
import {
  deleteCreatedSubscriptionProvider, providerAccounts, readCreatedSubscriptionProvidersIfReadable,
  writeSubscriptionAccountName,
} from './placement.js';
import { withDesktopSubscriptionWriter } from './quotaWriterCore.js';
import { readSubscriptionPool } from './runtime.js';
import { defaultPool, isOwnedSubscriptionAccountId, readPool } from './store.js';

// 桌面设置沿用上游命令和校验，仅开放现有本机连接的显示设置，不代为登录或改动凭据。
export function parseSettingsWrite(raw: object): SubscriptionSettingsWrite {
  const value = raw as Record<string, unknown>;
  const session = getActiveAppSession();
  if (value.dataOwnerId !== session.dataOwnerId || value.ownerGeneration !== session.generation)
    throwIpcError('PERMISSION_DENIED', 'Subscription accounts changed');
  const only = (...extra: string[]) => Object.keys(value).every(key =>
    ['action', 'providerId', 'dataOwnerId', 'ownerGeneration', ...extra].includes(key));
  const command = parseSubscriptionAccountCommand(raw, true);
  if (command.action === 'configure' && only('accountId', 'label') && command.accountId && command.label !== undefined)
    return { action: 'configure', providerId: command.providerId, accountId: command.accountId, label: command.label };
  if (command.action === 'reorder' && only('accountIds')) return command;
  if (command.action === 'remove-provider' && only()) return command;
  throwIpcError('INVALID_PARAMS', 'Invalid subscription settings');
}

function members(kind: SubscriptionProvider, providerId: string) {
  const pool = readPool(kind) ?? defaultPool();
  return providerAccounts(kind, pool.accounts, providerId).filter(account => isOwnedSubscriptionAccountId(account.id));
}

export function saveSubscriptionSettings(command: SubscriptionSettingsWrite, assertAccess: () => void) {
  return withDesktopSubscriptionWriter(async () => {
    assertAccess();
    const providerId = command.action === 'remove-provider'
      ? readCreatedSubscriptionProvidersIfReadable()?.[command.providerId]?.kind : command.providerId;
    if (!providerId) throw new Error('Unknown subscription provider');
    const display = await readSubscriptionPool(providerId);
    assertAccess();
    const kind = display.kind;
    if (!isSubscriptionProvider(kind) || (kind !== providerId && !display.localLegacy))
      throw new Error('Unknown subscription provider');
    if (command.action === 'remove-provider') {
      if (!display.emptyProviders?.some(entry => entry.id === command.providerId))
        throw new Error('Subscription provider is not empty');
      await deleteCreatedSubscriptionProvider(command.providerId, { kind, assertCurrent: assertAccess });
    } else {
      const listed = new Set(display.accounts.map(account => account.id));
      const current = members(kind, providerId);
      const assertCurrent = () => {
        assertAccess();
        if (!isDeepStrictEqual(members(kind, providerId), current)) throw new Error('Subscription accounts changed');
      };
      if (command.action === 'configure') {
        if (!listed.has(command.accountId)) throw new Error('Account not found');
        await writeSubscriptionAccountName(kind, [command.accountId], command.label, assertCurrent);
      } else {
        if (command.accountIds.length !== listed.size || command.accountIds.some(id => !listed.has(id))
          || (kind === 'openai' && apiKeyPoolMembers(providerId).length))
          throw new Error('Subscription accounts changed');
        await saveApiKeyPoolMembers(providerId, [], assertCurrent, command.accountIds);
      }
    }
    assertAccess();
    return readSubscriptionPool(providerId);
  });
}
