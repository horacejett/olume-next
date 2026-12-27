/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/__tests__/botGroupPresentation.test.ts，Apache-2.0。
 */
import { expect, it } from "vitest";
import {
  BOT_GROUP_SLOWMODE_MAX_SECONDS, activeBotGroupSlowmodeSeconds, computeBotGroupSlowmodeCooldownMs,
  isBotGroupSlowmodeExempt, normalizeBotGroupSlowmodeSeconds,
} from "./slowmode.ts";

it('normalizes slowmode intervals, exempts managers/bots, separates topic_post vs message scopes, and computes cooldowns', () => {
  expect(normalizeBotGroupSlowmodeSeconds(undefined)).toBe(0);
  expect(normalizeBotGroupSlowmodeSeconds(-5)).toBe(0);
  expect(normalizeBotGroupSlowmodeSeconds(12.9)).toBe(12);
  expect(normalizeBotGroupSlowmodeSeconds(BOT_GROUP_SLOWMODE_MAX_SECONDS + 99)).toBe(BOT_GROUP_SLOWMODE_MAX_SECONDS);

  expect(isBotGroupSlowmodeExempt('owner', 'human')).toBe(true);
  expect(isBotGroupSlowmodeExempt('admin', 'human')).toBe(true);
  expect(isBotGroupSlowmodeExempt('member', 'bot')).toBe(true);
  expect(isBotGroupSlowmodeExempt('member', 'integration')).toBe(true);
  expect(isBotGroupSlowmodeExempt('member', 'human')).toBe(false);

  const base = { supportsSlowmode: true, chatMode: 'topic' as const, slowmodeSeconds: 10, topicPostSlowmodeSeconds: 300 };
  expect(activeBotGroupSlowmodeSeconds({ ...base, threadRootId: null, viewerRole: 'member', viewerActorKind: 'human' })).toBe(300);
  expect(activeBotGroupSlowmodeSeconds({ ...base, threadRootId: 'root-1', viewerRole: 'member', viewerActorKind: 'human' })).toBe(10);
  expect(activeBotGroupSlowmodeSeconds({ ...base, chatMode: 'standard', threadRootId: null, viewerRole: 'member', viewerActorKind: 'human' })).toBe(10);
  expect(activeBotGroupSlowmodeSeconds({ ...base, threadRootId: null, viewerRole: 'admin', viewerActorKind: 'human' })).toBe(0);
  expect(activeBotGroupSlowmodeSeconds({ ...base, supportsSlowmode: false, threadRootId: null, viewerRole: 'member', viewerActorKind: 'human' })).toBe(0);

  expect(computeBotGroupSlowmodeCooldownMs({ intervalSeconds: 30, lastSentAt: 10_000, now: 18_000 })).toBe(22_000);
  expect(computeBotGroupSlowmodeCooldownMs({ intervalSeconds: 30, lastSentAt: 10_000, serverRetryAt: 55_000, now: 18_000 })).toBe(37_000);
  expect(computeBotGroupSlowmodeCooldownMs({ intervalSeconds: 0, lastSentAt: 10_000, serverRetryAt: 55_000, now: 18_000 })).toBe(0);
});
