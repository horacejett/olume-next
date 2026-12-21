import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAccessToken, refresh } from '../authManager.js';
import { getClientEndpoint } from '../clientEndpointsService.js';
import { createLogger } from '../logger.js';
import { outboundFetch } from '../maker-host/outbound-fetch.js';
import {
  createAccountPreferenceChanges,
  createAccountPreferences,
  type AccountPreferences,
} from './accountPreferencesCore.js';
import { createChatAccountRequest } from './accountPreferencesTransport.js';

const log = createLogger('account-preferences');

export const requestDesktopChatAccount = createChatAccountRequest({
  endpoint() {
    const base = getClientEndpoint('chatApiBaseUrl')?.trim();
    return base?.startsWith('https://') ? base : null;
  },
  ownerScope() {
    if (isAppSessionBoundaryPending() || getActiveAppSession().mode !== 'cloud') return null;
    return activeOwnerScopeKey();
  },
  getAccessToken,
  refresh,
  outboundFetch,
});

export function createDesktopAccountPreferences(operationPrefix: string): AccountPreferences {
  return createAccountPreferences({ request: requestDesktopChatAccount, operationPrefix });
}

export const desktopAccountPreferenceChanges = createAccountPreferenceChanges({
  onListenerError: () => log.warn('账户偏好更新通知失败'),
});
