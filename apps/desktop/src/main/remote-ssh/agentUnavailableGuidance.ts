import { t } from '../i18n.js';

const AGENT_AUTH_MARKER = '# xdt-maker:auth=agent';
const DIRECT_KEY_AUTH_MARKER = '# xdt-maker:auth=key';

export function formatAgentUnavailableError(identityAgent?: string): string {
  if (identityAgent) return t('settings.remote.toast.endpointUnavailable');
  return t('settings.remote.toast.defaultUnavailable')
    .replaceAll('{{agentMarker}}', AGENT_AUTH_MARKER)
    .replaceAll('{{marker}}', DIRECT_KEY_AUTH_MARKER);
}
