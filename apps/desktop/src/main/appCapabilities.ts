/**
 * OLUME 账户能力的 main 边界：云会话与对应服务配置同时满足才可用。
 * 端点非空只表示配置就绪，不代表在线健康或后端合同已经部署。
 * 公共资源与用户自配连接保留各自边界；TapDB 仍由独立入口永久禁用。
 */
import type { ClientEndpointMap } from '@cindy/maker-shared/client-endpoints';
import { getClientEndpoint } from './clientEndpointsService.js';
import { activeSelfHostedRelay } from './device-link/selfHostedRelayRouting.js';
import {
  getActiveAppSession,
  isAppSessionBoundaryPending,
  type AppSessionMode,
} from './appSessionState.js';
import { throwIpcError } from './utils/ipcValidate.js';

export interface AppCapabilities {
  canUseCindyAccountServices: boolean;
  canUseCindyGateway: boolean;
  canUseDeviceLink: boolean;
  canUseSkillHubCloud: boolean;
  canUseCindyOAuthBroker: boolean;
  canUseCindyHeartbeat: boolean;
  canUseCindyBilling: boolean;
  canEditCloudProfile: boolean;
  canEditCloudDisplayName: boolean;
  canEditCloudAvatar: boolean;
  canEditCloudAvatarPreset: boolean;
}

export function deriveAppCapabilities(
  mode: AppSessionMode,
  boundaryPending = false,
  endpoints: Partial<ClientEndpointMap> = {},
  hasSelfHostedRelay = false,
): AppCapabilities {
  const cloud = mode === 'cloud' && !boundaryPending;
  const configured = (key: keyof ClientEndpointMap): boolean => cloud && !!endpoints[key]?.trim();
  return {
    canUseCindyAccountServices: configured('authApiBaseUrl'),
    canUseCindyGateway: configured('modelAccessApiBaseUrl'),
    canUseDeviceLink: configured('deviceLinkApiBaseUrl') || (cloud && hasSelfHostedRelay),
    canUseSkillHubCloud: configured('cindySkillHubApiBaseUrl'),
    canUseCindyOAuthBroker: configured('oauthBrokerApiBaseUrl'),
    canUseCindyHeartbeat: configured('heartbeatUrl'),
    // 预设头像与显示名独立开放；文件上传、清除、credit 账单和支付保持关闭。
    canUseCindyBilling: false,
    canEditCloudProfile: false,
    canEditCloudDisplayName: configured('authApiBaseUrl'),
    canEditCloudAvatar: false,
    canEditCloudAvatarPreset: configured('authApiBaseUrl'),
  };
}

export function getAppCapabilities(): AppCapabilities {
  const session = getActiveAppSession();
  const pending = isAppSessionBoundaryPending();
  // 本地模式和 owner 切换期间无需读取尚未初始化的端点。
  if (session.mode !== 'cloud' || pending) return deriveAppCapabilities(session.mode, pending);
  return deriveAppCapabilities(session.mode, pending, {
    authApiBaseUrl: getClientEndpoint('authApiBaseUrl'),
    modelAccessApiBaseUrl: getClientEndpoint('modelAccessApiBaseUrl'),
    deviceLinkApiBaseUrl: getClientEndpoint('deviceLinkApiBaseUrl'),
    cindySkillHubApiBaseUrl: getClientEndpoint('cindySkillHubApiBaseUrl'),
    oauthBrokerApiBaseUrl: getClientEndpoint('oauthBrokerApiBaseUrl'),
    heartbeatUrl: getClientEndpoint('heartbeatUrl'),
  }, activeSelfHostedRelay() !== null);
}

export function requireAppCapability(
  capability: keyof AppCapabilities,
  message = 'This feature requires an OLUME account.',
): void {
  const session = getActiveAppSession();
  const boundaryPending = isAppSessionBoundaryPending();
  if (getAppCapabilities()[capability]) return;
  if (boundaryPending) {
    throwIpcError(
      'PRECONDITION_FAILED',
      'App session is switching; retry after the owner boundary settles.',
    );
  }
  if (session.mode === 'cloud') {
    throwIpcError('UNSUPPORTED_CAPABILITY', 'This service is not available in this environment.');
  }
  throwIpcError('PERMISSION_DENIED', message);
}
