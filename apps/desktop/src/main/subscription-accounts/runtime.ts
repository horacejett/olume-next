import {
  isOpenAiSubscriptionProvider, supportsSubscriptionFastPolicy, type ProviderView,
} from '@cindy/model-providers';
import {
  type SubscriptionAccountView,
  type SubscriptionPoolReadCommand,
  type SubscriptionPoolView,
  type SubscriptionProvider,
} from '../../shared/subscriptionAccounts.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getDesktopProviderService } from '../maker-host/createDesktopProviderService.js';
import { accountProviderId, readEmptySubscriptionProviders, readSubscriptionAccountName } from './placement.js';
import { localLoad, nativeLocalSource } from './localLoad.js';
import { apiKeyPoolMembers, poolDispatchOrder } from './apiKeyMembers.js';
import { defaultPool, isOwnedSubscriptionAccountId, readAccountBinding, readLegacyCodexAccountId, readPool } from './store.js';

// 只展示当前宿主已授权的订阅连接，不迁移凭据，不运行登录、探测或额度刷新。
function subscriptionKind(provider?: ProviderView): SubscriptionProvider | undefined {
  if (!provider || provider.source === 'organization' || provider.id === 'xd' || provider.removed
    || !supportsSubscriptionFastPolicy(provider)) return undefined;
  return isOpenAiSubscriptionProvider(provider) ? 'openai' : 'anthropic';
}

export async function readSubscriptionPool(
  providerId: string,
  previewDefault = false,
  taskId?: string,
  nativeSessionId?: string,
  assertLinkedAccess?: () => void,
): Promise<SubscriptionPoolView> {
  if (previewDefault) throw new Error('Unknown subscription provider');
  const owner = activeOwnerScopeKey();
  const providers = await getDesktopProviderService({ allowSideEffects: false }).listProviders({ allowSideEffects: false });
  if (owner !== activeOwnerScopeKey() || isAppSessionBoundaryPending()) throw new Error('Subscription accounts changed');
  assertLinkedAccess?.();
  const selected = providers.find(provider => provider.id === providerId);
  const kind = subscriptionKind(selected);
  if (!kind || !selected) throw new Error('Unknown subscription provider');

  const localLegacy = kind === 'openai' && providerId !== kind && selected.source === 'user'
    && selected.auth.native === 'codex' && Boolean(readLegacyCodexAccountId(providerId));
  const saved = providerId === kind || localLegacy ? readPool(kind) : null;
  const pool = saved ?? defaultPool();
  const binding = (taskId ? readAccountBinding('task:' + taskId, kind) : undefined)
    ?? (nativeSessionId ? readAccountBinding('native:' + nativeSessionId, kind) : undefined);
  const bound = binding && (binding.via ?? kind) === providerId && isOwnedSubscriptionAccountId(binding.accountId)
    ? binding.accountId : null;
  const legacy = new Map(Object.entries(pool.legacyCodexAccounts ?? {}).map(([id, account]) => [account, id]));
  const accounts: SubscriptionAccountView[] = [];
  for (const account of pool.accounts) {
    if (!isOwnedSubscriptionAccountId(account.id)) continue;
    // 只在本机有分组设置时查询。历史任务已绑定的账户，即使被挪到另一组也能追溯。
    if (saved && account.id !== bound && accountProviderId(kind, account.id) !== providerId) continue;
    const label = providerId === kind || localLegacy ? readSubscriptionAccountName(kind, account.id) : undefined;
    const sourceId = account.id === 'default' ? (saved ? kind : providerId) : legacy.get(account.id);
    const source = providers.find(provider => provider.id === sourceId);
    const usable = source && subscriptionKind(source) === kind && !account.linkedLogin && !account.longLivedToken;
    const info = kind === 'openai' ? source?.openAiAccount : source?.subscriptionAccount;
    let status: SubscriptionAccountView['status'] = 'unavailable';
    if (usable && !source.suspended) {
      status = pool.disconnected || !source.connected || info?.reconnectRequired ? 'signed-out' : 'ready';
    }
    // 保持上游视图结构，仅投影展示字段。任何目录、凭据、令牌和内部登录记录均不跨 IPC。
    accounts.push({
      id: account.id, paused: account.paused, limit: account.limit, weight: account.weight,
      ...(account.limitSet ? { limitSet: true } : {}),
      ...(label ? { label } : {}),
      ...(status === 'ready' && info?.identity ? { identity: info.identity } : {}),
      directory: '', status,
      running: status === 'ready' && source && nativeLocalSource(source, kind === 'openai' ? 'codex' : 'claude-code')
        ? localLoad(source.id).running.size : 0,
    });
  }
  const emptyProviders = !assertLinkedAccess && !taskId && providerId === kind ? readEmptySubscriptionProviders(kind) : [];
  return {
    providerId, kind, configured: saved !== null, strategy: pool.strategy,
    ...(taskId ? { boundAccountId: bound } : {}),
    accounts: poolDispatchOrder(providerId, accounts),
    ...(localLegacy && !assertLinkedAccess && !taskId ? { localLegacy: true } : {}),
    ...(kind === 'openai' && accounts.length > 1 && apiKeyPoolMembers(providerId).length ? { orderReadOnly: true } : {}),
    ...(emptyProviders.length ? { emptyProviders } : {}),
  };
}

export function runSubscriptionAccountCommand(command: SubscriptionPoolReadCommand, assertLinkedAccess?: () => void) {
  return readSubscriptionPool(command.providerId, false, command.taskId, undefined, assertLinkedAccess);
}
