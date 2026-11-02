import assert from 'node:assert/strict';

export default {
  name: 'plugin-contributions',
  entry: './plugin-contributions-fixture.tsx',
  viewport: { width: 900, height: 820 },
  real: 'PluginPublishDialog, MyPluginsPage list/detail/history, real translations, theme and route transitions',
  notCovered: 'Synthetic owner and IPC projections; no Electron, real account, ZIP transfer, moderation service or actual publication',
  stubs: {
    'src/renderer/contexts/AuthContext': `export const useAuth = () => ({ dataOwnerId: 'demo-owner', dataOwnerGeneration: 1, user: { id: 'demo-member', membershipKind: 'personal' }, mode: 'cloud' });`,
    'src/renderer/contexts/PluginReviewUpdatesContext': `export const usePluginReviewUpdates = () => ({ updates: [], refresh: async () => {}, markRead: async () => {} });`,
    'src/renderer/components/sidebar/AccountSwitcherDialog': 'export const AccountSwitcherDialog = () => null;',
    'src/renderer/hooks/useSignInToCindy': 'export const useSignInToCindy = () => async () => {};',
    'src/renderer/hooks/useMacFullscreen': 'export const useMacFullscreen = () => ({ isMac: false });',
  },
  cases: {
    default: { about: 'First contribution previews local snapshot before explicit submit' },
    pending: { about: 'Used version remains blocked without an unconfirmed operation' },
    confirmed: { about: 'After restart, used version can read the verified original receipt' },
    failed: { about: 'Preview failure leaves dialog open with no submit action' },
    loading: { about: 'Snapshot preparation remains pending without enabling submit' },
    management: { about: 'Read list, independent versions and original submission content' },
  },
  async check(page, ui) {
    const prefix = 'settings.ghosts.contribution.';
    if (ui.case === 'management') {
      await page.getByRole('heading', { name: await ui.t(prefix + 'myPlugins'), exact: true }).waitFor();
      const row = page.locator('.my-plugins-row');
      await row.waitFor();
      await ui.capture('published-list');
      await row.click();
      await page.getByRole('heading', { name: 'Meeting Notes', exact: true }).waitFor();
      await page.getByRole('region', { name: await ui.t(prefix + 'currentSubmission'), exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: await ui.t(prefix + 'submitVersion', { version: '1.2.0' }), exact: true }).count(), 0);
      await ui.capture('independent-version-facts');
      await page.locator('summary').filter({ hasText: await ui.t(prefix + 'history') }).click();
      await page.getByRole('region', { name: await ui.t(prefix + 'versionContent'), exact: true }).waitFor();
      await ui.capture('original-submission-history');
      return;
    }
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const submit = dialog.getByRole('button', { name: await ui.t(prefix + 'submitVersion', { version: '1.2.0' }), exact: true });
    if (ui.case === 'default' || ui.case === 'confirmed') {
      const action = ui.case === 'confirmed'
        ? dialog.getByRole('button', { name: await ui.t(prefix + 'viewReviewResult', { version: '1.2.0' }), exact: true }) : submit;
      await action.waitFor();
      if (ui.case === 'confirmed') assert.equal(await submit.count(), 0);
      await ui.capture('snapshot-ready');
      await action.click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.result), ui.case === 'confirmed' ? 'original-receipt' : 'new-submission');
    } else {
      if (ui.case === 'failed') await dialog.getByRole('alert').waitFor();
      if (ui.case === 'pending') await dialog.getByText(await ui.t(prefix + 'errors.PLUGIN_PENDING_RELEASE_EXISTS'), { exact: true }).first().waitFor();
      if (ui.case === 'loading') await dialog.getByText(await ui.t(prefix + 'preparing'), { exact: true }).waitFor();
      assert.equal(await submit.count(), 0);
      await ui.capture('blocked-action');
      await dialog.getByRole('button', { name: await ui.t('settings.ghosts.detail.closeDialog'), exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.result ?? null), null);
    }
  },
};
