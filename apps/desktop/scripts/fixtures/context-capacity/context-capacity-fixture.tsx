import { mountPage, subscription, forbid } from '../../ui-page/harness';
import { ContextCapacityRing } from '../../../src/renderer/components/status/ContextCapacityRing';

let sessionBudget: number | null = null;

mountPage({
  route: '/cc-agent/fixture-session',
  host: (ctx) => ({
    localDb: {
      sessions: {
        update: async (_id: string, patch: { contextWindowBudget?: number | null }) => {
          if ('contextWindowBudget' in patch) sessionBudget = patch.contextWindowBudget ?? null;
          return { ok: true, data: { id: 'fixture-session' } };
        },
      },
    },
    maker: {
      getSessionContextWindowBounds: async () => {
        if (ctx.data.unknown) return null;
        if (ctx.data.claude) {
          return {
            providerId: 'xd',
            defaultWindow: 400_000,
            maxWindow: 1_000_000,
            modelLimit: null,
            budget: sessionBudget,
            budgetCustomized: sessionBudget !== null,
            defaultEffectiveWindow: 400_000,
            maxEffectiveWindow: 1_000_000,
          };
        }
        return {
          providerId: 'xd',
          defaultWindow: 272_000,
          maxWindow: 1_050_000,
          modelLimit: ctx.data.shared ? 272_000 : null,
          budget: sessionBudget,
          budgetCustomized: sessionBudget !== null,
          defaultEffectiveWindow: 272_000,
          maxEffectiveWindow: 1_050_000,
        };
      },
      setContextWindowBudget: async (_sessionId: string, budget: number | null) => {
        sessionBudget = budget;
      },
      getModelContextLimit: async () => ({
        limit: null,
        isCustomized: false,
        ...(ctx.data.claude
          ? { compaction: { pct: 90, isCustomized: false } }
          : {
              codexContext: {
                contextWindow: ctx.data.shared ? 536_000 : 272_000,
                usableContextWindow: ctx.data.shared ? 509_200 : 258_400,
                autoCompactTokenLimit: ctx.data.shared ? 482_400 : 244_800,
                pendingApply: false,
              },
            }),
      }),
      onProvidersChanged: subscription('providersChanged'),
      usage: {
        getModelPricing: async () => ({
          xd: {
            'fixture-model': {
              providerId: 'xd',
              modelId: 'fixture-model',
              currency: 'USD',
              source: 'gateway',
              approximate: false,
              inputPerMtok: 10,
              outputPerMtok: 30,
              inputTokenPriceBands: [
                { minInputTokens: 0, maxInputTokens: 512_000, inputPerMtok: 10 },
                { minInputTokens: 512_000, inputPerMtok: 20 },
              ],
            },
            'claude-opus-4-6': {
              providerId: 'xd',
              modelId: 'claude-opus-4-6',
              currency: 'USD',
              source: 'gateway',
              approximate: false,
              inputPerMtok: 5,
              outputPerMtok: 25,
            },
          },
        }),
        getReferenceModelPricing: async () => null,
        onModelPricingChanged: subscription('pricingChanged'),
        onReferenceModelPricingChanged: subscription('referencePricingChanged'),
      },
    },
  }),
  render: (ctx) => (
    <div className="flex h-screen items-end justify-end bg-content-area p-6">
      <div className="flex items-center gap-3" data-testid="context-footer">
        <ContextCapacityRing
          sessionId="fixture-session"
          providerId="xd"
          agentDeviceId={ctx.data.shared ? 'share:team' : undefined}
          providers={ctx.data.shared ? { providers: [{
            id: 'xd', name: 'Shared', source: 'user', agents: ['codex'], auth: { method: 'apiKey' }, routing: {},
            models: { codex: [{
              id: 'fixture-model', name: 'Shared model', contextWindow: 272_000, contextWindowMax: 1_050_000,
              contextWindowOverride: 536_000, contextWindowVerified: true, efforts: [], defaultEffort: null,
            }] },
          }] } : undefined}
          model={ctx.data.unknown ? 'unknown' : ctx.data.claude ? 'claude-opus-4-6' : 'fixture-model'}
          vendorKey={ctx.data.codex ? 'codex' : 'cc'}
          contextTokens={ctx.data.shared ? 64_320 : ctx.data.claude ? 160_000 : ctx.data.high ? 250_240 : 32_640}
          sdkContextWindow={ctx.data.shared ? 509_200 : ctx.data.claude ? 400_000 : 272_000}
          disabled={ctx.data.readOnly === true}
          onCompact={!ctx.data.codex && !ctx.data.readOnly ? forbid('compact') : undefined}
        />
      </div>
    </div>
  ),
});
