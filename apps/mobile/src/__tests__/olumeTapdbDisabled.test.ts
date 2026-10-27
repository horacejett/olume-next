import { afterEach, expect, it, vi } from 'vitest';
import { BRAND_ANALYTICS_ENABLED } from '@cindy/maker-shared/branding';

const sdk = vi.hoisted(() => ({ initializeTapdb: vi.fn(), setTapdbUserId: vi.fn(), clearTapdbUser: vi.fn() }));
const hydrateAnalyticsConsent = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('xdt-tapdb', () => sdk);
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-constants', () => ({ default: {
  nativeAppVersion: '1.0.1',
  expoConfig: { extra: { cindy: { tapdb: { clientId: 'test-id', clientToken: 'test-token' } } } },
} }));
vi.mock('../analytics/analyticsConsentStore', () => ({ hydrateAnalyticsConsent, isAnalyticsAllowed: () => true }));

afterEach(() => vi.unstubAllEnvs());

it('配置与同意均开启时，初始化/绑定/解绑/停止仍无副作用且不报错', async () => {
  vi.stubEnv('EXPO_PUBLIC_TAPTAP_CLIENT_ID', 'test-env-id');
  vi.stubEnv('EXPO_PUBLIC_TAPTAP_CLIENT_TOKEN', 'test-env-token');
  const tapdb = await import('../analytics/mobileTapdb');
  expect(BRAND_ANALYTICS_ENABLED).toBe(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(tapdb.initMobileTapdb()).resolves.toEqual({ ok: false, reason: 'disabled' });
    await expect(tapdb.setTapdbUser('test-user')).resolves.toBeUndefined();
    await expect(tapdb.clearTapdbUser()).resolves.toBeUndefined();
    await expect(tapdb.stopMobileTapdbReporting()).resolves.toBeUndefined();
  }
  expect(hydrateAnalyticsConsent).not.toHaveBeenCalled();
  for (const method of Object.values(sdk)) expect(method).not.toHaveBeenCalled();
});
