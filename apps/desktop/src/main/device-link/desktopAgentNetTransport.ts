import { RoutedDeviceLinkClient, providerShareGuestPeer, type DeviceLinkClientOptions, type LegacyPeerConnectionOptions } from '@cindy/device-link';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { activeSelfHostedRelay } from './selfHostedRelayRouting.js';
import { currentRelayFrameAuth } from './selfHostedRelayFrameAuth.js';
import { desktopDirectRuntime } from './directLink.js';
import {
  agentNetAllowsLegacy, agentNetPrefersPrimary, agentNetRequiresEncryption, agentNetSelectionKey,
  agentNetShouldProbeLegacyPeer, agentNetShouldUseLegacyPeer, agentNetTransportAttestation,
  agentNetTransportCapabilities, createAgentNetOrLegacySocket, isAgentNetActive, verifyAgentNetTransportAttestation,
} from './agentNetRuntime.js';
import { agentNetSharingRoute, bindAgentNetSharing, stopAgentNetSharing } from './agentNetSharing.js';
import { installAgentNetSharingPolicy } from './agentNetSharingPolicy.js';
import { linkedProviderShareAdmission } from './agentNetLinkedShares.js';
import { ownedProviderShareGuestAccess, refreshProviderShareHost } from './providerShareHost.js';
import { authorizeSharedTaskTransportRequest, requestSharedTaskAuthoritySync } from './sharedTaskRuntime.js';

type ConnectionOptions = Omit<DeviceLinkClientOptions, 'getWsUrl' | 'getToken'>;
interface Credentials {
  getWsUrl(): string;
  officialWsUrl(): string;
  ready(): Promise<boolean>;
  accountToken(): Promise<string | null>;
}

// 从上游桌面入口拆出传输选择，保留 OLUME 的区域准入和凭据提供者。
export function createDesktopNetworkClient(
  connectionOptions: ConnectionOptions, credentials: Credentials, openOnPrimary?: LegacyPeerConnectionOptions['openOnPrimary'],
): RoutedDeviceLinkClient {
  const accountToken = async () => {
    const owner = activeOwnerScopeKey();
    const endpoint = credentials.officialWsUrl();
    if (!await credentials.ready() || !agentNetAllowsLegacy()) return null;
    const token = await credentials.accountToken();
    return !isAppSessionBoundaryPending() && owner === activeOwnerScopeKey()
      && endpoint === credentials.officialWsUrl() && agentNetAllowsLegacy() ? token : null;
  };
  const openLegacy: DeviceLinkClientOptions['createWebSocket'] = (url, headers) => {
    const relay = activeSelfHostedRelay();
    if (!agentNetAllowsLegacy() || isAppSessionBoundaryPending() || url !== credentials.getWsUrl()
      || (relay ? headers.authorization !== 'CindyRelay ' + relay.credential : !headers.authorization?.startsWith('Bearer '))
      || headers.authorization === 'Bearer agent-net-local-node') {
      throw new Error('AGENT_NET_OWNER_CHANGED');
    }
    return connectionOptions.createWebSocket(url, headers);
  };
  const legacyConnectionOptions: DeviceLinkClientOptions = {
    ...connectionOptions,
    createWebSocket: openLegacy,
    directRuntime: desktopDirectRuntime,
    transportAllowed: agentNetAllowsLegacy,
    transportCapabilities: agentNetTransportCapabilities,
    transportAttestation: agentNetTransportAttestation,
    verifyTransportAttestation: verifyAgentNetTransportAttestation,
    getWsUrl: credentials.getWsUrl,
    authorizationScheme: () => (activeSelfHostedRelay() ? 'CindyRelay' : 'Bearer'),
    frameAuth: currentRelayFrameAuth,
    getToken: async () => {
      const relay = activeSelfHostedRelay();
      if (!relay) return accountToken();
      if (!await credentials.ready() || !agentNetAllowsLegacy()) return null;
      return relay.credential || null;
    },
  };
  let primaryUsesEncryptedTransport = false;
  let primaryTransportAttempt = 0;
  return new RoutedDeviceLinkClient({
    ...legacyConnectionOptions,
    transportAllowed: () => primaryUsesEncryptedTransport || agentNetAllowsLegacy(),
    directRuntimeEnabled: () => !primaryUsesEncryptedTransport && agentNetAllowsLegacy(),
    reliablePeerTransport: () => primaryUsesEncryptedTransport,
    frameAuth: () => primaryUsesEncryptedTransport ? null : currentRelayFrameAuth(),
    verifyTransportAttestation: (peer, requestId, proof) => primaryUsesEncryptedTransport
      || verifyAgentNetTransportAttestation(peer, requestId, proof),
    getToken: async () => {
      if (isAgentNetActive() || agentNetRequiresEncryption()) {
        return await credentials.ready() ? 'agent-net-local-node' : null;
      }
      return legacyConnectionOptions.getToken();
    },
    createWebSocket: async (url, headers) => {
      const attempt = ++primaryTransportAttempt;
      primaryUsesEncryptedTransport = false;
      return createAgentNetOrLegacySocket(
        () => openLegacy(url, headers),
        encrypted => { if (attempt === primaryTransportAttempt) primaryUsesEncryptedTransport = encrypted; },
      );
    },
  }, {
    // 保持原中继单连接。仅在本机确实启用 Agent Net 后才需要额外的兼容链路。
    active: () => isAgentNetActive() && agentNetAllowsLegacy(),
    useLegacyConnection: () => activeSelfHostedRelay() === null && isAgentNetActive(),
    options: {
      ...connectionOptions,
      transportAllowed: agentNetAllowsLegacy,
      getWsUrl: credentials.officialWsUrl,
      getToken: accountToken,
    },
  }, {
    active: () => isAgentNetActive() && agentNetAllowsLegacy(),
    useForPeer: agentNetShouldUseLegacyPeer,
    probeForPeer: agentNetShouldProbeLegacyPeer,
    primaryCapability: 'agent-net-node-v2',
    prefersPrimary: agentNetPrefersPrimary,
    openOnPrimary,
    options: legacyConnectionOptions,
  });
}

export function bindDesktopNetworkSharing(
  client: RoutedDeviceLinkClient, options: ConnectionOptions, ownsLink: () => boolean,
): () => void {
  if (!isAgentNetActive()) return () => {};
  const owner = activeOwnerScopeKey();
  const selection = agentNetSelectionKey();
  let stopped = false;
  const current = () => !stopped && ownsLink() && !isAppSessionBoundaryPending()
    && owner === activeOwnerScopeKey() && selection === agentNetSelectionKey() && isAgentNetActive();
  const stopPolicy = installAgentNetSharingPolicy(async request => {
    if (!current()) return false;
    const linked = linkedProviderShareAdmission(request);
    if (linked === false) return false;
    if (linked === null && !agentNetSharingRoute(request.kind, request.resourceId)) return false;
    if (request.kind === 'provider-share') {
      await refreshProviderShareHost('agent-net-transport');
      return current() && !!ownedProviderShareGuestAccess(providerShareGuestPeer(request.resourceId, request.scope.memberId, request.guestDeviceId));
    }
    return await authorizeSharedTaskTransportRequest(request) && current();
  }, () => {
    if (!current()) return;
    bindAgentNetSharing(client, options);
    requestSharedTaskAuthoritySync();
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopPolicy();
    stopAgentNetSharing();
  };
  try {
    bindAgentNetSharing(client, options);
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}
