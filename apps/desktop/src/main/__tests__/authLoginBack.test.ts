import { readFileSync } from 'node:fs';
import { ScriptTarget, transpileModule } from 'typescript';
import { AuthApiError, reduceAuthFlow, type ProviderConfig } from '@cindy/auth-client';
import { describe, expect, it, vi } from 'vitest';
import { loginPreparingErrorState, parseDesktopLoginAction } from '../../shared/authIpc';
import { createAuthBrowserAuthorizationSlot, raceAuthBrowserCancellation } from '../authLoopbackCallback';
import { nativeOlumeAuthOrigin } from '../authServiceClient';

// Exercise production flow functions without initializing Electron or credentials.
const source = readFileSync(new URL('../authManager.ts', import.meta.url), 'utf8');
function functionSource(start: string, end: string): string {
  const offset = source.indexOf(start);
  return source
    .slice(offset, source.indexOf(end, offset))
    .replaceAll('export async function', 'async function');
}

const providers: ProviderConfig = {
  region: 'global',
  attribution: 'email',
  email: true,
  phone: false,
  social: ['google'],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setup({ cached = false, sealed = false, credentialStoreUnavailable = false, native = false } = {}) {
  const getProviders = vi.fn<() => Promise<ProviderConfig>>();
  const slot = createAuthBrowserAuthorizationSlot();
  const cancelActive = vi.fn(slot.cancelActive);
  const authorizeNativeAccount = vi.fn().mockResolvedValue({ code: 'fixture-code' });
  const exchangeAuthorizationCode = vi.fn().mockResolvedValue({ status: 'ok' });
  const acceptLoginOutcome = vi.fn().mockResolvedValue({ step: 'completed' });
  const createAuthClient = vi.fn(() => ({ getProviders, authorizeNativeAccount, exchangeAuthorizationCode }));
  const deps = {
    AuthApiError,
    reduceAuthFlow,
    parseDesktopLoginAction,
    loginPreparingErrorState,
    createAuthClient,
    authServerUrl: () => 'https://c.olume.ai',
    nativeOlumeAuthOrigin,
    generatePKCE: () => ({ codeVerifier: 'fixture-verifier', codeChallenge: 'fixture-challenge' }),
    raceAuthBrowserCancellation,
    acceptLoginOutcome,
    awaitLoginProvidersWithPreparingGate: (promise: Promise<ProviderConfig>) => promise,
    browserAuthorizationSlot: { ...slot, cancelActive },
    isLoginFlowCommitSealed: () => sealed,
    isOwnerChangeShellPending: () => false,
    credentialStoreUnavailable,
    log: { warn: vi.fn() },
    cachedProviders: native ? { ...providers, account: true, nativeAccountPassword: true } : cached ? providers : null,
    native,
  };
  const compiled = transpileModule(
    `
    let loginFlowEpoch = 1, loginFlowState = { step: 'error', code: 'REQUEST_TIMEOUT', recoverTo: 'identifier' };
    if (native) loginFlowState = { step: 'identifier', providers: cachedProviders };
    let providerConfig = cachedProviders, sessionInvalidationPromise = null;
    let loginActionPromise = null, loginActionPromiseEpoch = null, accessToken = null;
    const AUTH_REGION = 'global', activeAuthRealm = 'global';
    const credentialStoreHealth = { unavailable: credentialStoreUnavailable };
    let handledLoginEmail = null, pendingPersonalLogin = null, discoveredMethods = [];
    let pendingAccountToken = null, pendingAccountRefreshToken = null, pendingAccountMemberships = [];
    let pendingLoginTicket = 'old-ticket', pendingBindTicket = null, pendingSsoVerificationTicket = null;
    let pendingAuthRealm = null, pendingAccountDeletionRestored = false;
    ${functionSource('function resetLoginFlowState()', 'function sealLoginFlowCommit(')}
    ${functionSource('async function loadLoginProviders(', 'async function discoverOrganizationRealm(')}
    ${functionSource('export async function getLoginState()', 'async function completeLogin(')}
    ${functionSource('async function runLoginAction(', 'export async function refresh(')}
    return {
      dispatch: dispatchLoginAction,
      snapshot: () => ({ state: loginFlowState, ticket: pendingLoginTicket, epoch: loginFlowEpoch }),
    };
  `,
    { compilerOptions: { target: ScriptTarget.ES2022 } },
  ).outputText;
  return {
    ...new Function(...Object.keys(deps), compiled)(...Object.values(deps)),
    getProviders,
    cancelActive,
    authorizeNativeAccount,
    exchangeAuthorizationCode,
    acceptLoginOutcome,
    createAuthClient,
  };
}

describe('login Back without an auth-server round trip', () => {
  it.each([false, true])('preserves credential recovery and private progress (cached=%s)', async (cached) => {
    const main = setup({ cached, credentialStoreUnavailable: true });
    expect(await main.dispatch({ type: 'back' })).toEqual({
      success: false,
      code: 'CREDENTIAL_STORE_UNAVAILABLE',
      state: { step: 'error', code: 'CREDENTIAL_STORE_UNAVAILABLE', recoverTo: 'identifier' },
    });
    expect(main.snapshot().ticket).toBe('old-ticket');
    expect(main.snapshot().epoch).toBe(1);
    expect(main.cancelActive).not.toHaveBeenCalled();
    expect(main.getProviders).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'returns locally and clears private progress (cached=%s)',
    async (cached) => {
      const main = setup({ cached });
      const result = await main.dispatch({ type: 'back' });
      expect(result).toEqual({
        success: true,
        state: cached ? { step: 'identifier', providers } : { step: 'entry' },
      });
      expect(main.getProviders).not.toHaveBeenCalled();
      expect(main.snapshot().ticket).toBeNull();
      expect(main.snapshot().epoch).toBe(2);
      expect(main.cancelActive).toHaveBeenCalledOnce();
    },
  );

  it.each(['resolve', 'reject'] as const)(
    'abandons a retry and ignores its late %s',
    async (settle) => {
      const main = setup();
      const old = deferred<ProviderConfig>();
      main.getProviders.mockReturnValueOnce(old.promise);
      const retry = main.dispatch({ type: 'reset' });
      expect(await main.dispatch({ type: 'back' })).toEqual({
        success: true,
        state: { step: 'entry' },
      });
      const next = deferred<ProviderConfig>();
      main.getProviders.mockReturnValueOnce(next.promise);
      const nextRetry = main.dispatch({ type: 'reset' });
      if (settle === 'resolve') old.resolve(providers);
      else old.reject(new AuthApiError('REQUEST_TIMEOUT', 0, 'timeout'));
      expect(await retry).toMatchObject({ success: false, code: 'AUTH_FLOW_SUPERSEDED' });
      expect(main.snapshot().state).toBeNull();
      expect(await main.dispatch({ type: 'reset' })).toMatchObject({ code: 'LOGIN_BUSY' });
      next.resolve(providers);
      expect(await nextRetry).toEqual({ success: true, state: { step: 'identifier', providers } });
      expect(main.getProviders).toHaveBeenCalledTimes(2);
    },
  );

  it('does not interrupt an accepted credential commit', async () => {
    const main = setup({ sealed: true });
    expect(await main.dispatch({ type: 'back' })).toMatchObject({
      success: false,
      code: 'LOGIN_BUSY',
    });
    expect(main.snapshot().epoch).toBe(1);
    expect(main.cancelActive).not.toHaveBeenCalled();
  });
});

const nativeAction = { type: 'native-password', method: 'local', username: 'fixture-user', password: 'fixture-password' };

describe('原生密码提交沿用桌面 PKCE 会话提交边界', () => {
  it('能力宣告后停用旧浏览器账户，并以对应区固定 HTTPS 兑换', async () => {
    const main = setup({ native: true });
    expect(await main.dispatch({
      type: 'start-browser', kind: 'account', providerOrConnectionId: 'olume', label: 'OLUME',
    })).toMatchObject({ success: false, code: 'ACCOUNT_PROVIDER_DISABLED' });
    expect(await main.dispatch({ ...nativeAction, method: 'gateway' })).toMatchObject({
      success: false, code: 'ACCOUNT_PROVIDER_DISABLED',
    });
    expect(main.authorizeNativeAccount).not.toHaveBeenCalled();
    expect(await main.dispatch(nativeAction)).toMatchObject({ success: true, state: { step: 'completed' } });
    expect(main.createAuthClient).toHaveBeenCalledWith('global', 'https://c.olume.ai');
    expect(main.authorizeNativeAccount).toHaveBeenCalledExactlyOnceWith({
      username: 'fixture-user', password: 'fixture-password', method: 'local', codeChallenge: 'fixture-challenge',
    }, expect.any(AbortSignal));
    expect(main.exchangeAuthorizationCode).toHaveBeenCalledExactlyOnceWith(
      'fixture-code', 'fixture-verifier', { signal: expect.any(AbortSignal), privateTransport: true },
    );
    expect(main.acceptLoginOutcome).toHaveBeenCalledExactlyOnceWith({ status: 'ok' }, 1);
  });

  it('MFA 要求保留原表单，等待中取消会忽略迟到的授权码且允许重试', async () => {
    const main = setup({ native: true });
    main.authorizeNativeAccount.mockRejectedValueOnce(new AuthApiError('MFA_REQUIRED', 403, 'fixture'));
    expect(await main.dispatch(nativeAction)).toMatchObject({
      success: false, code: 'MFA_REQUIRED', state: { step: 'identifier' },
    });
    const delayed = deferred<{ code: string }>();
    main.authorizeNativeAccount.mockReturnValueOnce(delayed.promise);
    const waiting = main.dispatch(nativeAction);
    expect(await main.dispatch({ type: 'back' })).toMatchObject({ success: true, state: { step: 'identifier' } });
    delayed.resolve({ code: 'late-code' });
    expect(await waiting).toMatchObject({ success: false, code: 'AUTH_FLOW_SUPERSEDED' });
    expect(main.exchangeAuthorizationCode).not.toHaveBeenCalled();
    expect(await main.dispatch(nativeAction)).toMatchObject({ success: true, state: { step: 'completed' } });
    expect(main.exchangeAuthorizationCode.mock.calls[0]?.[0]).toBe('fixture-code');
  });
});
