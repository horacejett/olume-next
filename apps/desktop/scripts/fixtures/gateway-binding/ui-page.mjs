import assert from 'node:assert/strict';
export default {
  name: 'gateway-binding',
  entry: './binding-fixture.tsx',
  viewport: { width: 1040, height: 760 },
  real: 'GatewayBindingSection, ConfirmDialog, FormField, Input, production i18n and theme',
  notCovered:
    'Synthetic host/auth context only. No desktop bootstrap, real sign-in, gateway, model invocation or credential storage.',
  stubs: {
    'src/renderer/contexts/AuthContext': {
      partial:
        'export const useAuth=()=>({mode:"cloud",isAuthenticated:true,user:{id:"fixture"},dataOwnerGeneration:1});',
    },
  },
  cases: {
    default: { about: 'Reauthorize a bound account and refresh models' },
    'connection-pending': { about: 'Binding updated while model connection refresh fails' },
    unbound: { about: 'Connect an account for an unbound deployment' },
    conflict: { about: 'Explicit replacement rejected by conflict' },
    unknown: { about: 'Unknown write outcome, explicit read without replay' },
    cancel: { about: 'Cancel during authorization, late response ignored' },
    unavailable: { about: 'Missing account service' },
  },
  async check(page, ui) {
    const kind = await page.evaluate(() => window.__uiPage.ctx.case);
    const t = (key) => ui.t(`gatewayBinding:${key}`);
    if (kind === 'unavailable') {
      await page.getByText(await t('errors.UNAVAILABLE'), { exact: true }).waitFor();
      return;
    }
    const action = kind === 'unbound' ? 'bind' : kind === 'conflict' ? 'replace' : 'reauthorize';
    await page.getByRole('button', { name: await t(action), exact: true }).click();
    const password = page.getByLabel(await t('password'), { exact: true });
    await password.waitFor();
    if (action !== 'reauthorize')
      await page.getByLabel(await t('username'), { exact: true }).fill('Fixture replacement');
    await password.fill('SYNTHETIC');
    assert.equal(await password.getAttribute('type'), 'password');
    await ui.capture('authorize');
    await page.getByRole('button', { name: await t('confirm'), exact: true }).click();
    if (kind === 'cancel')
      await page.getByRole('button', { name: await t('cancel'), exact: true }).click();
    const message =
      kind === 'cancel' || kind === 'unknown'
        ? 'errors.RESULT_UNKNOWN'
        : kind === 'conflict'
          ? 'errors.CONFLICT'
          : kind === 'connection-pending'
            ? 'connectionPending'
            : 'connected';
    await page.getByText(await t(message), { exact: true }).waitFor();
    if (kind === 'unknown') {
      await page.getByRole('button', { name: await t('refresh'), exact: true }).click();
      await page.getByText(await t(message), { exact: true }).waitFor();
    }
    assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.submitted), 1);
    await ui.capture('result');
  },
};
