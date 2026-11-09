import { ipcMain, net } from 'electron';
import * as authManager from '../authManager.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getClientEndpointForRealm } from '../clientEndpointsService.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { registerAccountSecurityIpc } from './ipc.js';
import { createAccountSecurityService } from './service.js';

/** 沿已登录身份的区域选择账户服务；不读取模型网关或向Renderer返回token。 */
export function initAccountSecurity(): void {
  function session() {
    if (authManager.isPassiveSharedUserDataInstance())
      throwIpcError('PASSIVE_AUTH_MUTATION_BLOCKED', '共享数据的只读实例不能修改账户安全');
    const state = authManager.getAuthState();
    const token = authManager.getAccessToken();
    if (
      !state.isAuthenticated ||
      state.mode !== 'cloud' ||
      !state.user ||
      !token ||
      isAppSessionBoundaryPending()
    )
      throwIpcError('ACCOUNT_SECURITY_UNAUTHENTICATED', '请先登录账户');
    const baseUrl = getClientEndpointForRealm(authManager.getActiveAuthRealm(), 'authApiBaseUrl');
    if (!baseUrl || state.user.membershipKind !== 'personal')
      throwIpcError('ACCOUNT_SECURITY_UNAVAILABLE', '当前身份不支持此操作');
    return { owner: activeOwnerScopeKey(), token, baseUrl };
  }
  const service = createAccountSecurityService({
    session,
    fetch: (url, init) => net.fetch(url, init),
    async readRecoveryAvailability({ baseUrl, token }) {
      const response = await net.fetch(`${baseUrl.replace(/\/$/, '')}/api/me`, {
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      const profile = await response.json() as { olumeAccountRecovery?: unknown } | null;
      return profile?.olumeAccountRecovery === true;
    },
    async signOut(expected) {
      const active = session();
      if (active.owner !== expected.owner || active.baseUrl !== expected.baseUrl)
        throwIpcError('AUTH_FLOW_SUPERSEDED', '账户已经变化');
      // 原logout持有epoch校验、vault/tombstone、其他已保存账户和完整owner teardown。
      await authManager.logout();
    },
  });
  authManager.onAuthStateChange(() => service.invalidate());
  registerAccountSecurityIpc(ipcMain, service, assertTrustedAppRendererEvent);
}
