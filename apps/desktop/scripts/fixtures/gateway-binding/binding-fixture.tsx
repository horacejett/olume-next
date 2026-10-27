import { mountPage } from '../../ui-page/harness';
import { GatewayBindingSection } from '../../../src/renderer/components/settings/GatewayBindingSection';
import type { GatewayBindingSubmission } from '../../../src/shared/gatewayBinding';

void mountPage({
  route: '/settings',
  host: (ctx) => {
    const snapshot = () => ({
      viewId: '135ceaa5-b05e-4335-a710-b81c11541370',
      deploymentId: 'fixture-deployment',
      binding:
        ctx.case === 'unbound' && !ctx.data.submitted
          ? null
          : {
              id: '55d09909-f248-4b89-ab77-f6ff1d7bf072',
              gatewayUserId: 1,
              username: 'Fixture account',
            },
      outcomeUnknown: ctx.case === 'unknown' && !!ctx.data.submitted,
    });
    return {
      gatewayBinding: {
        read: async () =>
          ctx.case === 'unavailable'
            ? { ok: false, code: 'UNAVAILABLE' }
            : { ok: true, view: snapshot() },
        submit: async (input: GatewayBindingSubmission) => {
          ctx.data.submitted = Number(ctx.data.submitted ?? 0) + 1;
          ctx.data.intent = input.intent;
          if (ctx.case === 'unknown') return { ok: false, code: 'RESULT_UNKNOWN' };
          if (ctx.case === 'conflict') return { ok: false, code: 'CONFLICT' };
          if (ctx.case === 'cancel') await new Promise((resolve) => setTimeout(resolve, 600));
          return {
            ok: true,
            view: { ...snapshot(), connectionReady: ctx.case !== 'connection-pending' },
          };
        },
        cancel: async () => {
          ctx.data.cancelled = true;
        },
      },
    };
  },
  render: () => (
    <main className="mx-auto max-w-[760px] p-8">
      <GatewayBindingSection />
    </main>
  ),
});
