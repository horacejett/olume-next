// @vitest-environment jsdom

/**
 * ErrorBanner — LiteLLM / Responses 流中断展示不变量：
 *   1. 命中 in-stream 空壳 → 人话文案，不显示 OpenAI 协议外壳。
 *   2. 有 retryText 时 Retry 仍在（不自动续跑，但用户可点重试）。
 *   3. 「查看原始错误」展开的是未改写的 `error` 原文。
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';

const { useCodexRuntimeRouteMock } = vi.hoisted(() => ({
  useCodexRuntimeRouteMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: async () => true }),
}));

vi.mock('@/hooks/useCodexRuntimeRoute', () => ({
  useCodexRuntimeRoute: useCodexRuntimeRouteMock,
}));

vi.mock('@/hooks/useCodexSessionExpiredPrompt', () => ({
  isCodexSessionExpiredError: () => false,
  useCodexSessionExpiredPrompt: () => vi.fn(),
}));

import { ErrorBanner } from '@/components/chat/ErrorBanner';
import { ErrorMessageCard } from '@/components/chat/ErrorMessageCard';
import { UPSTREAM_STREAM_INTERRUPTED_REASON } from '@/utils/streamInterruptError';

const STREAM_RAW =
  'OpenAI API error (500): {"message":"litellm.APIError: Response API in-stream error","type":null,"param":null,"code":"500"}';

beforeEach(() => {
  useCodexRuntimeRouteMock.mockReturnValue({ authInjection: 'env-key' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ErrorBanner — LiteLLM 流中断', () => {
  it('有 retryText 时用人话、保留 Retry、展开仍是未改写原文', () => {
    const onRetry = vi.fn();

    render(
      createElement(ErrorBanner, {
        error: STREAM_RAW,
        errorReason: UPSTREAM_STREAM_INTERRUPTED_REASON,
        retryText: 'retry-token',
        onRetry,
        agentKind: 'pi',
      }),
    );

    expect(screen.getByText('chat.errorBanner.streamInterrupted')).toBeTruthy();
    expect(screen.queryByText(STREAM_RAW)).toBeNull();

    fireEvent.click(screen.getByTitle('chat.errorBanner.retryTitle'));
    expect(onRetry).toHaveBeenCalledWith('retry-token');

    fireEvent.click(screen.getByText('chat.errorBanner.networkShowRaw'));
    expect(screen.getByText(STREAM_RAW)).toBeTruthy();
  });

  it('没有 retryText 时用人话且不显示 Retry', () => {
    render(
      createElement(ErrorBanner, {
        error: STREAM_RAW,
        onRetry: vi.fn(),
        agentKind: 'pi',
      }),
    );

    expect(screen.getByText('chat.errorBanner.streamInterruptedNoRetry')).toBeTruthy();
    expect(screen.queryByTitle('chat.errorBanner.retryTitle')).toBeNull();
  });
});

describe('runtime-selection-cancelled 本地化', () => {
  const fallback =
    'Deferred model switch was cancelled because safe context rebuild is unsupported. The previous model remains active.';
  const reason = 'runtime-selection-cancelled';
  const key = 'newChat.chatInput.switchFailed';

  it('live ErrorBanner uses the stable localized reason instead of the English fallback', () => {
    render(
      createElement(ErrorBanner, {
        error: fallback,
        errorReason: reason,
        onRetry: vi.fn(),
        agentKind: 'pi',
      }),
    );

    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByText(fallback)).toBeNull();
  });

  it('persisted ErrorMessageCard uses the same localized reason instead of the English fallback', () => {
    render(createElement(ErrorMessageCard, { message: fallback, reason }));

    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByText(fallback)).toBeNull();
  });
});

describe('ErrorBanner — Codex oversized history', () => {
  it('hides Retry locally and does not show a strip-fork button', () => {
    render(
      createElement(ErrorBanner, {
        error: 'oversized',
        errorReason: 'codex_history_oversized',
        retryText: 'retry-token',
        onRetry: vi.fn(),
        onForkStripEncrypted: vi.fn(),
        agentKind: 'codex',
      }),
    );
    expect(screen.getByText('logic.errors.codexHistoryOversized')).toBeTruthy();
    expect(screen.queryByTitle('chat.errorBanner.retryTitle')).toBeNull();
    expect(screen.queryByTitle('chat.errorBanner.forkStripOversizedHistoryTitle')).toBeNull();
  });

  it('hides Retry on SSH sessions and does not offer a local strip-fork', () => {
    render(
      createElement(ErrorBanner, {
        error: 'oversized',
        errorReason: 'codex_history_oversized',
        retryText: 'retry-token',
        onRetry: vi.fn(),
        onForkStripEncrypted: vi.fn(),
        agentKind: 'codex',
        remoteHostId: 'ssh-1',
      }),
    );
    expect(screen.getByText('logic.errors.codexHistoryOversizedRemote')).toBeTruthy();
    expect(screen.queryByTitle('chat.errorBanner.retryTitle')).toBeNull();
    expect(screen.queryByTitle('chat.errorBanner.forkStripOversizedHistoryTitle')).toBeNull();
  });

  it('hides Retry on device-link and does not show a strip-fork button', () => {
    render(
      createElement(ErrorBanner, {
        error: 'oversized',
        errorReason: 'codex_history_oversized',
        retryText: 'retry-token',
        onRetry: vi.fn(),
        onForkStripEncrypted: vi.fn(),
        agentKind: 'codex',
        deviceLinkDeviceId: 'device-1',
      }),
    );
    expect(screen.getByText('logic.errors.codexHistoryOversized')).toBeTruthy();
    expect(screen.queryByText('logic.errors.codexHistoryOversizedRemote')).toBeNull();
    expect(screen.queryByTitle('chat.errorBanner.retryTitle')).toBeNull();
    expect(screen.queryByTitle('chat.errorBanner.forkStripOversizedHistoryTitle')).toBeNull();
  });
});

const XAI_REJECTED_RAW = `OpenAI API error (400): ${JSON.stringify({
  message: `litellm.BadRequestError: XaiException - ${JSON.stringify({
    error: { message: 'Upstream rejected the request!', type: 'invalid_request_error' },
  })}`,
  type: null,
  param: null,
  code: '400',
})}`;


describe('ErrorBanner — LiteLLM 外壳拆封', () => {
  it('展示上游内层原文，协议外壳可展开', () => {
    render(
      createElement(ErrorBanner, {
        error: XAI_REJECTED_RAW,
        retryText: 'retry-token',
        onRetry: vi.fn(),
        agentKind: 'pi',
      }),
    );

    expect(screen.getByText('chat.errorBanner.replyFailed')).toBeTruthy();
    expect(screen.queryByText(XAI_REJECTED_RAW)).toBeNull();
    fireEvent.click(screen.getByText('chat.errorBanner.networkShowRaw'));
    expect(screen.getByText(XAI_REJECTED_RAW)).toBeTruthy();
  });
});

describe('模型组手动恢复', () => {
  it.each(['light', 'dark'])('等待换源时禁用重试，仅让原失败消息继续（%s）', async theme => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const onRetry = vi.fn();
    let resolve!: (value: boolean) => void;
    const onSwitch = vi.fn(() => new Promise<boolean>(done => { resolve = done; }));
    const label = '换到备用模型继续';
    let clientId = 'u1';
    render(createElement(ErrorBanner, {
      error: 'The server is overloaded', retryText: 'token', onRetry, agentKind: 'pi',
      getRecoveryClientId: () => clientId, modelGroupSwitch: { label, onSwitch },
    }));
    const button = screen.getByTitle(label);
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(screen.getByTitle('chat.errorBanner.retryTitle'));
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
    clientId = 'u2';
    await act(async () => { resolve(true); });
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(button);
    await act(async () => { resolve(false); });
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(button);
    await act(async () => { resolve(true); });
    expect(onRetry).toHaveBeenCalledExactlyOnceWith('token', 'u2');
    document.documentElement.classList.remove('dark');
  });
});

describe('Gemini 按分钟输入限额', () => {
  const error = JSON.stringify({ error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_paid_tier_input_token_count. Generate content input tokens per minute limit exceeded. Please retry in 56.6s.',
  } });

  it('等待期间显示秒数，重试用尽后移除倒计时并可手动重试', () => {
    const props = { error, retryText: 'retry-token', onRetry: vi.fn() };
    const view = render(createElement(ErrorBanner, { ...props, usageLimitWait: { resumeAt: Date.now() + 57_000 } }));
    expect(screen.getByText('chat.geminiRateLimit.title')).toBeTruthy();
    expect(screen.getByText('chat.geminiRateLimit.retryIn')).toBeTruthy();
    view.rerender(createElement(ErrorBanner, { ...props, errorReason: 'gemini-input-retry-exhausted' }));
    expect(screen.queryByText('chat.geminiRateLimit.retryIn')).toBeNull();
    expect(screen.getByText('chat.geminiRateLimit.exhausted')).toBeTruthy();
    fireEvent.click(screen.getByTitle('chat.errorBanner.retryTitle'));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });
});
