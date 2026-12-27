// Device Link v0.1.206, main/device-link/index.ts. Scope listeners to the desktop ownership lease.
import { isScopedPeer, type RoutedDeviceLinkClient } from '@cindy/device-link';
import { DEVICE_LINK_PUSH } from '../../shared/deviceLinkIpc';
import {
  agentNetKnowsPeer, agentNetSupportsPeer, isAgentNetActive, onAgentNetAttestationAccepted,
  onAgentNetColdStartAttestationFailed, onAgentNetDirectoryChange, onAgentNetPathChange, onAgentNetRelayChange,
} from './agentNetRuntime.js';

export function bindUntrustedTransport(
  client: Pick<RoutedDeviceLinkClient, 'onTransportAttestationRejected' | 'legacyConnection'>,
  current: () => boolean,
  broadcast: (channel: string, payload: unknown) => void,
  clearResponsiveness: (peer: string) => void,
) {
  let disposed = false;
  const active = (): boolean => !disposed && current();
  const untrustedTransportDevices = new Set<string>();

  function markPeerUntrustedTransport(deviceId: string): void {
    if (untrustedTransportDevices.has(deviceId)) return;
    untrustedTransportDevices.add(deviceId);
    broadcast(DEVICE_LINK_PUSH.UNTRUSTED_TRANSPORT_CHANGED, { deviceId, untrusted: true });
    clearResponsiveness(deviceId);
  }

  function clearPeerUntrustedTransport(deviceId: string): void {
    if (!untrustedTransportDevices.delete(deviceId)) return;
    broadcast(DEVICE_LINK_PUSH.UNTRUSTED_TRANSPORT_CHANGED, { deviceId, untrusted: false });
  }

  function clearAllUntrustedTransportDevices(): void {
    if (untrustedTransportDevices.size === 0) return;
    const cleared = [...untrustedTransportDevices];
    untrustedTransportDevices.clear();
    for (const deviceId of cleared) {
      broadcast(DEVICE_LINK_PUSH.UNTRUSTED_TRANSPORT_CHANGED, { deviceId, untrusted: false });
    }
  }

  function reconcileUntrustedTransportDevices(): void {
    if (untrustedTransportDevices.size === 0) return;
    if (!isAgentNetActive()) {
      clearAllUntrustedTransportDevices();
      return;
    }
    for (const deviceId of [...untrustedTransportDevices]) {
      if (agentNetSupportsPeer(deviceId) || !agentNetKnowsPeer(deviceId)) {
        clearPeerUntrustedTransport(deviceId);
      }
    }
  }

  const reconcile = (): void => {
    if (active()) reconcileUntrustedTransportDevices();
  };
  const off = [
    onAgentNetPathChange(reconcile),
    onAgentNetRelayChange(reconcile),
    onAgentNetDirectoryChange(reconcile),
    onAgentNetAttestationAccepted((peer) => {
      if (active()) clearPeerUntrustedTransport(peer);
    }),
    onAgentNetColdStartAttestationFailed((peer) => {
      if (!active()) return;
      const legacy = client.legacyConnection();
      legacy?.closeLink(peer, 'transport-timeout', 'inbound');
      legacy?.closeLink(peer, 'transport-timeout', 'outbound');
      if (!isScopedPeer(peer)) markPeerUntrustedTransport(peer);
    }),
    client.onTransportAttestationRejected((event) => {
      if (active() && !isScopedPeer(event.deviceId) && !agentNetSupportsPeer(event.deviceId)) {
        markPeerUntrustedTransport(event.deviceId);
      }
    }),
  ];
  return {
    clearPeerUntrustedTransport,
    getUntrustedTransportDeviceIds: (): string[] => active() ? [...untrustedTransportDevices] : [],
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const remove of off) remove();
      clearAllUntrustedTransportDevices();
    },
  };
}
