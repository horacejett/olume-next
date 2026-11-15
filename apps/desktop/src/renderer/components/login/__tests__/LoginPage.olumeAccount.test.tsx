// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reduceAuthFlow } from '@cindy/auth-client';
const login = vi.hoisted(() => ({
  value: {
    isLoading: false,
    errorCode: null as string | null,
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
  login.value.errorCode = null;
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
  await act(async () => fireEvent.click(screen.getByTestId('login-skip-entry')));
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
  await act(async () => fireEvent.click(screen.getByTestId('login-local-mode')));
  expect(login.value.enterLocalMode).toHaveBeenCalledOnce();
});

function nativeProviders({ gateway = false, local = true } = {}) {
  login.value.loginState = reduceAuthFlow(null, {
    type: 'providers-loaded',
    providers: {
      region: 'cn', attribution: 'email', email: false, phone: false, social: [],
      account: true, nativeAccountPassword: local, nativeGatewayPassword: gateway,
    },
  });
}

it('原生密码表单直接提交并立即清除密码，旧浏览器入口隐藏', () => {
  nativeProviders();
  render(<LoginPage />);
  const username = screen.getByPlaceholderText('login.nativeAccountUsername');
  const password = screen.getByPlaceholderText<HTMLInputElement>('login.nativeAccountPassword');
  expect(password.type).toBe('password');
  expect(screen.queryByTestId('login-account-button')).toBeNull();
  expect(screen.queryByTestId('login-native-account-switch')).toBeNull();
  fireEvent.change(username, { target: { value: '  fixture-user  ' } });
  fireEvent.change(password, { target: { value: '  fixture-password  ' } });
  fireEvent.click(screen.getByTestId('login-native-account-button'));
  expect(login.value.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: 'native-password', method: 'local', username: 'fixture-user', password: '  fixture-password  ',
  });
  expect(password.value).toBe('');
});

it('服务声明通道账号能力时默认以通道账号登录', () => {
  nativeProviders({ gateway: true });
  render(<LoginPage />);
  fireEvent.change(screen.getByPlaceholderText('login.nativeAccountUsername'), { target: { value: 'gateway-entry' } });
  fireEvent.change(screen.getByPlaceholderText('login.nativeAccountPassword'), { target: { value: 'gateway-secret' } });
  fireEvent.click(screen.getByTestId('login-native-account-button'));
  expect(login.value.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: 'native-password', method: 'gateway', username: 'gateway-entry', password: 'gateway-secret',
  });
});

it('可切换到独立 OLUME 账号，并清除切换前输入', () => {
  nativeProviders({ gateway: true });
  render(<LoginPage />);
  const username = screen.getByPlaceholderText<HTMLInputElement>('login.nativeAccountUsername');
  const password = screen.getByPlaceholderText<HTMLInputElement>('login.nativeAccountPassword');
  fireEvent.change(username, { target: { value: 'old-entry' } });
  fireEvent.change(password, { target: { value: 'old-secret' } });
  fireEvent.click(screen.getByTestId('login-native-account-switch'));
  expect(username.value).toBe('');
  expect(password.value).toBe('');
  fireEvent.change(username, { target: { value: 'olume-entry' } });
  fireEvent.change(password, { target: { value: 'olume-secret' } });
  fireEvent.click(screen.getByTestId('login-native-account-button'));
  expect(login.value.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: 'native-password', method: 'local', username: 'olume-entry', password: 'olume-secret',
  });
});

it('MFA 保持表单且不触发浏览器，等待期间可取消', () => {
  nativeProviders({ gateway: true });
  login.value.errorCode = 'MFA_REQUIRED';
  const view = render(<LoginPage />);
  expect(screen.getByText('login.errors.MFA_REQUIRED')).toBeTruthy();
  expect(login.value.dispatch).not.toHaveBeenCalled();
  login.value.isLoading = true;
  view.rerender(<LoginPage />);
  fireEvent.click(screen.getByRole('button', { name: 'login.cancel' }));
  expect(login.value.dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'back' });
});
