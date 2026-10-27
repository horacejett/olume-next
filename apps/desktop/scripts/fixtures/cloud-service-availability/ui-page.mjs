import assert from 'node:assert/strict';
export default {
  name: 'cloud-service-availability', entry: './availability-fixture.tsx',
  viewport: { width: 1040, height: 760 },
  real: 'LoginPage, ProfileEditDialog, BillingSettingsSection, production translations and theme tokens',
  notCovered: 'Host replies and auth context are synthetic. Payment dialogs are stubbed (not reached in unavailable state). No real sign-in, storage, payments or desktop bootstrap.',
  stubs: {
    'src/renderer/features/billing/BillingCheckoutDialog': 'export const BillingCheckoutDialog=()=>null;',
    'src/renderer/features/billing/PlanChangeDialog': 'export const PlanChangeStatusDialog=()=>null; export const PlanChangeTargetDialog=()=>null;',
    'src/renderer/hooks/useLogin': `export const useLogin=()=>({isLoading:false,errorCode:null,
      loginState:{step:'error',code:'UNSUPPORTED_CAPABILITY',recoverTo:'identifier'},
      dispatch:async()=>true,dispatchWithResult:async()=>({success:true}),clearError:()=>{},enterLocalMode:async()=>{}});`,
    'src/renderer/contexts/AuthContext': { partial: 'export const useAuth=()=>({dataOwnerId:"fixture-owner"});' },
  },
  cases: {
    default: { about: 'Unconfigured login with local-use alternative' },
    profile: { about: 'Profile save denied, draft retained and reason visible' },
    'profile-name': { about: 'Display name saves independently; avatar operations disabled' },
    'profile-missing': { about: 'No account service, profile stays readable with editing disabled' },
    'profile-presets': { about: '30 local presets select an ID and save without crop/upload' },
    'profile-preset-failure': { about: 'Failed preset save retains the local draft' },
    billing: { about: 'Unavailable billing with no payment or retry actions' },
  },
  async check(page, ui) {
    const kind = await page.evaluate(() => window.__uiPage.ctx.case);
    if (kind.startsWith('profile-preset')) {
      await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.choosePreset'), exact: true }).click();
      assert.equal(await page.locator('button[aria-pressed="false"] img').count(), 30);
      await ui.capture('preset-gallery');
      await page.getByRole('button', { name: await ui.t('bots.guided.portrait', { number: 1 }), exact: true }).click();
      assert.equal(await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.changeAvatar'), exact: true }).isDisabled(), true);
      await page.waitForFunction(() => document.querySelector('img[alt="Fixture"]')?.naturalWidth === 256);
      await ui.capture('preset-selected');
      await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.save'), exact: true }).click();
      await page.waitForFunction(() => window.__uiPage.ctx.data.saved);
      assert.deepEqual(await page.evaluate(() => window.__uiPage.ctx.data.saved), { name: 'Fixture', accountScopeKey: 'fixture-owner', avatar: { type: 'preset', id: 'notionists-aria' } });
      if (kind === 'profile-presets') await page.waitForFunction(() => window.__uiPage.ctx.data.closed === true);
      else {
        await page.getByText(await ui.t('cloudServiceAvailability.profileUnavailable'), { exact: true }).waitFor();
        assert.equal(await page.getByRole('img', { name: 'Fixture' }).count(), 1);
      }
    } else if (kind === 'profile-name') {
      await page.getByRole('textbox').fill('Display Name');
      assert.equal(await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.changeAvatar'), exact: true }).isDisabled(), true);
      await page.getByText(await ui.t('cloudServiceAvailability.avatarUnavailable'), { exact: true }).waitFor();
      await ui.capture('name-ready');
      await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.save'), exact: true }).click();
      await page.waitForFunction(() => window.__uiPage.ctx.data.closed === true);
      assert.deepEqual(await page.evaluate(() => window.__uiPage.ctx.data.saved), { name: 'Display Name', avatar: { type: 'keep' } });
    } else if (kind === 'profile-missing') {
      await page.getByText(await ui.t('cloudServiceAvailability.profileNotConfigured'), { exact: true }).waitFor();
      assert.equal(await page.getByRole('textbox').isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.save'), exact: true }).isDisabled(), true);
    } else if (kind === 'profile') {
      await page.getByRole('textbox').fill('Local draft');
      await page.getByRole('button', { name: await ui.t('settings.userProfile.edit.save'), exact: true }).click();
      await page.getByText(await ui.t('cloudServiceAvailability.profileUnavailable'), { exact: true }).waitFor();
      assert.equal(await page.getByRole('textbox').inputValue(), 'Local draft');
    } else if (kind === 'billing') {
      await page.getByText(await ui.t('cloudServiceAvailability.billingTitle'), { exact: true }).waitFor();
      assert.equal(await page.getByRole('button').count(), 0);
    } else {
      await page.getByText(await ui.t('cloudServiceAvailability.loginTitle'), { exact: true }).waitFor();
      assert.equal(await page.getByTestId('login-error-retry').count(), 0);
    }
    await ui.capture('unavailable');
  },
};
