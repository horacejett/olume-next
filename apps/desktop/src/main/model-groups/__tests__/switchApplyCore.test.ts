import { describe, expect, it, vi } from 'vitest';
import type { ModelGroupSwitchOffer } from '../../../shared/modelGroups.js';
import {
  applyModelGroupSwitchOfferCore,
  buildManualSwitchOfferFallbackPlan,
  deriveSafetyRefusalRetryIds,
} from '../switchApplyCore.js';
import { applyModelGroupSwitchOffer } from '../switchOfferCore.js';

describe('switchApplyCore', () => {
  const offer: ModelGroupSwitchOffer = {
    groupName: '主力路由',
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-sonnet-4-6',
    modelName: 'Claude Sonnet 4.6',
    sourceName: 'Anthropic',
    selection: { type: 'route', id: 'r1' },
    crossEngine: true,
    crossLocation: false,
  };

  it('derives safety refusal retry and refused turn clientIds consistently across normal, multi-hop and continue turns', () => {
    expect(deriveSafetyRefusalRetryIds({ clientId: 'u1' })).toEqual({
      retryClientId: 'u1',
      refusedTurnClientId: 'u1',
    });
    expect(deriveSafetyRefusalRetryIds({
      clientId: 'u1-retry',
      retrySourceClientId: 'u1',
    })).toEqual({
      retryClientId: 'u1',
      refusedTurnClientId: 'u1-retry',
    });
    expect(deriveSafetyRefusalRetryIds({
      clientId: 'u-cont',
      retrySourceClientId: 'u1',
      originalSyntheticTrigger: 'continue',
    })).toEqual({
      retryClientId: 'u-cont',
      refusedTurnClientId: 'u-cont',
    });
    expect(deriveSafetyRefusalRetryIds({
      clientId: 'u-cont-retry',
      retrySourceClientId: 'u1',
      supersedesUserClientId: 'u-cont',
      originalSyntheticTrigger: 'continue',
    }, 'u-cont')).toEqual({
      retryClientId: 'u-cont',
      refusedTurnClientId: 'u-cont',
    });
    expect(deriveSafetyRefusalRetryIds({
      clientId: 'u-cont-2',
      retrySourceClientId: 'u1',
      supersedesUserClientId: 'u-cont-1',
      originalSyntheticTrigger: 'continue',
    })).toEqual({
      retryClientId: 'u-cont-2',
      refusedTurnClientId: 'u-cont-2',
    });
  });

  it('builds excludeCurrentModel-aware recovery options and applies offers via pure ports', async () => {
    const safetyPlan = buildManualSwitchOfferFallbackPlan(
      offer,
      { excludeCurrentModel: true },
      {
        kind: 'active-turn',
        item: {
          clientId: 'u-cont-2',
          retrySourceClientId: 'u1',
          supersedesUserClientId: 'u-cont-1',
          originalSyntheticTrigger: 'continue',
        },
      },
    );
    expect(safetyPlan).toEqual({
      recovery: {
        retrySameSource: false,
        accountUnavailable: false,
        hasImages: false,
        manual: true,
        manualOffer: offer,
        excludeCurrentModel: true,
        retryClientId: 'u-cont-2',
        refusedTurnClientId: 'u-cont-2',
      },
      fallbackReason: 'provider_safety_refusal',
    });

    const queueHeadPlan = buildManualSwitchOfferFallbackPlan(
      offer,
      { excludeCurrentModel: true },
      { kind: 'queue-head', clientId: 'u-head' },
    );
    expect(queueHeadPlan.recovery).toMatchObject({
      accountUnavailable: false,
      excludeCurrentModel: true,
      retryClientId: 'u-head',
    });
    expect(queueHeadPlan.recovery.refusedTurnClientId).toBeUndefined();

    const normalPlan = buildManualSwitchOfferFallbackPlan(
      offer,
      { providerGroupExhausted: true },
      { kind: 'active-turn', item: { clientId: 'u1' } },
    );
    expect(normalPlan).toEqual({
      recovery: {
        retrySameSource: false,
        accountUnavailable: true,
        hasImages: false,
        manual: true,
        manualOffer: offer,
        providerGroupExhausted: true,
      },
    });

    const readRecovery = vi.fn(() => ({ kind: 'active-turn' as const, item: { clientId: 'u2' } }));
    const applyFallback = vi.fn(async () => ({ outcome: 'switched' }));
    const logWarn = vi.fn();

    expect(await applyModelGroupSwitchOfferCore({
      readOffer: async () => offer,
      readRecovery,
      applyFallback,
      logWarn,
    }, 's1', offer, { excludeCurrentModel: true })).toBe('switched');
    expect(readRecovery).toHaveBeenCalledWith('s1');
    expect(applyFallback).toHaveBeenCalledWith('s1', expect.objectContaining({
      fallbackReason: 'provider_safety_refusal',
      recovery: expect.objectContaining({
        accountUnavailable: false,
        excludeCurrentModel: true,
        retryClientId: 'u2',
        refusedTurnClientId: 'u2',
      }),
    }));

    expect(await applyModelGroupSwitchOfferCore({
      readOffer: async () => ({ ...offer, model: 'different-model' }),
      readRecovery,
      applyFallback,
      logWarn,
    }, 's1', offer, { excludeCurrentModel: true })).toBe('stale');

    expect(await applyModelGroupSwitchOfferCore({
      readOffer: async () => offer,
      applyFallback: async () => {
        throw new Error('boom');
      },
      logWarn,
    }, 's1', offer, {})).toBe('failed');
    expect(logWarn).toHaveBeenCalled();

    const applier = vi.fn(async () => 'switched' as const);
    expect(await applyModelGroupSwitchOffer(
      { sessionId: 's1', offer, providerGroupExhausted: true, excludeCurrentModel: true },
      false,
      () => applier,
    )).toBe('switched');
    expect(applier).toHaveBeenCalledWith('s1', offer, {
      providerGroupExhausted: true,
      excludeCurrentModel: true,
    });
  });
});
