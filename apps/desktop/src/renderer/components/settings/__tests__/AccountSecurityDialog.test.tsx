// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { AccountSecurityApi, AccountSecurityView } from '../../../../shared/accountSecurity';
import { createIpcError } from '../../../../shared/ipc-errors';
const auth = vi.hoisted(() => ({
  mode: 'cloud',
  dataOwnerGeneration: 1,
  user: { id: 'synthetic-alice', name: 'Synthetic Alice', membershipKind: 'personal' },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useLogout', () => ({ useLogout: () => ({ handleLogout: vi.fn() }) }));
vi.mock('@/lib/makerChatStore', () => ({
  makerChatStore: { getRunningSnapshot: () => new Map() },
}));
vi.mock('../ProfileEditDialog', () => ({ ProfileEditDialog: () => null }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { i18n } from '@/i18n';
import { AccountSecurityDialog } from '../AccountSecurityDialog';
import { UserProfileCard } from '../UserProfileCard';

// 测试价值：从真实个人卡片进入表单，观察密码清空、字段错误、未知结果与换号卸载。
// 依据：DESIGN §4表单/§11文案、owner边界；旧资料/绑定测试没有新密码操作。
// 最小失败输入：两次新密码不等、迟到响应、同一按钮连点；unit/jsdom，使用合成IPC。
const t = (key: string) => String(i18n.t(key, { ns: 'accountSecurity' }));
const prepared: AccountSecurityView = {
  viewId: '55d09909-f248-4b89-ab77-f6ff1d7bf072',
  outcome: 'ready',
};
const oldPassword = 'SYNTHETIC current password';
const newPassword = 'SYNTHETIC replacement password';
function api() {
  return {
    prepare: vi.fn<AccountSecurityApi['prepare']>(async () => prepared),
    submit: vi.fn<AccountSecurityApi['submit']>(async () => {}),
    cancel: vi.fn<AccountSecurityApi['cancel']>(async () => {}),
    signOut: vi.fn<AccountSecurityApi['signOut']>(async () => {}),
  };
}
function setup(view = prepared) {
  const bridge = api(),
    close = vi.fn(),
    beforeSubmit = vi.fn(async () => true);
  bridge.prepare.mockResolvedValue(view);
  const props = { open: true, api: bridge, onOpenChange: close, beforeSubmit };
  return { bridge, close, beforeSubmit, props, ...render(<AccountSecurityDialog {...props} />) };
}
async function fill() {
  await waitFor(() =>
    expect((screen.getByLabelText(t('currentPassword')) as HTMLInputElement).disabled).toBe(false),
  );
  fireEvent.change(screen.getByLabelText(t('currentPassword')), { target: { value: oldPassword } });
  fireEvent.change(screen.getByLabelText(t('newPassword')), { target: { value: newPassword } });
  fireEvent.change(screen.getByLabelText(t('confirmation')), { target: { value: newPassword } });
}
beforeEach(async () => {
  auth.mode = 'cloud';
  auth.dataOwnerGeneration = 1;
  auth.user.id = 'synthetic-alice';
  await i18n.changeLanguage('en');
});
afterEach(cleanup);

describe('账户安全真实桌面表单', () => {
  it('老云未声明支持时保留原密码操作并隐藏恢复码入口', async () => {
    setup();
    await fill();
    expect(screen.queryByRole('radio', { name: t('recoveryCode') })).toBeNull();
  });

  // 恢复码是一次性响应，关闭或换号时必须清空显示过明文的输入节点。
  it.each(['close', 'owner change'] as const)('恢复码仅显示一次并在 %s 时清空', async (action) => {
    const h = setup({ ...prepared, recoveryAvailable: true });
    const issued = 'R'.repeat(43);
    h.bridge.submit.mockResolvedValueOnce(issued);
    fireEvent.click(await screen.findByRole('radio', { name: t('recoveryCode') }));
    fireEvent.change(screen.getByLabelText(t('currentPassword')), { target: { value: oldPassword } });
    fireEvent.click(screen.getByRole('button', { name: t('issueRecoveryCode') }));
    const code = (await screen.findByLabelText(t('recoveryCode'))) as HTMLInputElement;
    expect(code.value).toBe(issued);
    expect(h.bridge.submit).toHaveBeenCalledWith({
      viewId: prepared.viewId, intent: 'recovery-issue', currentPassword: oldPassword,
    });
    expect(h.beforeSubmit).not.toHaveBeenCalled();
    expect(h.bridge.signOut).not.toHaveBeenCalled();
    if (action === 'close') {
      fireEvent.click(screen.getByRole('button', { name: t('close') }));
    } else {
      auth.dataOwnerGeneration++;
      h.rerender(<AccountSecurityDialog {...h.props} />);
    }
    await waitFor(() => expect(code.value).toBe(''));
    expect(code.defaultValue).toBe('');
    expect(screen.queryByDisplayValue(issued)).toBeNull();
    expect(h.close).toHaveBeenCalledWith(false);
  });

  it('撤销结果未知时说明恢复码状态，保留登录且不重试', async () => {
    const h = setup({ ...prepared, recoveryAvailable: true });
    h.bridge.submit.mockRejectedValueOnce(createIpcError('ACCOUNT_SECURITY_RECOVERY_RESULT_UNKNOWN', 'synthetic failure'));
    fireEvent.click(await screen.findByRole('radio', { name: t('recoveryCode') }));
    fireEvent.change(screen.getByLabelText(t('currentPassword')), { target: { value: oldPassword } });
    fireEvent.click(screen.getByRole('button', { name: t('revokeRecoveryCode') }));
    expect(await screen.findByText(t('recoveryUnknown'))).toBeTruthy();
    expect(h.bridge.submit).toHaveBeenCalledTimes(1);
    expect(h.bridge.submit).toHaveBeenCalledWith({
      viewId: prepared.viewId, intent: 'recovery-revoke', currentPassword: oldPassword,
    });
    expect(h.bridge.signOut).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  });

  it.each(['zh-CN', 'zh-TW', 'en', 'ja', 'ko'])(
    '%s提交立即清空密码，连续点击只发送一次，确认结果后关闭',
    async (locale) => {
      await i18n.changeLanguage(locale);
      const h = setup();
      await fill();
      let finish!: () => void;
      h.bridge.submit.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const button = screen.getByRole('button', { name: t('changePassword') });
      fireEvent.click(button);
      fireEvent.click(button);
      expect((screen.getByLabelText(t('currentPassword')) as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText(t('newPassword')) as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText(t('confirmation')) as HTMLInputElement).value).toBe('');
      await waitFor(() => expect(h.bridge.submit).toHaveBeenCalledTimes(1));
      expect(h.bridge.submit).toHaveBeenCalledWith({
        viewId: prepared.viewId,
        intent: 'password',
        currentPassword: oldPassword,
        newPassword,
      });
      expect(h.close).not.toHaveBeenCalled();
      await act(async () => finish());
      expect(h.close).toHaveBeenCalledWith(false);
    },
  );

  it('个人资料卡提供真实入口，关闭表单不调用远端写入', async () => {
    const bridge = api();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { accountSecurity: bridge },
    });
    render(
      <MemoryRouter>
        <UserProfileCard />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: t('title') }));
    await fill();
    fireEvent.click(screen.getByRole('button', { name: t('close') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bridge.submit).not.toHaveBeenCalled();
    expect(bridge.cancel).toHaveBeenCalled();
  });

  it('密码不一致留在表单并聚焦错误字段，不能被确认按钮自动关闭', async () => {
    const h = setup();
    await fill();
    const confirmation = screen.getByLabelText(t('confirmation'));
    fireEvent.change(confirmation, { target: { value: 'DIFFERENT' } });
    fireEvent.click(screen.getByRole('button', { name: t('changePassword') }));
    expect(await screen.findByText(t('passwordMismatch'))).toBeTruthy();
    expect(document.activeElement).toBe(confirmation);
    expect(h.close).not.toHaveBeenCalled();
    expect(h.bridge.submit).not.toHaveBeenCalled();
  });

  it('卸载时清空已移除的密码节点，未提交的草稿不会留在旧DOM', async () => {
    const h = setup();
    await fill();
    const inputs = [t('currentPassword'), t('newPassword'), t('confirmation')].map(
      (label) => screen.getByLabelText(label) as HTMLInputElement,
    );
    h.unmount();
    expect(inputs.map((input) => input.value)).toEqual(['', '', '']);
    expect(h.bridge.submit).not.toHaveBeenCalled();
  });

  it('用户取消中断运行任务时清空密码且不发送服务端请求', async () => {
    const h = setup();
    await fill();
    h.beforeSubmit.mockResolvedValue(false);
    fireEvent.click(screen.getByRole('button', { name: t('changePassword') }));
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: t('changePassword') }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect((screen.getByLabelText(t('currentPassword')) as HTMLInputElement).value).toBe('');
    expect(h.bridge.submit).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  });

  it('全部退出只提交当前密码；错误密码保留表单且不清理本地会话', async () => {
    const h = setup();
    await fill();
    fireEvent.click(screen.getByRole('radio', { name: t('revokeSessions') }));
    expect(screen.queryByLabelText(t('newPassword'))).toBeNull();
    fireEvent.change(screen.getByLabelText(t('currentPassword')), {
      target: { value: oldPassword },
    });
    h.bridge.submit.mockRejectedValue(
      createIpcError('ACCOUNT_SECURITY_CURRENT_PASSWORD_WRONG', '合成拒绝'),
    );
    fireEvent.click(screen.getByRole('button', { name: t('revokeSessions') }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      i18n.t('ipcError.ACCOUNT_SECURITY_CURRENT_PASSWORD_WRONG'),
    );
    expect(h.bridge.submit).toHaveBeenCalledWith({
      viewId: prepared.viewId,
      intent: 'sessions',
      currentPassword: oldPassword,
    });
    expect(h.bridge.signOut).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'changed'] as const)(
    '%s只允许完成退出核对，不能重复发送密码',
    async (outcome) => {
      const h = setup();
      await fill();
      h.bridge.prepare.mockResolvedValue({ ...prepared, outcome });
      h.bridge.submit.mockRejectedValue(
        createIpcError(
          outcome === 'unknown'
            ? 'ACCOUNT_SECURITY_RESULT_UNKNOWN'
            : 'ACCOUNT_SECURITY_SIGNOUT_FAILED',
          '合成结果',
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: t('changePassword') }));
      const button = await screen.findByRole('button', { name: t('signOutToCheck') });
      expect(screen.queryByLabelText(t('currentPassword'))).toBeNull();
      fireEvent.click(button);
      await waitFor(() => expect(h.bridge.signOut).toHaveBeenCalledWith(prepared.viewId));
      expect(h.bridge.submit).toHaveBeenCalledTimes(1);
    },
  );

  it('限流期限显示并禁用再次提交，密码仍清空', async () => {
    const h = setup();
    await fill();
    h.bridge.prepare.mockResolvedValue({ ...prepared, retryAt: Date.now() + 600_000 });
    h.bridge.submit.mockRejectedValue(createIpcError('ACCOUNT_SECURITY_RATE_LIMITED', '合成限流'));
    fireEvent.click(screen.getByRole('button', { name: t('changePassword') }));
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: t('changePassword') }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByLabelText(t('currentPassword')) as HTMLInputElement).value).toBe('');
  });

  it('登录过期后的本机退出失败仍只允许重试退出，不冒称服务操作已经完成', async () => {
    const h = setup();
    await fill();
    h.bridge.submit.mockRejectedValue(
      new Error(
        "Error invoking remote method 'account-security:submit': Error: [ACCOUNT_SECURITY_UNAUTHENTICATED] failed",
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: t('changePassword') }));
    const button = await screen.findByRole('button', { name: t('signOutToCheck') });
    h.bridge.signOut.mockRejectedValue(
      createIpcError('ACCOUNT_SECURITY_SIGNOUT_FAILED', '合成清理失败'),
    );
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        i18n.t('ipcError.ACCOUNT_SECURITY_SIGNOUT_FAILED'),
      ),
    );
    expect(screen.queryByLabelText(t('currentPassword'))).toBeNull();
    expect(screen.queryByText(t('confirmedChange'))).toBeNull();
    expect(screen.getByRole('button', { name: t('signOutToCheck') })).toBeTruthy();
    expect(h.bridge.submit).toHaveBeenCalledTimes(1);
  });

  it('换号取消旧请求并清空表单，不把迟到响应用于新账户', async () => {
    const h = setup();
    await fill();
    let finish!: () => void;
    h.bridge.submit.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: t('changePassword') }));
    await waitFor(() => expect(h.bridge.submit).toHaveBeenCalledTimes(1));
    auth.user.id = 'synthetic-bob';
    auth.dataOwnerGeneration++;
    h.rerender(<AccountSecurityDialog {...h.props} />);
    expect(h.bridge.cancel).toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledWith(false);
    await act(async () => finish());
    expect(h.bridge.signOut).not.toHaveBeenCalled();
    expect(h.bridge.prepare).toHaveBeenCalledTimes(1);
  });
});
