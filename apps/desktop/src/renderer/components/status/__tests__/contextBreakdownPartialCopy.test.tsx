// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../i18n/locales/en/common.json';
import ja from '../../../i18n/locales/ja/common.json';
import ko from '../../../i18n/locales/ko/common.json';
import zhCN from '../../../i18n/locales/zh-CN/common.json';
import zhTW from '../../../i18n/locales/zh-TW/common.json';
import { computeContextBreakdown } from '../../../../main/maker-ipc/contextBreakdownCore';
import { ContextBreakdownSection } from '../ContextBreakdownSection';

const active = vi.hoisted(() => ({ panel: {} as Record<string, string> }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => active.panel[key.split('.').pop()!] ?? key }),
}));
vi.mock('@/features/right-sidebar/plugins/background-tasks/chatTaskFocusIntent', () => ({
  requestChatTaskFocus: vi.fn(),
}));

const pagedResult = JSON.stringify({
  ok: true,
  rows: [['1'], ['2']],
  returnedRows: 2,
  totalRows: 3,
  truncated: true,
  nextStartRow: 3,
});

describe('ContextBreakdownSection partial tool result copy', () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it.each([
    ['en', en, 'Partial', 'Some tool results are incomplete. The related usage is estimated.'],
    ['ja', ja, '一部の内容', '一部のツール結果は不完全です。該当する使用量は推定値です。'],
    ['ko', ko, '일부 내용', '일부 도구 결과가 불완전합니다. 관련 사용량은 추정치입니다.'],
    ['zh-CN', zhCN, '部分内容', '部分工具结果不完整，相关用量为估算值。'],
    ['zh-TW', zhTW, '部分內容', '部分工具結果不完整，相關用量為估算值。'],
  ])('describes a paged tool result neutrally in %s', async (_name, locale, badge, note) => {
    active.panel = locale.ccAgent.contextRingPanel;
    const result = computeContextBreakdown({
      sessionId: 'session-paged',
      reportedContextTokens: 1_000,
      reportedContextWindow: 100_000,
      messages: [{ clientId: 'client-paged', role: 'tool_result', content: pagedResult }],
      now: 1,
    });
    window.electronAPI = {
      maker: { getContextBreakdown: vi.fn().mockResolvedValue(result) },
    } as unknown as typeof window.electronAPI;

    render(
      <ContextBreakdownSection
        sessionId="session-paged"
        contextTokens={1_000}
        contextWindow={100_000}
        inspectTrigger={1}
      />,
    );
    await act(async () => {});

    expect(screen.getByText(badge)).toBeDefined();
    expect(screen.getByText(note)).toBeDefined();
    expect(screen.getByText(active.panel.breakdownEstimated)).toBeDefined();
    expect(screen.getByText(active.panel.breakdownNote)).toBeDefined();
  });
});
