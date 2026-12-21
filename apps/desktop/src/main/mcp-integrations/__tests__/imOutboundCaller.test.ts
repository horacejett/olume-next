import { describe, expect, it } from 'vitest';
import { createImOutboundCallerAuthorizer, evaluateImOutboundCallerPolicy, ImOutboundError } from '../imOutboundCaller.js';

describe('olume_im caller authorization policy', () => {
  it('allows ordinary user tasks, group-bound sessions operated by the user, and user-triggered IM DM/group turns', () => {
    for (const source of [
      'desktop',
      'scheduler',
      'plugin',
      'cindy-make',
      'learn',
      'telegram',
      'feishu',
      'discord',
      'discord-hook',
      'slack',
      'wecom',
      'wecom-hook',
      'dingtalk',
      'wechat',
      'imessage',
    ]) {
      expect(
        evaluateImOutboundCallerPolicy({
          sessionRow: { source, status: 'active', botId: null },
          channelScope: null,
          accountScopedInput: true,
        }),
      ).toEqual({ allowed: true });
    }

    for (const chatKind of ['direct', 'group'] as const) {
      expect(
        evaluateImOutboundCallerPolicy({
          sessionRow: { source: 'feishu', status: 'archived', botId: null },
          channelScope: { companion: false, chatKind, requesterIsOwner: true },
          accountScopedInput: false,
        }),
      ).toEqual({ allowed: true });
    }
  });

  it('fails closed on non-users, companions, shared guests, unscoped non-channel turns, and X/shared/bot sessions', () => {
    for (const chatKind of ['direct', 'group'] as const) {
      expect(
        evaluateImOutboundCallerPolicy({
          sessionRow: { source: 'feishu', status: 'active', botId: null },
          channelScope: { companion: false, chatKind, requesterIsOwner: false },
          accountScopedInput: false,
        }),
      ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });
    }

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: { source: 'desktop', status: 'active', botId: 'bot-companion' },
        channelScope: null,
        accountScopedInput: true,
      }),
    ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: { source: 'telegram', status: 'active', botId: null },
        channelScope: { companion: true, chatKind: 'direct', requesterIsOwner: true },
        accountScopedInput: false,
      }),
    ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: { source: 'feishu', status: 'active', botId: null },
        channelScope: null,
        sharedGuestTurnActive: true,
        accountScopedInput: true,
      }),
    ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: { source: 'feishu', status: 'active', botId: null },
        channelScope: null,
        accountScopedInput: false,
      }),
    ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: { source: 'feishu', status: 'active', botId: null },
        channelScope: null,
      }),
    ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: { source: 'desktop', status: 'deleted', botId: null },
        channelScope: null,
        accountScopedInput: true,
      }),
    ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });

    for (const source of ['shared', 'x', 'bot']) {
      expect(
        evaluateImOutboundCallerPolicy({
          sessionRow: { source, status: 'active', botId: null },
          channelScope: null,
          accountScopedInput: true,
        }),
      ).toMatchObject({ allowed: false, code: 'PERMISSION_DENIED' });
    }

    expect(
      evaluateImOutboundCallerPolicy({
        sessionRow: null,
        channelScope: null,
        accountScopedInput: true,
      }),
    ).toMatchObject({ allowed: false, code: 'CALLER_UNAVAILABLE' });
  });
});

describe('olume_im caller authorizer lifecycle', () => {
  function createAuthorizerHarness(overrides?: {
    source?: string;
    status?: string;
    botId?: string | null;
    channelScope?: {
      companion: boolean;
      chatKind: 'direct' | 'group';
      requesterIsOwner: boolean;
      assertCurrent?: () => void;
    } | null;
    sharedGuestTurnActive?: boolean;
    accountScopedInput?: boolean;
    onLoadSessionRow?: () => Promise<void> | void;
  }) {
    const dbToken = { id: 'db-1' };
    const state = {
      db: dbToken as { id: string } | null,
      accountScope: 'acct-1',
      boundaryPending: false,
      sessionInstanceId: 'inst-1' as string | undefined,
      inputBoundary: 'inst-1:1',
      inputKey: '{"input":{"clientId":"turn-1"},"executing":true}',
      channelScope: overrides?.channelScope ?? null,
      sharedGuestTurnActive: overrides?.sharedGuestTurnActive ?? false,
      accountScopedInput: overrides?.accountScopedInput ?? true,
      sessionRow: {
        source: overrides?.source ?? 'feishu',
        status: overrides?.status ?? 'active',
        botId: overrides?.botId ?? null,
      } as { source: string; status: string; botId: string | null } | null,
    };
    const authorizeCaller = createImOutboundCallerAuthorizer({
      getDb: () => state.db,
      getActiveAccountScopeKey: () => state.accountScope,
      isAppSessionBoundaryPending: () => state.boundaryPending,
      getSessionInstanceId: () => state.sessionInstanceId,
      getInputBoundary: () => state.inputBoundary,
      getInputKey: () => state.inputKey,
      readChannelScope: () => state.channelScope,
      isSharedGuestTurnActive: () => state.sharedGuestTurnActive,
      isActiveInputAccountScoped: () => state.accountScopedInput,
      loadSessionRow: async () => {
        await overrides?.onLoadSessionRow?.();
        return state.sessionRow;
      },
    });
    return {
      state,
      authorize: () => authorizeCaller({
        sessionId: 'sess-1',
        sessionInstanceId: 'inst-1',
        agentKind: 'claude-code',
        workingDir: '/tmp',
      }),
    };
  }

  it('authorizes user client turns on IM/group-bound sessions and revalidates mid-flight boundaries', async () => {
    const { state, authorize } = createAuthorizerHarness({
      source: 'feishu',
      status: 'archived',
      channelScope: null,
      accountScopedInput: true,
    });
    const lease = await authorize();
    expect(() => lease.assertCurrent()).not.toThrow();

    state.sharedGuestTurnActive = true;
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.sharedGuestTurnActive = false;

    state.accountScopedInput = false;
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.accountScopedInput = true;

    state.inputKey = '{"input":{"clientId":"turn-2"},"executing":true}';
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.inputKey = '{"input":{"clientId":"turn-1"},"executing":true}';

    state.inputBoundary = 'inst-1:2';
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.inputBoundary = 'inst-1:1';

    state.boundaryPending = true;
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.boundaryPending = false;

    state.sessionInstanceId = 'inst-2';
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.sessionInstanceId = 'inst-1';

    state.accountScope = 'acct-2';
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    state.accountScope = 'acct-1';

    state.db = { id: 'db-2' };
    expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
  });

  it('authorizes user IM DM and group turns when coordinator accountScopedInput is false and enforces scope/guest invalidation', async () => {
    for (const chatKind of ['direct', 'group'] as const) {
      let scopeValid = true;
      const scope = {
        companion: false,
        chatKind,
        requesterIsOwner: true,
        assertCurrent: () => {
          if (!scopeValid) throw new Error('DISCORD_IDENTITY_CHANGED');
        },
      };
      const { state, authorize } = createAuthorizerHarness({
        source: 'feishu',
        channelScope: scope,
        accountScopedInput: false,
      });
      const lease = await authorize();
      expect(() => lease.assertCurrent()).not.toThrow();

      state.sharedGuestTurnActive = true;
      expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
      state.sharedGuestTurnActive = false;

      scopeValid = false;
      expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
      scopeValid = true;

      state.inputKey = '{"input":{"clientId":"turn-2"},"executing":true}';
      expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
      state.inputKey = '{"input":{"clientId":"turn-1"},"executing":true}';

      state.channelScope = { companion: false, chatKind, requesterIsOwner: true };
      expect(() => lease.assertCurrent()).toThrow(ImOutboundError);

      state.channelScope = null;
      expect(() => lease.assertCurrent()).toThrow(ImOutboundError);
    }
  });

  it('rejects mid-authorization boundary changes while loadSessionRow is in flight', async () => {
    const { state, authorize } = createAuthorizerHarness({
      source: 'feishu',
      channelScope: null,
      accountScopedInput: true,
      onLoadSessionRow: () => {
        state.inputKey = '{"input":{"clientId":"turn-2"},"executing":true}';
      },
    });
    await expect(authorize()).rejects.toMatchObject({ code: 'CALLER_CHANGED' });
  });

  it('rejects non-user IM turns, companion turns, shared guests, unscoped non-channel turns, and missing session context', async () => {
    const guestGroup = createAuthorizerHarness({
      source: 'feishu',
      channelScope: { companion: false, chatKind: 'group', requesterIsOwner: false },
      accountScopedInput: false,
    });
    await expect(guestGroup.authorize()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    const companionTurn = createAuthorizerHarness({
      source: 'wechat',
      channelScope: { companion: true, chatKind: 'direct', requesterIsOwner: true },
      accountScopedInput: false,
    });
    await expect(companionTurn.authorize()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    const sharedGuest = createAuthorizerHarness({
      source: 'desktop',
      sharedGuestTurnActive: true,
      accountScopedInput: true,
    });
    await expect(sharedGuest.authorize()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    const unscopedTurn = createAuthorizerHarness({
      source: 'feishu',
      channelScope: null,
      accountScopedInput: false,
    });
    await expect(unscopedTurn.authorize()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    const missingDb = createAuthorizerHarness();
    missingDb.state.db = null;
    await expect(missingDb.authorize()).rejects.toMatchObject({ code: 'CALLER_UNAVAILABLE' });
  });
});
