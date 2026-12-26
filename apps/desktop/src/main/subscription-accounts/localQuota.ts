import type { ProviderView } from '@cindy/model-providers';
import type { ModelGroupCandidateFacts } from '../model-groups/pick.js';
import { fiveHourTightFor } from '../model-groups/routeScheduler.js';
import { activePoolCooldowns } from '../provider-group/cooling.js';
import {
  providerGroupCodexUsageSnapshot, providerGroupMemberUsageState, providerGroupUsageSnapshot,
} from '../provider-group/usage.js';
import { currentLoad, localLoad, nativeLocalSource } from './localLoad.js';
import { accountProviderId } from './placement.js';
import { readLegacyCodexAccountId, readPool } from './store.js';

// 与 v0.1.198 desktopResolver 的模型组事实共用额度、模型范围及调度规则。
// 每轮、每个明确的本机来源只读一次既有用量快照，不探测登录或启动 CLI。
export function localSubscriptionFacts(assertOwner: () => void) {
  let broadcaster: Promise<typeof import('../usageBroadcaster.js')> | undefined;
  const snapshots = new Map<string, Promise<unknown>>();
  return async (provider: ProviderView, agent: string, model: string, fact: ModelGroupCandidateFacts) => {
    const kind = nativeLocalSource(provider, agent);
    if (!kind) return;
    const id = provider.id;
    const state = localLoad(id);
    let snapshot = snapshots.get(id);
    if (!snapshot) {
      broadcaster ??= import('../usageBroadcaster.js');
      snapshot = broadcaster.then(async (usage): Promise<unknown> => {
        assertOwner();
        return kind === 'openai' ? usage.readCodexAccountUsageSnapshot(id) : usage.readClaudeSubscriptionUsageSnapshot();
      });
      snapshots.set(id, snapshot);
    }
    const data = await snapshot.catch(() => null);
    assertOwner();
    if (!currentLoad(id, state)) throw new Error('Subscription accounts changed');
    const accountId = id === kind ? 'default' : readLegacyCodexAccountId(id);
    const pool = readPool(kind);
    const account = accountId && pool?.accounts.find(item => item.id === accountId);
    if (account && (account.paused || (pool?.disconnected && accountProviderId(kind, account.id) === kind)
      || account.linkedLogin || account.longLivedToken)) {
      fact.available = false;
      return;
    }
    const now = Date.now();
    const usage = providerGroupMemberUsageState(kind === 'openai'
      ? { codexUsage: providerGroupCodexUsageSnapshot(data) }
      : { claudeUsage: providerGroupUsageSnapshot(data, now) }, model, now, agent);
    const normalized = kind === 'openai' ? model.replace(/^chatgpt\//, '') : model;
    const coolingUntil = Math.max(0, ...activePoolCooldowns(state.cooling, normalized, now).map(item => item.retryAt));
    const running = state.running.size;
    fact.running = running;
    fact.windows = usage.quota ? [usage.quota] : null;
    fact.inner = {
      limited: coolingUntil > now || usage.limited,
      limitedUntilMs: Math.max(coolingUntil, usage.resetAtMs ?? 0) || null,
      urgency: usage.urgency,
      fiveHourTight: fiveHourTightFor({ running, ...usage }),
      headroom: usage.headroom,
      minWindowLeft: usage.minWindowLeft,
    };
  };
}
