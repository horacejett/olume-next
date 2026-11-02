import assert from 'node:assert/strict';
export default {
  name: 'provider-share-quota', entry: './fixture.tsx', viewport: { width: 640, height: 500 },
  real: 'UnifiedModelRail authorized weekly quota, useDeviceProviderSubscriptionCard, QuotaHoverCard and remote-detail scrolling',
  notCovered: 'Real accounts or transport; share relationships and subscription mirrors are synthetic',
  stubs: {
    'src/renderer/contexts/AuthContext': { partial: 'export const useOptionalAuthUser = () => null;' },
    'src/renderer/features/provider-share/providerShareStore': { partial: 'export const useProviderShareReceived = () => ({ received: window.providerQuotaFixture.received, loaded: true });' },
    'src/renderer/hooks/useClaudeSubscriptionUsage': 'export const useClaudeSubscriptionUsage = () => null;',
    'src/renderer/hooks/useRemoteClaudeSubscriptionUsage': 'export const useRemoteClaudeSubscriptionUsage = deviceId => deviceId ? window.providerQuotaFixture.usage : null;',
    'src/renderer/hooks/useCodexRateLimits': 'export const useCodexRateLimits = () => ({ snapshot: null });',
    'src/renderer/hooks/useAccountUsage': { partial: 'export const useAccountUsage = () => null;' },
    'src/renderer/hooks/useXaiSubscriptionUsage': 'export const useXaiSubscriptionUsage = () => null; export const requestXaiSubscriptionRefresh = () => {};',
    'src/renderer/hooks/useRemoteDeviceUsage': 'export const useRemoteCodexAccountUsage = () => null; export const useRemoteXaiSubscriptionUsage = () => null; export const selectRemoteCodexAccountUsage = () => null;',
  },
  cases: { default: { about: 'Authorized share weekly bar and own remote subscription detail' },
    unavailable: { about: 'No quota or empty card when access or the remote mirror is unavailable' },
    short: { about: 'Long model detail remains scrollable in a short window', viewport: { width: 640, height: 320 } } },
  async ready(page) { await page.getByTestId('own-remote-provider-models').waitFor(); },
  async check(page, ui) {
    const bar = page.locator('[data-weekly-remaining]');
    if (ui.case === 'unavailable') {
      assert.equal(await bar.count(), 0);
      assert.equal(await page.getByTestId('provider-usage-module').count(), 0);
      return;
    }
    await bar.waitFor();
    assert.equal(await bar.getAttribute('data-weekly-remaining'), '21');
    assert.equal(await page.getByTestId('provider-usage-module').count(), 1);
    const scroll = page.getByTestId('provider-detail-scroll');
    assert.equal(await scroll.evaluate(el => el.scrollHeight > el.clientHeight), true);
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await ui.capture('scrolled-models');
  },
};
