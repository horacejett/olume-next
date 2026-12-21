// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GhostConfirmDialogHost } from '../GhostConfirmDialogHost';

const mocks = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: mocks.confirm }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.confirm.mockReset();
});

it('已撤销或卸载的确认框不能再回传同意，重复投递不重复弹框', async () => {
  let push!: (request: { requestId: string; body: string; ghostName: string }) => void;
  let dismiss!: (request: { requestId: string }) => void;
  const resolveConfirm = vi.fn();
  const off = vi.fn();
  vi.stubGlobal('electronAPI', { ghosts: {
    onConfirmRequest(cb: typeof push) { push = cb; return off; },
    onConfirmDismissed(cb: typeof dismiss) { dismiss = cb; return off; },
    resolveConfirm,
  } });
  const first = Promise.withResolvers<boolean>();
  const second = Promise.withResolvers<boolean>();
  mocks.confirm.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValueOnce(true);
  const { unmount } = render(<GhostConfirmDialogHost />);
  const show = (requestId: string) => push({ requestId, ghostName: '会议', body: '确认操作' });
  await act(async () => {
    show('a'); show('a'); show('b');
    dismiss({ requestId: 'a' });
    first.resolve(true);
  });
  expect(mocks.confirm).toHaveBeenCalledTimes(2);
  expect(mocks.confirm.mock.calls[0][1].aborted).toBe(true);
  expect(mocks.confirm.mock.calls[1][1].aborted).toBe(false);
  expect(resolveConfirm).toHaveBeenCalledWith('a', false);
  await act(async () => { show('c'); });
  expect(resolveConfirm).toHaveBeenCalledWith('c', true);
  unmount();
  await act(async () => { second.resolve(true); });
  expect(resolveConfirm).toHaveBeenCalledWith('b', false);
  expect(off).toHaveBeenCalledTimes(2);
});
