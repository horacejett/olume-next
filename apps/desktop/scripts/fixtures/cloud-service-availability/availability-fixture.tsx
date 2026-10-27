import { mountPage } from '../../ui-page/harness';
import { LoginPage } from '../../../src/renderer/components/login/LoginPage';
import { ProfileEditDialog } from '../../../src/renderer/components/settings/ProfileEditDialog';
import { BillingSettingsSection } from '../../../src/renderer/features/billing/BillingPage';
import { useState } from 'react';

function LoopbackProfile() {
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>Open profile</button><ProfileEditDialog open={open} onOpenChange={setOpen} /></>;
}

const unavailable = async () => { throw new Error('[UNSUPPORTED_CAPABILITY] Service unavailable'); };
void mountPage({
  route: '/settings',
  host: ctx => ({
    isMaximized: async () => false,
    onMaximizedChange: () => () => {},
    onAuthStateChange: () => () => {},
    profileGetState: async () => ({ name: 'Fixture',
      avatarUrl: ctx.case === 'profile-loopback' ? 'http://127.0.0.1:49157/assets/avatars/notionists-aria.png' : null,
      ...(ctx.case.startsWith('profile-preset') ? { accountScopeKey: 'fixture-owner' } : {}),
      canEditDisplayName: ctx.case !== 'profile-missing', canEditAvatar: false,
      canEditAvatarPreset: ctx.case.startsWith('profile-preset') || ctx.case === 'profile-loopback' }),
    profileChooseAvatar: async () => { throw new Error('预设不可调用文件上传'); },
    profileUpdate: async (input: unknown) => {
      ctx.data.saved = input;
      if (ctx.case !== 'profile-name' && ctx.case !== 'profile-presets') return unavailable();
      return { ok: true };
    },
    getPrivacyConsent: async () => null,
    billing: { getCatalog: unavailable, getCreditUsage: unavailable, getBalance: unavailable,
      getCurrentSubscription: unavailable, listOrders: unavailable },
  }),
  render: ctx => {
    if (ctx.case === 'profile-loopback') return <LoopbackProfile />;
    if (ctx.case.startsWith('profile')) return <ProfileEditDialog open onOpenChange={open => { ctx.data.closed = !open; }} />;
    if (ctx.case === 'billing') return <main className="mx-auto max-w-[760px] p-8">
      <BillingSettingsSection accountId="fixture-owner" />
    </main>;
    return <LoginPage />;
  },
});
