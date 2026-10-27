// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reduceAuthFlow } from '@cindy/auth-client';
const login = vi.hoisted(() => ({
  value: {
    isLoading: false,
    errorCode: null,
    loginState: null as unknown,
    dispatch: vi.fn(async () => true),
    dispatchWithResult: vi.fn(async () => ({ success: true, code: null })),
    enterLocalMode: vi.fn(async () => undefined),
    clearError: vi.fn(),
  },
}));
const consent = vi.hoisted(() => vi.fn());
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useLogin', () => ({ useLogin: () => login.value }));
vi.mock('@/components/title-bar/WindowControls', () => ({ WindowControls: () => null }));
import { LoginPage } from '../LoginPage';
beforeEach(() => {
  login.value.loginState = reduceAuthFlow(null, {
    type: 'providers-loaded',
    providers: {
      region: 'cn',
      attribution: 'email',
      email: false,
      phone: false,
      social: [],
      account: true,
    },
  });
  login.value.isLoading = false;
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { platform: 'darwin', acceptPrivacyConsent: consent },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('已有账户通过系统浏览器授权，桌面不渲染密码或原社交入口', () => {
  const view = render(<LoginPage />);
  expect(view.container.querySelector('input[type=password]')).toBeNull();
  expect(screen.queryByTestId('login-social-sso')).toBeNull();
  fireEvent.click(screen.getByTestId('login-account-button'));
  expect(login.value.dispatch).toHaveBeenCalledWith({
    type: 'start-browser',
    kind: 'account',
    providerOrConnectionId: 'olume',
    label: 'login.accountServiceTitle',
  });
  expect(consent).not.toHaveBeenCalled();
});
it('本地模式继续可达，不虚构尚未提供的隐私同意记录', async () => {
  render(<LoginPage />);
  fireEvent.click(screen.getByTestId('login-skip-entry'));
  await Promise.resolve();
  expect(login.value.enterLocalMode).toHaveBeenCalledTimes(1);
  expect(consent).not.toHaveBeenCalled();
});
it('授权进行中不重复发起', () => {
  login.value.isLoading = true;
  render(<LoginPage />);
  fireEvent.click(screen.getByTestId('login-account-button'));
  expect(login.value.dispatch).not.toHaveBeenCalled();
});

it('未配置登录服务时说明本地替代路径，不引导反复重试', async () => {
  login.value.loginState = { step: 'error', code: 'UNSUPPORTED_CAPABILITY', recoverTo: 'identifier' };
  render(<LoginPage />);
  expect(screen.getByText('cloudServiceAvailability.loginTitle')).toBeTruthy();
  expect(screen.getByText('cloudServiceAvailability.localAlternative')).toBeTruthy();
  expect(screen.queryByTestId('login-error-retry')).toBeNull();
  fireEvent.click(screen.getByTestId('login-local-mode'));
  await Promise.resolve();
  expect(login.value.enterLocalMode).toHaveBeenCalledOnce();
});
