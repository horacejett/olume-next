import { AppFrame, mountPage } from '../../ui-page/harness';
import { UserProfileCard } from '../../../src/renderer/components/settings/UserProfileCard';
import { createIpcError } from '../../../src/shared/ipc-errors';
import type {
  AccountSecurityInput,
  AccountSecurityView,
} from '../../../src/shared/accountSecurity';

void mountPage({
  route: '/settings',
  host: (ctx) => ({
    accountSecurity: {
      prepare: async (): Promise<AccountSecurityView> => ({
        viewId: '55d09909-f248-4b89-ab77-f6ff1d7bf072',
        outcome:
          ctx.data.submitted && ctx.case === 'unknown'
            ? 'unknown'
            : ctx.data.submitted && ctx.case === 'changed'
              ? 'changed'
              : 'ready',
        retryAt: ctx.data.submitted && ctx.case === 'rate' ? Date.now() + 600_000 : undefined,
        recoveryAvailable: ctx.case === 'recovery-code' ? true : undefined,
      }),
      submit: async (input: AccountSecurityInput) => {
        ctx.data.submitted = Number(ctx.data.submitted ?? 0) + 1;
        ctx.data.intent = input.intent;
        if (ctx.case === 'recovery-code') return 'SYNTHETIC_'.padEnd(43, 'R');
        if (ctx.case === 'unknown')
          throw createIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '合成未知结果');
        if (ctx.case === 'changed')
          throw createIpcError('ACCOUNT_SECURITY_SIGNOUT_FAILED', '合成本机退出失败');
        if (ctx.case === 'rate') throw createIpcError('ACCOUNT_SECURITY_RATE_LIMITED', '合成限流');
        if (ctx.case === 'default')
          throw createIpcError('ACCOUNT_SECURITY_CURRENT_PASSWORD_WRONG', '合成密码错误');
      },
      cancel: async () => {
        ctx.data.cancelled = true;
      },
      signOut: async () => {
        ctx.data.signedOut = true;
      },
    },
  }),
  render: () => (
    <AppFrame>
      <main className="mx-auto w-full max-w-[880px] p-6">
        <UserProfileCard />
      </main>
    </AppFrame>
  ),
});
