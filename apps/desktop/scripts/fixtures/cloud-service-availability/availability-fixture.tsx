import { mountPage } from '../../ui-page/harness';
import { LoginPage } from '../../../src/renderer/components/login/LoginPage';
import { ProfileEditDialog } from '../../../src/renderer/components/settings/ProfileEditDialog';
import { BillingSettingsSection } from '../../../src/renderer/features/billing/BillingPage';

const unavailable = async () => { throw new Error('[UNSUPPORTED_CAPABILITY] Service unavailable'); };
void mountPage({
  route: '/settings',
  host: ctx => ({
    isMaximized: async () => false,
    onMaximizedChange: () => () => {},
    profileGetState: async () => ({ name: 'Fixture', avatarUrl: null,
      canEditDisplayName: ctx.case !== 'profile-missing', canEditAvatar: false }),
    profileUpdate: async (input: unknown) => {
      ctx.data.saved = input;
      if (ctx.case !== 'profile-name') return unavailable();
      return { ok: true };
    },
    getPrivacyConsent: async () => null,
    billing: { getCatalog: unavailable, getCreditUsage: unavailable, getBalance: unavailable,
      getCurrentSubscription: unavailable, listOrders: unavailable },
  }),
  render: ctx => {
    if (ctx.case.startsWith('profile')) return <ProfileEditDialog open onOpenChange={open => { ctx.data.closed = !open; }} />;
    if (ctx.case === 'billing') return <main className="mx-auto max-w-[760px] p-8">
      <BillingSettingsSection accountId="fixture-owner" />
    </main>;
    return <LoginPage />;
  },
});
