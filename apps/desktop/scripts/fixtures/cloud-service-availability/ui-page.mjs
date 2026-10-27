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
    billing: { about: 'Unavailable billing with no payment or retry actions' },
  },
  async check(page, ui) {
    const kind = await page.evaluate(() => window.__uiPage.ctx.case);
    if (kind === 'profile') {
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
