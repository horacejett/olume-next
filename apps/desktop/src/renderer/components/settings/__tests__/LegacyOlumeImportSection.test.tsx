// @vitest-environment jsdom
/**
 * 测试价值：旧归档上的 Pi 补充信息必须可单独撤回，保留已导入的任务。
 * 缺口：单行选择器或 Main 测试无法发现导入页误发整条撤销、切换账号后展示旧记录。
 * 最小输入：一条已补充的旧归档、一条首次导入的 Pi 归档和延迟的撤回回执。tier: unit。
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type {
  LegacyImportReceipt,
  LegacyImportReply,
  LegacyImportRequest,
} from '../../../../shared/legacyOlumeImport';
import { LegacyOlumeImportSection } from '../LegacyOlumeImportSection';

vi.mock('../LegacyOlumeProviderDrafts', () => ({ LegacyOlumeProviderDrafts: () => null }));
vi.mock('../LegacyOlumeScheduleDrafts', () => ({ LegacyOlumeScheduleDrafts: () => null }));
vi.mock('@/lib/sessionsBus', () => ({ emitRefresh: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }),
}));

const archive: LegacyImportReceipt = {
  id: 'legacy-olume-' + 'a'.repeat(32), kind: 'agent', state: 'committed', messages: 1, attachments: 0,
};
const upgraded: LegacyImportReceipt = {
  ...archive, piUpgrade: true,
  pi: { state: 'missing', projectName: '水泵', hasDirectory: true, child: false, interrupted: false },
};
const imported: LegacyImportReceipt = {
  ...archive, id: 'legacy-olume-' + 'b'.repeat(32),
  pi: { state: 'invalid', hasDirectory: false, child: false, interrupted: false },
};

function openSettings(undo: Promise<LegacyImportReply>) {
  setDataOwnerGeneration('owner-a');
  const request = vi.fn(async (input: LegacyImportRequest): Promise<LegacyImportReply> => {
    if (input.action === 'list') return { ok: true, receipts: [upgraded, imported] };
    return undo;
  });
  const onOpen = vi.fn();
  render(<LegacyOlumeImportSection api={{ request }} onOpen={onOpen} />);
  return { request, onOpen };
}

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
});

it('仅旧归档提供单独撤回，保留两条可打开的归档和另一条 Pi 摘要', async () => {
  const { request, onOpen } = openSettings(Promise.resolve({ ok: true, receipts: [archive] }));
  const imports = within(await screen.findByRole('region', { name: 'imports' }));
  expect(imports.getByText('pi.missing')).toBeTruthy();
  expect(imports.getByText('水泵')).toBeTruthy();
  expect(imports.getByText('pi.undoHint')).toBeTruthy();
  expect(imports.queryByText('pi.upgradeHint')).toBeNull();
  await act(async () => { fireEvent.click(imports.getByRole('button', { name: 'pi.undo' })); });
  expect(request.mock.calls).toEqual([[{ action: 'list' }], [{ action: 'undo-pi-upgrade', id: archive.id }]]);
  expect(imports.queryByText('pi.undoHint')).toBeNull();
  expect(imports.getByText('pi.upgradeHint')).toBeTruthy();
  expect(imports.queryByRole('button', { name: 'pi.undo' })).toBeNull();
  expect(imports.queryByText('水泵')).toBeNull();
  expect(imports.getByText('pi.invalid')).toBeTruthy();
  expect(imports.getAllByRole('button', { name: 'undo' })).toHaveLength(2);
  for (const button of imports.getAllByRole('button', { name: 'open' })) fireEvent.click(button);
  expect(onOpen).toHaveBeenCalledWith(archive.id);
  expect(onOpen).toHaveBeenCalledWith(imported.id);
});

it('记录已变更时保留原摘要，提示用户重新核对', async () => {
  openSettings(Promise.resolve({ ok: false, code: 'TARGET_CHANGED' }));
  fireEvent.click(await screen.findByRole('button', { name: 'pi.undo' }));
  expect((await screen.findByRole('alert')).textContent).toBe('issues.targetChanged');
  expect(screen.getByText('水泵')).toBeTruthy();
});

it('切换账号时立即移除旧归档，忽略迟到的撤回结果', async () => {
  const { promise, resolve } = Promise.withResolvers<LegacyImportReply>();
  const { request } = openSettings(promise);
  fireEvent.click(await screen.findByRole('button', { name: 'pi.undo' }));
  request.mockResolvedValueOnce({ ok: true, receipts: [] });
  await act(async () => { setDataOwnerGeneration('owner-b'); });
  expect(screen.queryByText('水泵')).toBeNull();
  await act(async () => { resolve({ ok: true, receipts: [archive] }); });
  expect(screen.queryByRole('button', { name: 'open' })).toBeNull();
});
