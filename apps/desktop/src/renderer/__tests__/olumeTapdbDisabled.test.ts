// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { BRAND_ANALYTICS_ENABLED } from '@cindy/maker-shared/branding';

const sdk = vi.hoisted(() => ({
  init: vi.fn(), track: vi.fn(), pvEvent: vi.fn(), setUser: vi.fn(),
  logout: vi.fn(), optInTracking: vi.fn(), optOutTracking: vi.fn(), setSuperProperties: vi.fn(),
}));
const subscribeAll = vi.hoisted(() => vi.fn());
vi.mock('@/vendor/tapdb/tapdb.esm.min.js', () => ({ default: sdk }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('@/lib/makerChatStore', () => ({ makerChatStore: { subscribeAll } }));
// 模拟未来误填项目配置，确保禁用不依赖空地址；真实品牌开关不 mock。
vi.mock('../analytics/tapdbDeployment', () => ({
  TAPDB_PROJECT_BY_REGION: Object.fromEntries(['cn', 'global', 'dev'].map(region => [region, {
    appId: 'configured-test-project', serverUrl: 'https://example.invalid/events',
  }])),
}));

afterEach(() => vi.unstubAllGlobals());

it('即使配置齐全且 IPC 允许，重复初始化和交互也不调用 SDK 或挂载统计订阅', async () => {
  const getAnalyticsSettings = vi.fn(async () => ({ allowed: true }));
  const onAnalyticsSettingsChange = vi.fn();
  const onAuthStateChange = vi.fn();
  vi.stubGlobal('electronAPI', { getAnalyticsSettings, onAnalyticsSettingsChange, onAuthStateChange });
  const { initTapdb } = await import('../analytics/tapdbClient');

  expect(BRAND_ANALYTICS_ENABLED).toBe(false);
  expect(() => { initTapdb(); initTapdb(); }).not.toThrow();
  for (const event of ['focus', 'keydown', 'pointerdown']) window.dispatchEvent(new Event(event));
  document.dispatchEvent(new Event('visibilitychange'));

  expect(getAnalyticsSettings).not.toHaveBeenCalled();
  expect(onAnalyticsSettingsChange).not.toHaveBeenCalled();
  expect(onAuthStateChange).not.toHaveBeenCalled();
  expect(subscribeAll).not.toHaveBeenCalled();
  for (const method of Object.values(sdk)) expect(method).not.toHaveBeenCalled();
});
