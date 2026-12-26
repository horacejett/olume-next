// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 assembly/provider-share-command.ts。
// 保留上游显式依赖的重连接线。这里只持有重连订阅和重试计时器，不启动分享服务或扩大写权限。
import { parseProviderSharePeer } from '@cindy/device-link';
import { providerShareOwnedReadSequence } from '../agent/provider-share-owned.js';
import {
  createProviderShareReconnectGate, type ReconnectGateLifecycle, type ReconnectGateSources,
} from '../agent/wave4/providerShareReconnectGateCore.js';

export interface HostShareReconnectDeps extends Pick<ReconnectGateSources, 'timers' | 'warn'> {
  relay: { online(): boolean; onChanged(listener: () => void): () => void };
  effects: { abortControllers(match: (peer: string) => boolean): Promise<void> };
  restartSync?(): void;
  receivedShares?(): { requests(): { refresh(reason: string): Promise<unknown> } } | null;
}

export function createHostShareReconnect<L extends ReconnectGateLifecycle>(lifecycle: L, deps: HostShareReconnectDeps) {
  const reconnect = createProviderShareReconnectGate(lifecycle, {
    online: () => deps.relay.online(),
    onOnlineChanged: listener => deps.relay.onChanged(listener),
    readSequence: providerShareOwnedReadSequence,
    abortGuests: () => deps.effects.abortControllers(peer => parseProviderSharePeer(peer)?.role === 'guest'),
    reconnected() {
      deps.restartSync?.();
      try {
        void deps.receivedShares?.()?.requests().refresh('reconnect').catch(() => undefined);
      } catch { /* 已收分享可能已退役，仍由属主新名单决定准入。 */ }
    },
    timers: deps.timers,
    warn: deps.warn,
  });
  return {
    lifecycle: reconnect.view(lifecycle),
    reconnect: { open: reconnect.open },
    stop: reconnect.stop,
  };
}
