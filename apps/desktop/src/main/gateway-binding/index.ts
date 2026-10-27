import { ipcMain, net } from 'electron';
import * as authManager from '../authManager.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getClientEndpointForRealm } from '../clientEndpointsService.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import {
  refreshGatewayBindingCredentials,
  suspendGatewayBindingCredentials,
} from '../model-access/index.js';
import { createGatewayBindingService, GatewayBindingError } from './service.js';
import { registerGatewayBindingIpc } from './ipc.js';

export function initGatewayBinding(): void {
  const service = createGatewayBindingService({
    session() {
      const state = authManager.getAuthState();
      const token = authManager.getAccessToken();
      if (
        !state.isAuthenticated ||
        state.mode !== 'cloud' ||
        !token ||
        isAppSessionBoundaryPending()
      ) {
        throw new GatewayBindingError('UNAUTHENTICATED');
      }
      const baseUrl = getClientEndpointForRealm(authManager.getActiveAuthRealm(), 'authApiBaseUrl');
      if (!baseUrl) throw new GatewayBindingError('UNAVAILABLE');
      return { owner: activeOwnerScopeKey(), token, baseUrl };
    },
    fetch: (url, init) => net.fetch(url, init),
    suspendCredentials(owner) {
      try {
        suspendGatewayBindingCredentials(owner);
      } catch {
        throw new GatewayBindingError('STORAGE_UNAVAILABLE');
      }
    },
    refreshCredentials: refreshGatewayBindingCredentials,
  });
  authManager.onAuthStateChange(() => service.invalidate());
  registerGatewayBindingIpc(ipcMain, service, assertTrustedAppRendererEvent);
}
