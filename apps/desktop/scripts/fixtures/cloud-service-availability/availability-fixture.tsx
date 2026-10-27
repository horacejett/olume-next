import { mountPage } from '../../ui-page/harness';
import { LoginPage } from '../../../src/renderer/components/login/LoginPage';
import { ProfileEditDialog } from '../../../src/renderer/components/settings/ProfileEditDialog';
import { BillingSettingsSection } from '../../../src/renderer/features/billing/BillingPage';

const unavailable = async () => { throw new Error('[UNSUPPORTED_CAPABILITY] Service unavailable'); };
void mountPage({
  route: '/settings',
  host: {
    isMaximized: async () => false,
    onMaximizedChange: () => () => {},
    profileGetState: async () => ({ name: 'Fixture', avatarUrl: null }),
    profileUpdate: unavailable,
    getPrivacyConsent: async () => null,
    billing: { getCatalog: unavailable, getCreditUsage: unavailable, getBalance: unavailable,
      getCurrentSubscription: unavailable, listOrders: unavailable },
  },
  render: ctx => {
    if (ctx.case === 'profile') return <ProfileEditDialog open onOpenChange={() => {}} />;
    if (ctx.case === 'billing') return <main className="mx-auto max-w-[760px] p-8">
      <BillingSettingsSection accountId="fixture-owner" />
    </main>;
    return <LoginPage />;
  },
});
