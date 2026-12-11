// @vitest-environment jsdom
/**
 * 测试价值：覆盖真实归档操作的 IPC 请求、加载状态与回跳。
 * 缺口：导入数据库测试无法检测切换账号后 renderer 的迟到跳转。
 * 最小输入：归档 ID、可控 IPC 回执和两代本机账号。无真实数据或模型。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { LegacyImportReply, LegacyImportRequest } from '../../../../shared/legacyOlumeImport';
import { LegacyHistoryContinuation } from '../LegacyHistoryContinuation';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const sessionId = 'legacy-olume-' + 'a'.repeat(32);
const result = { id: '00000000-0000-4000-8000-000000000001', truncated: true };

function mount(request: (input: LegacyImportRequest) => Promise<LegacyImportReply>, enabled = true) {
  vi.stubGlobal('electronAPI', { legacyOlumeImport: { request } });
  const onOpen = vi.fn();
  render(<LegacyHistoryContinuation sessionId={sessionId} enabled={enabled} onOpen={onOpen} />);
  return onOpen;
}

beforeEach(() => setDataOwnerGeneration('owner-a', 1));
afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
  vi.unstubAllGlobals();
});

it('only creates a continuation after a click and opens the new task once', async () => {
  const { promise, resolve } = Promise.withResolvers<LegacyImportReply>();
  const request = vi.fn(() => promise);
  const onOpen = mount(request);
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
  const onOpen = mount(request);
  fireEvent.click(screen.getByRole('button', { name: 'continueHistory' }));
  expect((await screen.findByRole('alert')).textContent).toBe('continueModelRequired');
  expect(onOpen).not.toHaveBeenCalled();
  expect((screen.getByRole('button', { name: 'continueHistory' }) as HTMLButtonElement).disabled).toBe(false);
});

it('ignores a late reply if the account changed and then switched back', async () => {
  const { promise, resolve } = Promise.withResolvers<LegacyImportReply>();
  const onOpen = mount(() => promise);
  fireEvent.click(screen.getByRole('button', { name: 'continueHistory' }));
  setDataOwnerGeneration('owner-b', 2);
  setDataOwnerGeneration('owner-a', 3);
  await act(async () => {
    resolve({ ok: true, continuation: result });
    await promise;
  });
  expect(onOpen).not.toHaveBeenCalled();
});

it('keeps embedded or remote history in view-only mode', () => {
  const request = vi.fn<() => Promise<LegacyImportReply>>();
  mount(request, false);
  expect(screen.queryByRole('button', { name: 'continueHistory' })).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it('让用户确认当前连接或明确稍后选择，并从不把历史标识用作授权', async () => {
  const request = vi.fn<(input: LegacyImportRequest) => Promise<LegacyImportReply>>()
    .mockResolvedValueOnce({ ok: true, connectorReview: { sources: [{ id: 'current', label: '当前账号' }] } })
    .mockResolvedValueOnce({ ok: true, continuation: result });
  const onOpen = mount(request);
  fireEvent.click(screen.getByRole('button', { name: 'continueHistory' }));
  const select = await screen.findByRole('combobox');
  const confirm = screen.getByRole('button', { name: 'continueConnectorConfirm' });
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: 'current' } });
  await act(async () => { fireEvent.click(confirm); });
  expect(request).toHaveBeenLastCalledWith({ action: 'continue-history', id: sessionId, connectorSource: 'current' });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(result);
});

it('没有已连接账号时可创建待确认任务', async () => {
  const pending = { ...result, connectorReviewPending: true as const };
  const request = vi.fn<(input: LegacyImportRequest) => Promise<LegacyImportReply>>()
    .mockResolvedValueOnce({ ok: true, connectorReview: { sources: [] } })
    .mockResolvedValueOnce({ ok: true, continuation: pending });
  const onOpen = mount(request);
  fireEvent.click(screen.getByRole('button', { name: 'continueHistory' }));
  const later = await screen.findByRole('button', { name: 'continueConnectorLater' });
  expect(screen.queryByRole('combobox')).toBeNull();
  await act(async () => { fireEvent.click(later); });
  expect(request).toHaveBeenLastCalledWith({ action: 'continue-history', id: sessionId, connectorSource: null });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(pending);
});
