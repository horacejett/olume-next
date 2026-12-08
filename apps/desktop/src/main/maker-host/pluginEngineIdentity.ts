/** Versioned provider ids are shared with established ACP plugins. */
const ACP_PLUGIN_PROVIDER_PREFIX = 'acp-plugin:';
const ENGINE_KEY_RE = /^[A-Za-z0-9._-]{1,200}:[a-z][a-z0-9-]{0,31}$/;
const PROVIDER_SUFFIX_RE = /^[a-z0-9]{8}$/;

export interface PluginEngineProviderRef {
  providerId: string;
  /** `<plugin instance>:<engine id>`, the registry key. */
  engineKey: string;
  ghostId: string;
  harnessId: string;
  /** Null for the engine's own provider. */
  suffix: string | null;
  /** Non-null when this task pairs the harness with a Cindy host model provider (`…@<hostProviderId>`). */
  hostProviderId?: string;
}

// eslint-disable-next-line no-control-regex
const HOST_PROVIDER_ID_RE = /^[^\s\u0000-\u001f\u007f@]{1,128}$/;

export function parsePluginEngineProviderId(providerId: unknown): PluginEngineProviderRef | null {
  if (typeof providerId !== 'string' || providerId.length > 300 || !providerId.startsWith(ACP_PLUGIN_PROVIDER_PREFIX)) return null;
  const raw = providerId.slice(ACP_PLUGIN_PROVIDER_PREFIX.length);
  const at = raw.indexOf('@');
  if (at >= 0) {
    const engineKey = raw.slice(0, at);
    const hostProviderId = raw.slice(at + 1);
    if (!ENGINE_KEY_RE.test(engineKey) || !HOST_PROVIDER_ID_RE.test(hostProviderId)) return null;
    const separator = engineKey.lastIndexOf(':');
    return {
      providerId,
      engineKey,
      ghostId: engineKey.slice(0, separator),
      harnessId: engineKey.slice(separator + 1),
      suffix: null,
      hostProviderId,
    };
  }
  const tilde = raw.lastIndexOf('~');
  const engineKey = tilde < 0 ? raw : raw.slice(0, tilde);
  const suffix = tilde < 0 ? null : raw.slice(tilde + 1);
  if (!ENGINE_KEY_RE.test(engineKey) || (suffix !== null && !PROVIDER_SUFFIX_RE.test(suffix))) return null;
  const engineSep = engineKey.lastIndexOf(':');
  return { providerId, engineKey, ghostId: engineKey.slice(0, engineSep), harnessId: engineKey.slice(engineSep + 1), suffix };
}
