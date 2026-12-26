import {
  isTerminalTurnEvent, type AgentSessionHandle, type BaseAgent, type StartSessionOptions,
} from '@cindy/maker-core';
import type { Provider } from '@cindy/model-providers';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { readTurnUsageResetAt } from '../goal-host/usageLimit.js';
import {
  coolingScope, currentCooling, PROVIDER_GROUP_COOLING_SCOPE_CAP, PROVIDER_GROUP_FAILURE_COOLDOWN_MS,
} from '../provider-group/cooling.js';
import { decideProviderGroupFailure, providerGroupFailureSignals } from '../provider-group/failurePolicy.js';
import { PROVIDER_GROUP_DEFAULT_COOLDOWN_MS } from '../provider-group/router.js';
import { currentLoad, localLoad, nativeLocalSource } from './localLoad.js';

// v0.1.198 subscription-accounts/runtime.ts 和 agent.ts 的本机生命周期。
// 使用宿主已选定的独立连接，不重写 providerId、凭据、目录或会话恢复参数。
export function localLease(providerId: string, provider: 'anthropic' | 'openai') {
  const state = localLoad(providerId);
  const token = Symbol();
  let released = false;
  return {
    assertDispatchable() {
      if (released || !currentLoad(providerId, state)) throw new Error('Subscription account changed');
    },
    running(active: boolean) {
      if (active && !released && currentLoad(providerId, state)) state.running.add(token);
      else state.running.delete(token);
    },
    release() {
      released = true;
      state.running.delete(token);
    },
    observeFailure(error: unknown, failedModel: string, phase: 'start' | 'run') {
      if (released || !currentLoad(providerId, state)) return;
      const signals = providerGroupFailureSignals(error);
      const decision = decideProviderGroupFailure(signals, phase);
      if (decision.action !== 'switch' || !decision.cool) return;
      const now = Date.now();
      const usageLimit = decision.cause === 'usage-limit';
      const resetAt = usageLimit ? readTurnUsageResetAt(signals, now) : null;
      const scope = usageLimit
        ? coolingScope(provider === 'openai' ? failedModel.replace(/^chatgpt\//, '') : failedModel)
        : '';
      const scopes = currentCooling(state.cooling, now);
      const hasExplicitReset = usageLimit && resetAt !== null && resetAt > now;
      const until = !usageLimit
        ? now + PROVIDER_GROUP_FAILURE_COOLDOWN_MS
        : hasExplicitReset ? resetAt : now + PROVIDER_GROUP_DEFAULT_COOLDOWN_MS;
      const previous = scopes[scope] ?? 0;
      delete scopes[scope];
      scopes[scope] = Math.max(previous, until);
      state.cooling = Object.fromEntries(Object.entries(scopes).slice(-PROVIDER_GROUP_COOLING_SCOPE_CAP));
    },
  };
}

function wrapHandle(handle: AgentSessionHandle, lease: ReturnType<typeof localLease>, model: string): AgentSessionHandle {
  return new Proxy(handle, {
    get(target, property) {
      if (property === 'send')
        return async (...args: Parameters<AgentSessionHandle['send']>) => {
          lease.running(true);
          try {
            return await target.send(...args);
          } catch (error) {
            lease.running(false);
            lease.observeFailure(error, model, 'run');
            throw error;
          }
        };
      if (property === 'setModel' && target.setModel)
        return async (next: string, options?: Parameters<NonNullable<AgentSessionHandle['setModel']>>[1]) => {
          await target.setModel!(next, options);
          model = next;
        };
      if (property === 'close' || property === 'detach') {
        const method = target[property];
        return method
          ? async (...args: Parameters<AgentSessionHandle['close']>) => {
              try { return await method.apply(target, args); }
              finally { lease.release(); }
            }
          : undefined;
      }
      if (property === 'events')
        return async function* () {
          try {
            for await (const event of target.events()) {
              if (event.turnScope !== 'background') {
                if (isTerminalTurnEvent(event)) {
                  lease.running(false);
                  if (event.type === 'error') lease.observeFailure(event.data, model, 'run');
                } else if (event.type === 'status' && (event.data as { isRunning?: boolean } | undefined)?.isRunning) {
                  lease.running(true);
                }
              }
              yield event;
            }
          } finally { lease.running(false); }
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function withLocalSubscriptionAccounts<T extends BaseAgent>(
  agent: T, lookup: (providerId: string) => Pick<Provider, 'auth' | 'id' | 'source'> | undefined,
): T {
  return new Proxy(agent, {
    get(target, property) {
      if (property === 'startSession')
        return async (options: StartSessionOptions) => {
          if (options.remoteHostId || options.deviceHosted || !options.providerId || isAppSessionBoundaryPending())
            return target.startSession(options);
          const view = lookup(options.providerId);
          const kind = view && nativeLocalSource(view, target.kind);
          if (!kind) return target.startSession(options);
          const lease = localLease(options.providerId, kind);
          lease.running(true);
          try {
            const handle = await target.startSession(options);
            lease.running(false);
            return wrapHandle(handle, lease, options.model);
          } catch (error) {
            lease.observeFailure(error, options.model, 'start');
            lease.release();
            throw error;
          }
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
