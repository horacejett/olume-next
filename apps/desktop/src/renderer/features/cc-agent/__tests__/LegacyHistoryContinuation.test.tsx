// @vitest-environment jsdom
/**
 * 测试价值：覆盖真实归档操作的 IPC 请求、加载状态与回跳。
 * 缺口：导入数据库测试无法检测切换账号后 renderer 的迟到跳转。
 * 最小输入：归档 ID、可控 IPC 回执和两代本机账号。无真实数据或模型。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { toast } from '@/lib/toast';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { LegacyImportReply, LegacyImportRequest, LegacyPiSummary } from '../../../../shared/legacyOlumeImport';
import { LegacyHistoryContinuation } from '../LegacyHistoryContinuation';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/toast', () => ({ toast: { info: vi.fn(), warning: vi.fn() } }));

const sessionId = 'legacy-olume-' + 'a'.repeat(32);
const result = { id: '00000000-0000-4000-8000-000000000001', truncated: true };

const ready: LegacyPiSummary = {
  state: 'ready', projectName: '先导项目', hasDirectory: true, child: false, interrupted: true,
};
function mount(
  request: (input: LegacyImportRequest) => Promise<LegacyImportReply>,
  enabled = true,
  pi?: LegacyPiSummary,
) {
  const inspect = vi.fn<(input: LegacyImportRequest) => Promise<LegacyImportReply>>().mockResolvedValue({
    ok: true,
    receipts: pi ? [{ id: sessionId, state: 'committed', kind: 'agent', messages: 1, attachments: 0, pi }] : [],
  });
  const chooseParent = vi.fn(async (): Promise<string | null> => '/selected-project');
  const move = vi.fn(async () => ({ workspaceKind: 'project', workingDir: '/selected-project' }));
  vi.stubGlobal('electronAPI', {
    legacyOlumeImport: {
      request: (input: LegacyImportRequest) => input.action === 'inspect-history' ? inspect(input) : request(input),
    },
    createProjectFromTask: { chooseParent, move },
  });
  const onOpen = vi.fn();
  render(<LegacyHistoryContinuation sessionId={sessionId} enabled={enabled} onOpen={onOpen} />);
  return { onOpen, inspect, chooseParent, move };
}

beforeEach(() => setDataOwnerGeneration('owner-a', 1));
afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('only creates a continuation after a click and opens the new task once', async () => {
  const { promise, resolve } = Promise.withResolvers<LegacyImportReply>();
  const request = vi.fn(() => promise);
  const { onOpen } = mount(request);
  const button = screen.getByRole('button', { name: 'continueHistory' });
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(request).toHaveBeenCalledExactlyOnceWith({ action: 'continue-history', id: sessionId });
  await act(async () => {
    resolve({ ok: true, continuation: result });
    await promise;
  });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(result);
});

it('shows recovery guidance and permits retry when no model is available', async () => {
  const request = vi.fn(async (): Promise<LegacyImportReply> => ({ ok: false, code: 'MODEL_REQUIRED' }));
  const { onOpen } = mount(request);
  fireEvent.click(screen.getByRole('button', { name: 'continueHistory' }));
  expect((await screen.findByRole('alert')).textContent).toBe('continueModelRequired');
  expect(onOpen).not.toHaveBeenCalled();
  expect((screen.getByRole('button', { name: 'continueHistory' }) as HTMLButtonElement).disabled).toBe(false);
});

it('ignores a late reply if the account changed and then switched back', async () => {
  const { promise, resolve } = Promise.withResolvers<LegacyImportReply>();
  const { onOpen } = mount(() => promise);
  fireEvent.click(screen.getByRole('button', { name: 'continueHistory' }));
  act(() => {
    setDataOwnerGeneration('owner-b', 2);
    setDataOwnerGeneration('owner-a', 3);
  });
  await act(async () => {
    resolve({ ok: true, continuation: result });
    await promise;
  });
  expect(onOpen).not.toHaveBeenCalled();
});

it('keeps embedded or remote history in view-only mode', () => {
  const request = vi.fn<() => Promise<LegacyImportReply>>();
  const { inspect } = mount(request, false);
  expect(inspect).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'continueHistory' })).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

// 旧 Pi 接续目录需重新授权。数据库测试覆盖不到弹窗后切换账号或重复打开时的移动误操作。
// tier: unit。最小输入为一个已导入的 Pi 任务和一次选择器返回。
it('只读检查本机 Pi 归档，键盘选择目录之后仅移动新建的任务', async () => {
  const user = userEvent.setup();
  const continuation = { ...result, pi: 'native' as const };
  const request = vi.fn(async () => ({ ok: true as const, continuation }));
  const { inspect, onOpen, move, chooseParent } = mount(request, true, ready);
  const button = await screen.findByRole('button', { name: 'pi.choose' });
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ action: 'inspect-history', id: sessionId });
  expect(screen.getByText(/pi.interrupted/)).toBeTruthy();
  expect(screen.getByText(/pi.boundary/)).toBeTruthy();
  expect(chooseParent).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard('{Enter}');
  expect(chooseParent).toHaveBeenCalledBefore(request);
  expect(request).toHaveBeenCalledExactlyOnceWith({ action: 'continue-history', id: sessionId });
  expect(move).toHaveBeenCalledExactlyOnceWith(result.id, '/selected-project');
  expect(move).toHaveBeenCalledBefore(onOpen);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(continuation);
});

it('取消选择目录时不新建任务，随后可在独立工作区通过文本继续', async () => {
  const continuation = { ...result, pi: 'text' as const };
  const request = vi.fn(async () => ({ ok: true as const, continuation }));
  const { onOpen, chooseParent, move } = mount(request, true, { ...ready, state: 'mismatch', child: true });
  const button = await screen.findByRole('button', { name: 'pi.choose' });
  expect(screen.getByText(/pi.mismatch/)).toBeTruthy();
  expect(screen.getByText(/pi.child/)).toBeTruthy();
  chooseParent.mockResolvedValueOnce(null);
  await act(async () => { fireEvent.click(button); });
  expect(request).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'continueHistory' })); });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(continuation);
  expect(chooseParent).toHaveBeenCalledTimes(1);
  expect(move).not.toHaveBeenCalled();
  expect(toast.info).toHaveBeenCalledWith('pi.text', expect.objectContaining({ duration: expect.any(Number) }));
});

it.each([
  { continuation: { ...result, pi: 'native' as const, reused: true as const }, hint: 'pi.reused' },
  { continuation: result, hint: 'pi.reselect' },
])('已复用任务或接续信息失效时不改变现有目录并提示 $hint', async ({ continuation, hint }) => {
  const { move, onOpen } = mount(async () => ({ ok: true, continuation }), true, ready);
  const button = await screen.findByRole('button', { name: 'pi.choose' });
  await act(async () => { fireEvent.click(button); });
  expect(move).not.toHaveBeenCalled();
  expect(toast.warning).toHaveBeenCalledWith(hint);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(continuation);
});

it('拒绝将只读归档当成新任务移动', async () => {
  const continuation = { id: sessionId, truncated: false, pi: 'native' as const };
  const { move, onOpen } = mount(async () => ({ ok: true, continuation }), true, ready);
  fireEvent.click(await screen.findByRole('button', { name: 'pi.choose' }));
  expect((await screen.findByRole('alert')).textContent).toBe('continueFailed');
  expect(move).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
});

it('目录失效时保留已创建的任务，不自动改用其他目录', async () => {
  const continuation = { ...result, pi: 'native' as const };
  const { move, chooseParent, onOpen } = mount(async () => ({ ok: true, continuation }), true, ready);
  move.mockRejectedValueOnce(new Error('WRITABLE_DIRECTORY_TARGET_CHANGED'));
  const button = await screen.findByRole('button', { name: 'pi.choose' });
  await act(async () => { fireEvent.click(button); });
  expect(move).toHaveBeenCalledTimes(1);
  expect(chooseParent).toHaveBeenCalledTimes(1);
  expect(toast.warning).toHaveBeenCalledWith('pi.reselect');
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(continuation);
});

it.each(['owner', 'page'])('在选择器打开期间切换 %s 时丢弃迟到目录', async (reason) => {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const request = vi.fn(async () => ({ ok: true as const, continuation: result }));
  const { move, chooseParent, onOpen, inspect } = mount(request, true, ready);
  chooseParent.mockReturnValueOnce(promise);
  fireEvent.click(await screen.findByRole('button', { name: 'pi.choose' }));
  if (reason === 'page') cleanup();
  else act(() => { setDataOwnerGeneration('owner-b', 2); });
  await act(async () => { resolve('/late'); await promise; });
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('先导项目')).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
});
