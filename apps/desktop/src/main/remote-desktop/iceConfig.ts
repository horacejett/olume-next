import {
  REMOTE_DESKTOP_ICE_CONFIG_PATH,
  REMOTE_DESKTOP_ICE_CONFIG_TIMEOUT_MS,
  desktopStunServers,
  resolveDesktopIceServers,
  resolveDesktopVideoIceConfig,
  remoteDesktopVideoIcePath,
  type DesktopIceConfigDiagnostic,
  type DesktopVideoIceConfig,
} from '@cindy/device-link';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting.js';
import { deviceLinkApiFetch } from '../device-link/deviceLinkApi.js';

const TURN_UNAVAILABLE_404_TTL_MS = 10 * 60_000;
let turnUnavailableCache: { key: string; until: number } | null = null;

function iceRouteCacheKey(): string {
  const relay = activeSelfHostedRelay();
  return relay ? `relay:${relay.baseUrl}` : 'official';
}

function isTurnUnavailableCached(): boolean {
  if (!turnUnavailableCache) return false;
  if (turnUnavailableCache.key !== iceRouteCacheKey() || Date.now() >= turnUnavailableCache.until) {
    turnUnavailableCache = null;
    return false;
  }
  return true;
}

function noteTurnUnavailable404(key: string, result: DesktopIceConfigDiagnostic): void {
  if (result.outcome !== 'empty' || result.status !== 404 || key !== iceRouteCacheKey()) return;
  turnUnavailableCache = {
    key,
    until: Date.now() + TURN_UNAVAILABLE_404_TTL_MS,
  };
}

function fetchIceConfig(path: string) {
  return deviceLinkApiFetch(path, {
    timeoutMs: REMOTE_DESKTOP_ICE_CONFIG_TIMEOUT_MS,
    cache: 'no-store',
    redactErrorDetails: true,
    expectedErrors: [{ status: 404 }],
  });
}

export function loadDesktopIceServers() {
  if (isTurnUnavailableCached()) return Promise.resolve(desktopStunServers());
  const key = iceRouteCacheKey();
  return resolveDesktopIceServers(
    () => fetchIceConfig(REMOTE_DESKTOP_ICE_CONFIG_PATH),
    (result) => noteTurnUnavailable404(key, result),
  );
}

export function loadDesktopVideoIceConfig(
  peerDeviceId?: string,
  diagnostic?: (result: DesktopIceConfigDiagnostic) => void,
): Promise<DesktopVideoIceConfig> {
  if (isTurnUnavailableCached()) {
    const stunServers = desktopStunServers();
    diagnostic?.({
      outcome: 'empty',
      elapsedMs: 0,
      serverCount: stunServers.length,
      turnUrlCount: 0,
      turnUdpUrlCount: 0,
      turnTcpUrlCount: 0,
      turnTlsUrlCount: 0,
      status: 404,
    });
    return Promise.resolve({ kind: 'stun' });
  }
  const key = iceRouteCacheKey();
  return resolveDesktopVideoIceConfig(
    () =>
      fetchIceConfig(
        peerDeviceId
          ? remoteDesktopVideoIcePath(peerDeviceId)
          : REMOTE_DESKTOP_ICE_CONFIG_PATH,
      ),
    (result) => {
      noteTurnUnavailable404(key, result);
      diagnostic?.(result);
    },
  );
}
