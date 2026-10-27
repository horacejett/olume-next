import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/unused' } }));
vi.mock('../maker-host/logger-adapter.js', () => ({ desktopMakerLogger: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) } }));
vi.mock('../maker-host/override-settings-file.js', () => ({ createOverrideSettingsFile: () => ({ read: () => ({ privacyConsentAccepted: true, analyticsEnabled: true }) }) }));
it('正式打包、已同意和开发逃生环境变量都不能启用 OLUME 长期禁用的统计', async () => {
  vi.stubEnv('XDT_TAPDB_DEV', '1');
  try {
    const { isAnalyticsAllowed } = await import('../analytics-settings-store');
    expect(isAnalyticsAllowed()).toBe(false);
  } finally { vi.unstubAllEnvs(); }
});
