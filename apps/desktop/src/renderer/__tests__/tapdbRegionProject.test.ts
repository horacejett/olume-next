// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
const sdk = vi.hoisted(() => ({ init: vi.fn(), track: vi.fn(), setUser: vi.fn() }));
vi.mock('@/vendor/tapdb/tapdb.esm.min.js', () => ({ default: sdk }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('@/lib/makerChatStore', () => ({ makerChatStore: { subscribeAll: vi.fn(), getRunningSnapshot: () => new Map() } }));
it('Given 尚未部署统计，When 初始化生产入口，Then 不读同意状态也不初始化 SDK', async () => {
  const getAnalyticsSettings = vi.fn(async () => ({ allowed: true }));
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { getAnalyticsSettings } });
  const { initTapdb, TAPDB_PROJECT_BY_REGION } = await import('../analytics/tapdbClient');
  initTapdb();
  for (const config of Object.values(TAPDB_PROJECT_BY_REGION)) expect(config.appId).toBe('');
  expect(getAnalyticsSettings).not.toHaveBeenCalled();
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.track).not.toHaveBeenCalled();
});
