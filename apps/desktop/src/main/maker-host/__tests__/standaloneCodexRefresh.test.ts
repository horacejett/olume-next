import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshStandaloneCodexModels } from '../standaloneCodexRefresh.js';

const state = vi.hoisted(() => ({
  pending: vi.fn(), disabled: vi.fn(), placement: vi.fn(), created: vi.fn(),
  legacy: vi.fn(), pool: vi.fn(), auth: vi.fn(),
}));
vi.mock('../../appSessionState.js', () => ({ isAppSessionBoundaryPending: state.pending }));
vi.mock('../model-disable-store.js', () => ({ readModelDisableOverrides: state.disabled }));
vi.mock('../../subscription-accounts/placement.js', () => ({
  accountProviderId: state.placement,
  readCreatedSubscriptionProvidersIfReadable: state.created,
}));
vi.mock('../../subscription-accounts/store.js', () => ({
  readOpenAiLegacyAccountsIfReadable: state.legacy, readPool: state.pool,
}));
vi.mock('../codex-account-auth.js', () => ({ codexAccountState: state.auth }));

describe('standalone Codex model refresh on the desktop', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    state.pending.mockReturnValue(false);
    state.disabled.mockReturnValue({});
    state.placement.mockReturnValue('extra');
    state.created.mockReturnValue({});
    state.legacy.mockReturnValue({});
    state.pool.mockReturnValue({ accounts: [{ id: 'member' }] });
    state.auth.mockReturnValue({ authenticated: true });
  });

  it.each([false, true])('uses the original connected account only, legacy=%s', async legacy => {
    if (legacy) state.legacy.mockReturnValue({ extra: 'member' });
    const current = vi.fn();
    const refresh = vi.fn(async ({ assertCurrent }: { assertCurrent(): void }) => { assertCurrent(); return true; });
    await expect(refreshStandaloneCodexModels('extra', current, refresh)).resolves.toBe(true);
    expect(refresh).toHaveBeenCalledExactlyOnceWith({
      credentialMode: 'oauth-bearer', providerId: 'extra', assertCurrent: expect.any(Function),
    });
    expect(current).toHaveBeenCalledTimes(2);
    expect(state.auth.mock.calls).toEqual([['extra'], ['extra']]);
  });

  it.each([
    ['switching', () => state.pending.mockReturnValue(true)],
    ['disabled', () => state.disabled.mockReturnValue({ disabledProviders: { extra: true } })],
    ['unreadable pool', () => state.legacy.mockReturnValue(null)],
    ['unreadable placement', () => state.created.mockReturnValue(null)],
    ['group', () => state.created.mockReturnValue({ extra: { kind: 'openai' } })],
    ['merged into default', () => state.placement.mockReturnValue('openai')],
    ['paused', () => state.pool.mockReturnValue({ accounts: [{ id: 'member', paused: true }] })],
    ['remote', () => state.pool.mockReturnValue({ accounts: [{ id: 'member', linkedLogin: true }] })],
    ['signed out', () => state.auth.mockReturnValue({ authenticated: false })],
  ] as const)('rejects %s both before starting and while delivering', async (_name, revoke) => {
    state.legacy.mockReturnValue({ extra: 'member' });
    const refresh = vi.fn(async ({ assertCurrent }: { assertCurrent(): void }) => { revoke(); assertCurrent(); return true; });
    await expect(refreshStandaloneCodexModels('extra', vi.fn(), refresh)).rejects.toThrow('subscription changed');
    await expect(refreshStandaloneCodexModels('extra', vi.fn(), refresh)).resolves.toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
