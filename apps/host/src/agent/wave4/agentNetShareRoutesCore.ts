// Origin identity from the v0.1.206 Host. The pin store remains owned by the caller.
import type { AgentNetSharingRoute } from '../../../../desktop/src/main/device-link/agentNetSharing.js';

export function agentNetShareOriginKey(route: AgentNetSharingRoute): string {
  return JSON.stringify([route.v, route.region, route.server, route.networkId, route.rootPublicKey]);
}

export function sameAgentNetShareOrigin(a: AgentNetSharingRoute, b: AgentNetSharingRoute): boolean {
  return agentNetShareOriginKey(a) === agentNetShareOriginKey(b) && a.hostDeviceId === b.hostDeviceId;
}
