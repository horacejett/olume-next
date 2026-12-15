import { REMOTE_INVOKE_ALLOWLIST } from './allowlist.js';
import { parseSharedTaskPeer } from './sharedTaskPeer.js';
import { parseProviderSharePeer } from './providerSharePeer.js';

export const PROVIDER_SHARE_INSIGHTS_DIAGNOSTIC_CHANNEL = 'provider-share:insights:v1';

export function diagnosticChannel(channel: string): string {
  return channel === PROVIDER_SHARE_INSIGHTS_DIAGNOSTIC_CHANNEL || REMOTE_INVOKE_ALLOWLIST.has(channel)
    ? channel : 'unknown';
}

export function shortDeviceRef(id: string | null | undefined): string {
  if (!id) return 'unknown';
  const split = id.lastIndexOf('-');
  if (split > 0 && split <= 48) {
    const tail = id.slice(split + 1);
    if (/^[a-f\d]{16,}$/i.test(tail)) return id.slice(0, split + 1) + tail.slice(0, 8);
  }
  return id.slice(0, 8);
}

export function diagnosticRef(id: string | undefined): string {
  id = id && (parseSharedTaskPeer(id)?.deviceId ?? parseProviderSharePeer(id)?.deviceId ?? id);
  return id && /^[a-z\d-]{8,128}$/i.test(id) ? shortDeviceRef(id) : 'unknown';
}
