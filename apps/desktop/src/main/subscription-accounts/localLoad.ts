import type { Provider } from '@cindy/model-providers';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { currentCooling } from '../provider-group/cooling.js';

// 只有当前引擎可以按 providerId 明确选择的独立订阅。不能用池的默认账号代替未接入的原生账号。
export function nativeLocalSource(provider: Pick<Provider, 'id' | 'source' | 'auth'>, agent: string) {
  if (provider.auth?.method !== 'oauth') return;
  if (agent === 'claude-code' && provider.source === 'builtin' && provider.id === 'anthropic') return 'anthropic';
  if (agent === 'codex' && ((provider.source === 'builtin' && provider.id === 'openai')
    || (provider.source === 'user' && provider.auth.native === 'codex'))) return 'openai';
}

interface LocalLoad {
  running: Set<symbol>;
  cooling: Record<string, number>;
}

// 旧引擎只承诺当前登录与 providerId 对应，不以该名称作为跨登录的持久账号标识。
let owner: string | undefined;
const loads = new Map<string, LocalLoad>();

export function localLoad(providerId: string) {
  const scope = activeOwnerScopeKey();
  if (owner !== scope) {
    loads.clear();
    owner = scope;
  }
  let load = loads.get(providerId);
  if (!load) {
    load = { running: new Set(), cooling: {} };
    loads.set(providerId, load);
  }
  load.cooling = currentCooling(load.cooling, Date.now());
  return load;
}

export function currentLoad(providerId: string, load: LocalLoad) {
  return !isAppSessionBoundaryPending() && owner === activeOwnerScopeKey() && loads.get(providerId) === load;
}

export function resetLocalLoad(providerId: string) {
  loads.delete(providerId);
}
