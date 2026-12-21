// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInstance, type TFunction } from 'i18next';
import { NEW_MAKER_DRAFT_KEY } from '@/features/cc-agent/newMakerDraftKeys';
import { buildSessionDeepLink } from '@/lib/deepLink';
import en from '@/i18n/locales/en/common.json';
import ja from '@/i18n/locales/ja/common.json';
import ko from '@/i18n/locales/ko/common.json';
import zhCN from '@/i18n/locales/zh-CN/common.json';
import zhTW from '@/i18n/locales/zh-TW/common.json';
import {
  clearDraft,
  getDraft,
  plainTextToTiptapDoc,
  saveDraft,
} from '@/lib/composerDraftStore';
import {
  buildAutomationResolvePrompt,
  openAutomationAiResolve,
  type AutomationFailureContext,
} from '../automationAiResolve';

const fakeT = ((key: string, opts?: Record<string, unknown>) => {
  if (!opts) return key;
  return `${key}:${JSON.stringify(opts)}`;
}) as unknown as TFunction;

describe('buildAutomationResolvePrompt', () => {
  it.each(Object.entries({ en, ja, ko, 'zh-CN': zhCN, 'zh-TW': zhTW }))(
    '%s 的多条诊断应显示实际数量和每项详情',
    async (locale, translation) => {
      const t = await createInstance().init({
        lng: locale,
        fallbackLng: false,
        resources: { [locale]: { translation } },
        interpolation: { escapeValue: false },
      });
      const prompt = buildAutomationResolvePrompt(t, [
        { runId: 'alpha', reasonCategory: 'precheck' },
        { runId: 'beta', reasonCategory: 'precheck' },
      ], locale);
      expect(prompt).toContain('2');
      expect(prompt).toContain('runId: alpha');
      expect(prompt).toContain('runId: beta');
      expect(prompt).not.toContain('{{');
    },
  );

  it('formats single and multi failure entries with redacted secrets and reset time', () => {
    const single: AutomationFailureContext = {
      scheduleId: 'sched-1',
      scheduleName: 'PR #9838',
      runId: 'run-1',
      firedAt: Date.UTC(2026, 11, 1, 10, 0, 0),
      sessionId: 'sess-1',
      reasonCategory: 'subscription-limited',
      resetAtMs: Date.UTC(2026, 11, 4, 7, 0, 0),
      errorMsg: '[SUBSCRIPTION_ACCOUNT_LIMITED] token: fixture-only',
    };
    const singlePrompt = buildAutomationResolvePrompt(fakeT, [single], 'en');
    expect(singlePrompt).toContain('scheduler.aiResolve.singlePrompt');
    expect(singlePrompt).toContain('sched-1');
    expect(singlePrompt).toContain(buildSessionDeepLink('sess-1'));
    expect(singlePrompt).toContain('token: [REDACTED]');
    expect(singlePrompt).not.toContain('fixture-only');

    const multiPrompt = buildAutomationResolvePrompt(
      fakeT,
      [single, { scheduleId: 'sched-2', scheduleName: 'Drift Check', runId: 'run-2', reasonCategory: 'precheck' }],
      'zh-CN',
    );
    expect(multiPrompt).toContain('scheduler.aiResolve.multiPrompt');
    expect(multiPrompt).toContain('"count":2');
    expect(multiPrompt).toContain('Drift Check');
  });
});

describe('openAutomationAiResolve', () => {
  beforeEach(() => {
    localStorage.clear();
    clearDraft(NEW_MAKER_DRAFT_KEY);
  });

  afterEach(() => {
    clearDraft(NEW_MAKER_DRAFT_KEY);
  });

  const sampleFailure: AutomationFailureContext = {
    scheduleId: 'sched-1',
    scheduleName: 'PR #9838',
    runId: 'run-1',
    reasonCategory: 'subscription-limited',
    errorMsg: '[SUBSCRIPTION_ACCOUNT_LIMITED] reached 7d limit',
  };

  it('prefills the new-task composer draft and navigates to /cc-agent/new without auto-sending', () => {
    const navigate = vi.fn();
    const opened = openAutomationAiResolve({
      failures: [sampleFailure],
      t: fakeT,
      locale: 'zh-CN',
      navigate,
    });
    expect(opened).toBe(true);
    expect(navigate).toHaveBeenCalledWith('/cc-agent/new');

    const draft = getDraft(NEW_MAKER_DRAFT_KEY);
    const json = JSON.stringify(draft?.text);
    expect(json).toContain('scheduler.aiResolve.singlePrompt');
    expect(json).toContain('PR #9838');
  });

  it('does not duplicate the localized prompt with list items when clicked again', async () => {
    const i18n = createInstance();
    const t = await i18n.init({
      lng: 'zh-CN',
      resources: { 'zh-CN': { translation: zhCN } },
      interpolation: { escapeValue: false },
    });
    const navigate = vi.fn();
    openAutomationAiResolve({ failures: [sampleFailure], t, locale: 'zh-CN', navigate });
    const firstSnapshot = JSON.stringify(getDraft(NEW_MAKER_DRAFT_KEY)?.text);
    expect(firstSnapshot).toContain('bulletList');

    openAutomationAiResolve({ failures: [sampleFailure], t, locale: 'zh-CN', navigate });
    const secondSnapshot = JSON.stringify(getDraft(NEW_MAKER_DRAFT_KEY)?.text);
    expect(secondSnapshot).toBe(firstSnapshot);
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it('preserves an existing unrelated draft in /cc-agent/new and appends the resolve prompt', () => {
    saveDraft(NEW_MAKER_DRAFT_KEY, {
      text: plainTextToTiptapDoc('Keep my existing notes'),
      attachments: [],
    });
    const navigate = vi.fn();
    openAutomationAiResolve({ failures: [sampleFailure], t: fakeT, locale: 'zh-CN', navigate });

    const json = JSON.stringify(getDraft(NEW_MAKER_DRAFT_KEY)?.text);
    expect(json).toContain('Keep my existing notes');
    expect(json).toContain('PR #9838');
    expect(navigate).toHaveBeenCalledWith('/cc-agent/new');
  });

  it('不能把远程自动化诊断填进本机草稿', () => {
    const navigate = vi.fn();
    expect(openAutomationAiResolve({
      failures: [{ ...sampleFailure, deviceId: 'other' }], t: fakeT, navigate,
    })).toBe(false);
    expect(getDraft(NEW_MAKER_DRAFT_KEY)).toBeUndefined();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('returns false and skips navigation when no failures are provided', () => {
    const navigate = vi.fn();
    expect(openAutomationAiResolve({ failures: [], t: fakeT, navigate })).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});
