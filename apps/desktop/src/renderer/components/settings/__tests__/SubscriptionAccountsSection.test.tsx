// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { SubscriptionAccountsSection } from '../SubscriptionAccountsSection';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const provider: ProviderView = {
  id: 'openai', source: 'builtin', name: 'OpenAI', auth: { method: 'oauth', native: 'codex' },
  routing: {}, agents: ['codex'], models: {}, connected: true,
};
const command = vi.fn();
const changed = vi.fn();
const off = vi.fn();
const pool = (identity: string) => ({
  providerId: 'openai', configured: false, strategy: 'expiring',
  accounts: [{ id: 'default', identity, status: 'ready' }],
});
beforeEach(() => {
  setDataOwnerGeneration('a', 1);
  command.mockReset().mockResolvedValue(pool('first@example.test'));
  changed.mockReset().mockReturnValue(off);
  off.mockReset();
  vi.stubGlobal('electronAPI', { subscriptionAccounts: { command, onChanged: changed } });
});
afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null, 0);
  vi.unstubAllGlobals();
});

it('订阅详情读取授权状态、支持刷新与键盘可达的折叠，卸载后停止监听', async () => {
  const view = render(<SubscriptionAccountsSection provider={provider} />);
  expect(await screen.findByText('first@example.test')).toBeTruthy();
  expect(screen.getByText('subscriptionAccounts.ready')).toBeTruthy();
  expect(command).toHaveBeenCalledWith({ action: 'read', providerId: 'openai' });
  const toggle = screen.getByRole('button', { name: /subscriptionAccounts.title/ });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('first@example.test')).toBeNull();
  fireEvent.click(toggle);
  command.mockResolvedValue(pool('second@example.test'));
  fireEvent.click(screen.getByRole('button', { name: 'settings.devices.refresh' }));
  expect(await screen.findByText('second@example.test')).toBeTruthy();
  expect(screen.queryByText('first@example.test')).toBeNull();
  view.unmount();
  expect(off).toHaveBeenCalledTimes(changed.mock.calls.length);
});

it('切换数据归属时立即清除旧身份，读取失败时状态不能仍显示已连接', async () => {
  render(<SubscriptionAccountsSection provider={provider} />);
  expect(await screen.findByText('first@example.test')).toBeTruthy();
  command.mockRejectedValueOnce(new Error('private-fixture'));
  await act(async () => { setDataOwnerGeneration('b', 2); });
  expect(screen.queryByText('first@example.test')).toBeNull();
  expect(screen.getByText('subscriptionAccounts.unavailable')).toBeTruthy();
  expect(screen.queryByText('subscriptionAccounts.ready')).toBeNull();
  expect(screen.queryByText('private-fixture')).toBeNull();
});

it('官方通道、企业连接及其他密钥源不出现订阅管理入口', () => {
  const { rerender, container } = render(<SubscriptionAccountsSection provider={{ ...provider, id: 'xd' }} />);
  rerender(<SubscriptionAccountsSection provider={{ ...provider, source: 'organization' }} />);
  rerender(<SubscriptionAccountsSection provider={{ ...provider, auth: { method: 'apiKey' } }} />);
  expect(command).not.toHaveBeenCalled();
  expect(container.childElementCount).toBe(0);
});
