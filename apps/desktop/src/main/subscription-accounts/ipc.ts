import { ipcMain } from 'electron';
import { isScopedPeer } from '@cindy/device-link';
import { SUBSCRIPTION_ACCOUNTS_CHANNEL, SUBSCRIPTION_ACCOUNTS_CHANGED } from '../../shared/subscriptionAccounts.js';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { getDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { parseSubscriptionAccountCommand } from './commands.js';
import { executeSubscriptionAccountCommand } from './service.js';

export function registerSubscriptionAccountsIpc(): void {
  ipcMain.handle(SUBSCRIPTION_ACCOUNTS_CHANNEL, async (event, raw: unknown) => {
    const context = getDeviceLinkInvokeContext();
    if (!context) assertTrustedAppRendererEvent(event);
    const owner = activeOwnerScopeKey();
    const assertAccess = () => {
      if (!getActiveAppSession().dataOwnerId || owner !== activeOwnerScopeKey() || isAppSessionBoundaryPending()) {
        throwIpcError('PERMISSION_DENIED', 'Subscription accounts changed');
      }
      if (!context) return;
      if (context.channel !== SUBSCRIPTION_ACCOUNTS_CHANNEL || context.sharedTask
        || isScopedPeer(context.controllerDeviceId) || isProviderShareAgentDeviceId(context.controllerDeviceId)
        || !context.assertTopicAccess) {
        throwIpcError('PERMISSION_DENIED', 'Account management requires the owner');
      }
      context.assertTopicAccess();
    };
    assertAccess();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('action' in raw)) {
      throwIpcError('INVALID_PARAMS', 'Invalid subscription command');
    }
    if (raw.action !== 'read') {
      if (context) throwIpcError('PERMISSION_DENIED', 'Account settings require the local owner');
      const { parseSettingsWrite, saveSubscriptionSettings } = await import('./settingsWrites.js');
      assertAccess();
      const command = parseSettingsWrite(raw);
      const { broadcast } = await import('../device-link/index.js');
      assertAccess();
      try {
        const pool = await saveSubscriptionSettings(command, assertAccess);
        assertAccess();
        broadcast(SUBSCRIPTION_ACCOUNTS_CHANGED, { providerId: pool.providerId });
        return pool;
      } catch {
        assertAccess();
        throwIpcError('INTERNAL', 'Subscription settings unavailable');
      }
    }
    if (Object.keys(raw).some(key => key !== 'action' && key !== 'providerId' && (key !== 'taskId' || context))) {
      throwIpcError('INVALID_PARAMS', 'Invalid subscription read');
    }
    const command = parseSubscriptionAccountCommand(raw);
    if (command.action !== 'read') throwIpcError('INVALID_PARAMS', 'Invalid subscription read');
    try {
      const pool = await executeSubscriptionAccountCommand(command, context?.assertTopicAccess);
      assertAccess();
      return pool;
    } catch {
      assertAccess();
      throwIpcError('NOT_FOUND', 'Subscription account unavailable');
    }
  });
}
