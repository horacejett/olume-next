import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  mode: 'local' as 'local' | 'cloud',
  boundaryPending: false,
  ownerStable: true,
  endpoints: {} as Record<string, string>,
  hasSelfHostedRelay: false,
}));

vi.mock('../device-link/selfHostedRelayRouting.js', () => ({
  activeSelfHostedRelay: () => state.hasSelfHostedRelay ? { relayId: 'test-relay' } : null,
}));

vi.mock('../appSessionState.js', () => ({
  getActiveAppSession: () => ({ mode: state.mode, dataOwnerId: 'owner-a', generation: 0 }),
  isAppSessionBoundaryPending: () => state.boundaryPending,
}));

vi.mock('../authBoundaryQuarantine.js', () => ({
  isGhostSkillProjectionBoundaryStableForOwner: () => state.ownerStable,
}));

vi.mock('../clientEndpointsService.js', () => ({
  getClientEndpoint: (key: string) => state.endpoints[key] ?? '',
}));

import { TEST_CLIENT_ENDPOINTS } from '../../test/vitest/clientEndpointsFixture';
import { getAppCapabilities, requireAppCapability } from '../appCapabilities.js';

describe('requireAppCapability IPC errors', () => {
  beforeEach(() => {
    state.mode = 'local';
    state.boundaryPending = false;
    state.ownerStable = true;
    state.endpoints = { ...TEST_CLIENT_ENDPOINTS };
    state.hasSelfHostedRelay = false;
  });

  it('自建中转只开放当前云 owner 的设备能力，切换账户和本地模式仍拒绝', () => {
    state.endpoints = {};
    state.hasSelfHostedRelay = true;
    expect(getAppCapabilities().canUseDeviceLink).toBe(false);
    state.mode = 'cloud';
    expect(() => requireAppCapability('canUseDeviceLink')).not.toThrow();
    expect(getAppCapabilities()).toMatchObject({
      canUseCindyGateway: false, canUseCindyAccountServices: false,
      canUseSkillHubCloud: false, canUseCindyBilling: false,
    });
    state.boundaryPending = true;
    expect(() => requireAppCapability('canUseDeviceLink')).toThrow(/\[PRECONDITION_FAILED\]/);
    state.boundaryPending = false;
    state.hasSelfHostedRelay = false;
    expect(() => requireAppCapability('canUseDeviceLink')).toThrow(/\[UNSUPPORTED_CAPABILITY\]/);
  });

  it('仅账户与模型部署时，不开放其它云服务且报告未支持', () => {
    state.mode = 'cloud';
    state.endpoints = {
      authApiBaseUrl: 'https://account.test.invalid',
      modelAccessApiBaseUrl: 'https://models.test.invalid',
      skillhubApiBaseUrl: 'https://legacy-skills.test.invalid',
    };
    expect(getAppCapabilities()).toMatchObject({
      canUseCindyAccountServices: true, canUseCindyGateway: true,
      canEditCloudDisplayName: true, canEditCloudAvatar: false, canEditCloudAvatarPreset: true, canEditCloudProfile: false,
      canUseDeviceLink: false, canUseSkillHubCloud: false,
      canUseCindyOAuthBroker: false, canUseCindyHeartbeat: false,
    });
    expect(() => requireAppCapability('canUseSkillHubCloud')).toThrow(/\[UNSUPPORTED_CAPABILITY\]/);
    state.endpoints.cindySkillHubApiBaseUrl = 'https://skills.test.invalid';
    expect(() => requireAppCapability('canUseSkillHubCloud')).not.toThrow();
    expect(() => requireAppCapability('canUseDeviceLink')).toThrow(/\[UNSUPPORTED_CAPABILITY\]/);
  });

  it('无配置云会话不会借其它地址启用服务', () => {
    state.mode = 'cloud';
    state.endpoints = {};
    expect(Object.values(getAppCapabilities()).every(value => value === false)).toBe(true);
  });

  it('encodes unavailable account capabilities as permission errors', () => {
    expect(() => requireAppCapability('canUseSkillHubCloud')).toThrow(/\[PERMISSION_DENIED\]/);
  });

  it('encodes owner-boundary failures as retryable precondition errors', () => {
    state.mode = 'cloud';
    state.boundaryPending = true;
    expect(() => requireAppCapability('canUseDeviceLink')).toThrow(/\[PRECONDITION_FAILED\]/);
  });

  it('keeps normal cloud capabilities available when only the Ghost projection owner differs', () => {
    state.mode = 'cloud';
    state.ownerStable = false;
    expect(() => requireAppCapability('canUseCindyAccountServices')).not.toThrow();
    expect(() => requireAppCapability('canUseCindyGateway')).not.toThrow();
    expect(() => requireAppCapability('canUseDeviceLink')).not.toThrow();
    expect(() => requireAppCapability('canUseSkillHubCloud')).not.toThrow();
    expect(() => requireAppCapability('canUseCindyOAuthBroker')).not.toThrow();
    expect(() => requireAppCapability('canUseCindyHeartbeat')).not.toThrow();
  });
});
