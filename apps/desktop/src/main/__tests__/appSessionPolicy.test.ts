import { describe, expect, it } from 'vitest';

import { deriveAppCapabilities } from '../appCapabilities';
import { TEST_CLIENT_ENDPOINTS } from '../../test/vitest/clientEndpointsFixture';
import { isLocalDbOwnerCurrent, legacyMigrationOwner } from '../appSessionPolicy';

describe('local app-session policy', () => {
  it('Given 仅公共目录和对象服务 When 已登录 Then 不开放网关/账单/账户任意头像', () => {
    const capabilities = deriveAppCapabilities('cloud', false, {
      authApiBaseUrl: 'https://account.test.invalid',
      modelCatalogApiBaseUrl: 'https://catalog.test.invalid',
      ossApiBaseUrl: 'https://objects.test.invalid',
    });
    expect(capabilities.canUseCindyAccountServices).toBe(true);
    expect(capabilities.canUseCindyGateway).toBe(false);
    expect(capabilities.canUseCindyBilling).toBe(false);
    expect(capabilities.canEditCloudAvatar).toBe(false);
  });

  it('disables every Cindy account capability in local mode', () => {
    expect(deriveAppCapabilities('local')).toEqual({
      canUseCindyAccountServices: false,
      canUseCindyGateway: false,
      canUseDeviceLink: false,
      canUseSkillHubCloud: false,
      canUseCindyOAuthBroker: false,
      canUseCindyHeartbeat: false,
      canUseCindyBilling: false,
      canEditCloudProfile: false,
      canEditCloudDisplayName: false,
      canEditCloudAvatar: false,
      canEditCloudAvatarPreset: false,
    });
  });

  it('fails closed while a cloud owner boundary is pending', () => {
    expect(deriveAppCapabilities('cloud', true, TEST_CLIENT_ENDPOINTS).canUseCindyAccountServices).toBe(false);
    expect(deriveAppCapabilities('cloud', true, TEST_CLIENT_ENDPOINTS).canUseCindyGateway).toBe(false);
    expect(deriveAppCapabilities('cloud', false, TEST_CLIENT_ENDPOINTS).canUseCindyAccountServices).toBe(true);
  });

  it('rejects local DB work while the matching owner boundary is pending', () => {
    const state = { dataOwnerId: 'cloud-a' };
    expect(isLocalDbOwnerCurrent(state, 'cloud-a', false)).toBe(true);
    expect(isLocalDbOwnerCurrent(state, 'cloud-a', true)).toBe(false);
    expect(isLocalDbOwnerCurrent(state, 'cloud-b', false)).toBe(false);
  });

  it('never selects XDMaker migration for the local owner', () => {
    expect(legacyMigrationOwner({
      mode: 'local',
      dataOwnerId: 'local-v1',
      user: null,
    }, 'local-v1')).toBeNull();
  });

  it('selects migration only for a matching verified cloud owner', () => {
    expect(legacyMigrationOwner({
      mode: 'cloud',
      dataOwnerId: 'user-1',
      user: { id: 'user-1' },
    }, 'user-1')).toBe('user-1');
    expect(() => legacyMigrationOwner({
      mode: 'cloud',
      dataOwnerId: 'user-1',
      user: { id: 'user-2' },
    }, 'user-1')).toThrow(/authenticated membership/);
  });
});
