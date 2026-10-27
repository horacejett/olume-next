// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayBindingApi, GatewayBindingResult } from '../../../../shared/gatewayBinding';
const auth = vi.hoisted(() => ({
  mode: 'cloud',
  isAuthenticated: true,
  user: { id: 'fixture' },
  dataOwnerGeneration: 1,
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
import { i18n } from '@/i18n';
import { GatewayBindingSection } from '../GatewayBindingSection';
const t = (key: string) => String(i18n.t(key, { ns: 'gatewayBinding' }));
const snapshot = {
  viewId: '135ceaa5-b05e-4335-a710-b81c11541370',
  deploymentId: 'fixture',
  binding: {
    id: '55d09909-f248-4b89-ab77-f6ff1d7bf072',
    username: 'fixture-user',
    gatewayUserId: 1,
  },
  outcomeUnknown: false,
};
function setup() {
  const api = {
    read: vi.fn<GatewayBindingApi['read']>(async () => ({ ok: true, view: snapshot })),
    submit: vi.fn<GatewayBindingApi['submit']>(async () => ({
      ok: true,
      view: { ...snapshot, connectionReady: true },
    })),
    cancel: vi.fn<GatewayBindingApi['cancel']>(async () => {}),
  };
  return { api, ...render(<GatewayBindingSection api={api} />) };
}
async function open() {
  fireEvent.click(await screen.findByRole('button', { name: t('reauthorize'), exact: true }));
  const field = (await screen.findByLabelText(t('password'))) as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'SYNTHETIC_PASSWORD' } });
  return field;
}
beforeEach(async () => {
  auth.mode = 'cloud';
  auth.isAuthenticated = true;
  auth.dataOwnerGeneration = 1;
  await i18n.changeLanguage('en');
});
afterEach(cleanup);

describe('模型连接设置行为', () => {
  it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko'])(
    '%s 可读取绑定并提交，发送瞬间清空密码，成功显示连接状态',
    async (locale) => {
      await i18n.changeLanguage(locale);
      const h = setup();
      const password = await open();
      expect((screen.getByLabelText(t('username')) as HTMLInputElement).readOnly).toBe(true);
      let resolve!: (result: GatewayBindingResult) => void;
      let capturedPassword = '';
      h.api.submit.mockImplementation((input) => {
        capturedPassword = input.password;
        return new Promise((done) => {
          resolve = done;
        });
      });
      fireEvent.click(screen.getByRole('button', { name: t('confirm'), exact: true }));
      expect(password.value).toBe('');
      expect(capturedPassword).toBe('SYNTHETIC_PASSWORD');
      expect(
        screen.getByRole('button', { name: t('cancel'), exact: true }).hasAttribute('disabled'),
      ).toBe(false);
      await act(async () => resolve({ ok: true, view: { ...snapshot, connectionReady: true } }));
      expect(await screen.findByText(t('connected'))).toBeTruthy();
      expect(h.api.read).toHaveBeenCalledTimes(2);
      expect(h.api.submit).toHaveBeenCalledTimes(1);
    },
  );
  it('取消在途提交后显示未知结果；晚到成功不能覆盖，恢复只读不重发', async () => {
    const h = setup();
    await open();
    let finish!: (result: GatewayBindingResult) => void;
    h.api.submit.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: t('confirm'), exact: true }));
    fireEvent.click(screen.getByRole('button', { name: t('cancel'), exact: true }));
    expect(await screen.findByText(t('errors.RESULT_UNKNOWN'))).toBeTruthy();
    await act(async () => finish({ ok: true, view: { ...snapshot, connectionReady: true } }));
    expect(screen.queryByText(t('connected'))).toBeNull();
    h.api.read.mockResolvedValue({
      ok: true,
      view: { ...snapshot, outcomeUnknown: true, connectionReady: true },
    });
    fireEvent.click(screen.getByRole('button', { name: t('refresh'), exact: true }));
    await waitFor(() => expect(h.api.read).toHaveBeenLastCalledWith({ recover: true }));
    expect(h.api.submit).toHaveBeenCalledTimes(1);
  });
  it('切换账户卸载表单并取消旧请求，不接受晚到结果', async () => {
    const h = setup();
    const field = await open();
    let finish!: (result: GatewayBindingResult) => void;
    h.api.submit.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: t('confirm'), exact: true }));
    auth.dataOwnerGeneration++;
    h.rerender(<GatewayBindingSection api={h.api} />);
    expect(field.value).toBe('');
    expect(h.api.cancel).toHaveBeenCalled();
    await act(async () => finish({ ok: true, view: { ...snapshot, connectionReady: true } }));
    expect(screen.queryByText(t('connected'))).toBeNull();
  });
  it('本地模式不请求账户服务', async () => {
    auth.mode = 'local';
    auth.isAuthenticated = false;
    const h = setup();
    expect(await screen.findByText(t('errors.UNAUTHENTICATED'))).toBeTruthy();
    expect(h.api.read).not.toHaveBeenCalled();
    expect(h.api.submit).not.toHaveBeenCalled();
  });
  it('未提交就退出账户时也清空被卸载的密码输入', async () => {
    const h = setup();
    const field = await open();
    expect(field.value).toBe('SYNTHETIC_PASSWORD');
    auth.mode = 'signed-out';
    auth.isAuthenticated = false;
    auth.dataOwnerGeneration++;
    h.rerender(<GatewayBindingSection api={h.api} />);
    expect(field.value).toBe('');
    expect(h.api.submit).not.toHaveBeenCalled();
    expect(await screen.findByText(t('errors.UNAUTHENTICATED'))).toBeTruthy();
  });
});


it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko'])('%s 明确区分轮换等待/未知与本次绑定未发送', async locale => {
  await i18n.changeLanguage(locale);
  const h = setup();
  h.api.read.mockResolvedValue({ ok: false, code: 'ROTATION_PENDING' });
  expect(await screen.findByText(t('errors.ROTATION_PENDING'))).toBeTruthy();
  h.api.read.mockResolvedValue({ ok: false, code: 'ROTATION_RESULT_UNKNOWN' });
  fireEvent.click(screen.getByRole('button', { name: t('refresh'), exact: true }));
  expect(await screen.findByText(t('errors.ROTATION_RESULT_UNKNOWN'))).toBeTruthy();
  expect(h.api.submit).not.toHaveBeenCalled();
});
