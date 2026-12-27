// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { RemoteSessionBanner } from '../RemoteSessionBanner';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

it('设备失信时优先提示身份验证问题，只允许打开设置，不重试或结束本轮', () => {
  const onOpenSettings = vi.fn();
  const onResync = vi.fn();
  const onFinalize = vi.fn();
  const view = render(
    <RemoteSessionBanner
      status="identity-untrusted"
      issue={{ kind: 'unstable', at: 1 }}
      onOpenSettings={onOpenSettings}
      onResync={onResync}
      onFinalize={onFinalize}
    />,
  );

  expect(view.getByRole('status').textContent).toBe('ccAgent.remoteSession.identityUntrusted');
  expect(view.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(view.getByRole('button', { name: 'ccAgent.remoteSession.openRemoteSettings' }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
  expect(onResync).not.toHaveBeenCalled();
  expect(onFinalize).not.toHaveBeenCalled();
});

it('未提供设置入口时保留失信提示，不回退到手动同步', () => {
  const view = render(<RemoteSessionBanner status="identity-untrusted" onResync={vi.fn()} />);
  expect(view.getByRole('status').textContent).toBe('ccAgent.remoteSession.identityUntrusted');
  expect(view.queryByRole('button')).toBeNull();
});

it('切回普通连接问题后清除失信提示，只有同步暂停和卡住时才开放相应操作', () => {
  const actions = { onOpenSettings: vi.fn(), onResync: vi.fn(), onFinalize: vi.fn() };
  const view = render(<RemoteSessionBanner status="identity-untrusted" {...actions} />);
  view.rerender(
    <RemoteSessionBanner status="reconnecting" issue={{ kind: 'unstable', at: 2 }} {...actions} />,
  );
  expect(view.queryByRole('status')).toBeNull();
  expect(view.getByText('ccAgent.remoteSession.issue.unstable')).toBeTruthy();
  expect(view.queryByRole('button')).toBeNull();

  view.rerender(<RemoteSessionBanner status="sync-halted" {...actions} />);
  expect(view.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(view.getByRole('button', { name: 'ccAgent.remoteSession.resync' }));
  expect(actions.onResync).toHaveBeenCalledTimes(1);

  view.rerender(<RemoteSessionBanner status="suspect-stall" {...actions} />);
  expect(view.getAllByRole('button')).toHaveLength(2);
  fireEvent.click(view.getByRole('button', { name: 'ccAgent.remoteSession.finalizeStuck' }));
  expect(actions.onFinalize).toHaveBeenCalledTimes(1);
  expect(actions.onOpenSettings).not.toHaveBeenCalled();
});
