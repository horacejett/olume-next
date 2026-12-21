// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { SubscriptionAccountsSection } from '../SubscriptionAccountsSection';

const dialog = vi.hoisted(() => ({ confirm: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => dialog }));
vi.mock('@/lib/toast', () => ({ toast: { error: dialog.error } }));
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
  dialog.confirm.mockReset();
  dialog.error.mockReset();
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

it('从设置页重命名，随请求发送当前数据归属和代次', async () => {
  const confirmation = Promise.withResolvers<boolean>();
  dialog.confirm.mockReturnValueOnce(confirmation.promise);
  render(<SubscriptionAccountsSection provider={provider} />);
  fireEvent.click(await screen.findByRole('button', { name: 'subscriptionAccounts.rename' }));
  const input = render(dialog.confirm.mock.calls[0]![0].content);
  fireEvent.change(input.getByRole('textbox'), { target: { value: '  设计组  ' } });
  await act(async () => confirmation.resolve(true));
  await waitFor(() => expect(command).toHaveBeenCalledWith({
    action: 'configure', providerId: 'openai', accountId: 'default', label: '设计组', dataOwnerId: 'a', ownerGeneration: 1,
  }));
});

it('按键移动同组账号时保留完整顺序，写入失败提示并重新读取', async () => {
  const current = pool('A');
  current.accounts.push({ id: 'second', identity: 'B', status: 'ready' });
  command.mockImplementation(async cmd => {
    if (cmd.action === 'reorder') throw new Error('fixture');
    return current;
  });
  render(<SubscriptionAccountsSection provider={provider} />);
  const handles = await screen.findAllByRole('button', { name: 'settings.providers.order.handle' });
  fireEvent.keyDown(handles[1]!, { key: 'ArrowUp' });
  await waitFor(() => expect(dialog.error).toHaveBeenCalledWith('subscriptionAccounts.saveFailed'));
  expect(command).toHaveBeenCalledWith({
    action: 'reorder', providerId: 'openai', accountIds: ['second', 'default'], dataOwnerId: 'a', ownerGeneration: 1,
  });
  expect(command).toHaveBeenLastCalledWith({ action: 'read', providerId: 'openai' });
});

it('空组删除需确认，确认期间换号的请求作废', async () => {
  const empty = { id: 'openai-sub-aabbccdd', name: '项目' };
  command.mockResolvedValue({ ...pool('A'), emptyProviders: [empty] });
  dialog.confirm.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
    setDataOwnerGeneration('b', 2);
    return true;
  }).mockResolvedValueOnce(true);
  render(<SubscriptionAccountsSection provider={provider} />);
  const remove = async () => {
    const button = await screen.findByRole('button', { name: 'subscriptionAccounts.deleteEmpty' });
    await act(async () => { fireEvent.click(button); });
  };
  await remove();
  await remove();
  expect(command.mock.calls.every(([cmd]) => cmd.action === 'read')).toBe(true);
  await remove();
  expect(command).toHaveBeenCalledWith({ action: 'remove-provider', providerId: empty.id, dataOwnerId: 'b', ownerGeneration: 2 });
});
