import { describe, expect, it } from 'vitest';
import {
  modelGroupCandidateKey, expandMergedSources, isBelowReserveUnavailable,
  modelGroupAutoSwitchFor, modelGroupAutoSwitchOn, modelGroupsConfigForRemote, normalizeModelGroupsConfig,
  type ModelGroupRoute, type ModelGroupsConfig, type ModelGroupTraceQuota,
} from '../../../shared/modelGroups.js';
import { evaluateModelGroupBeforeSend } from '../turnRouting.js';
import { modelGroupCandidateHasQuota, pickModelGroupCandidate, type ModelGroupCandidateFacts } from '../pick.js';

const NOW = Date.UTC(2026, 10, 11, 4);
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const week = (usedPercent: number, resetInHours: number): ModelGroupTraceQuota =>
  ({ usedPercent, resetAtMs: NOW + resetInHours * HOUR, windowMs: WEEK });
const fiveHour = (usedPercent: number, resetInHours: number): ModelGroupTraceQuota =>
  ({ usedPercent, resetAtMs: NOW + resetInHours * HOUR, windowMs: 5 * HOUR });

const route = (strategy: ModelGroupRoute['strategy'], off: number[] = []): ModelGroupRoute => ({
  id: 'r1', name: '主力编程', strategy,
  candidates: ['a', 'b', 'api'].map((providerId, index) => ({
    agentKind: 'codex', providerId, model: 'gpt', ...(off.includes(index) ? { off: true } : {}),
  })),
});
const fact = (windows: ModelGroupTraceQuota[] | null, available = true): ModelGroupCandidateFacts =>
  ({ available, modelName: 'GPT', sourceName: 'S', windows });

const FACTS = [fact([week(26, 100)]), fact([week(39, 20)]), fact(null)];

describe('pickModelGroupCandidate', () => {
  it.each([
    ['expiring', undefined, 1, 'expiring'],
    ['order', undefined, 0, 'order'],
    ['rotate', 'codex\u0000a\u0000gpt', 1, 'rotate'],
    ['rotate', 'codex\u0000api\u0000gpt', 0, 'rotate'],
  ] as const)('%s picks by its own rule', (strategy, lastPickedKey, index, why) => {
    const picked = pickModelGroupCandidate(route(strategy), FACTS, { now: NOW, lastPickedKey });
    expect(picked.index).toBe(index);
    expect(picked.trace[index]).toMatchObject({ state: 'picked', why });
  });

  it('explains every candidate it did not pick', () => {
    const facts = [
      fact([week(100, 30)]),
      fact([week(10, 20), fiveHour(95, 4)]),
      fact([week(50, 20)]),
      fact(null, false),
    ];
    const four: ModelGroupRoute = {
      ...route('expiring'),
      candidates: [...route('expiring').candidates, { agentKind: 'codex', providerId: 'gone', model: 'gpt' }],
    };
    const picked = pickModelGroupCandidate(four, facts, { now: NOW });
    expect(picked.index).toBe(2);
    expect(picked.trace.map((entry) => entry.why)).toEqual(['limited', 'tight', 'expiring', 'unavailable']);
    expect(picked.trace[0].limitedUntilMs).toBe(NOW + 30 * HOUR);
  });

  it('skips a source the user turned off even when it is the most urgent', () => {
    const picked = pickModelGroupCandidate(route('expiring', [1]), FACTS, { now: NOW });
    expect(picked.index).toBe(0);
    expect(picked.trace[1]).toMatchObject({ state: 'skipped', why: 'off' });
  });

  it('falls back to the source that recovers first when every one is exhausted', () => {
    const facts = [fact([week(100, 50)]), fact([week(100, 3)]), fact(null, false)];
    const picked = pickModelGroupCandidate(route('order'), facts, { now: NOW });
    expect(picked.index).toBe(1);
    expect(picked.trace[1]).toMatchObject({ state: 'picked', why: 'soonest', limitedUntilMs: NOW + 3 * HOUR });
  });

  const priced = (price: number | null, extra: Partial<ModelGroupCandidateFacts> = {}): ModelGroupCandidateFacts =>
    ({ ...fact(null), price, ...extra });
  it.each([
    ['a subscription with quota left costs nothing extra', [fact([week(26, 100)]), priced(15), priced(3)], 0, 'cheapestFree'],
    ['an exhausted subscription falls to the lowest listed price', [fact([week(100, 10)]), priced(15), priced(3)], 2, 'cheapest'],
    ['an unknown price ranks after known ones; ties keep list order', [priced(null), priced(15), priced(15)], 1, 'cheapest'],
    ['with no price known it only takes the first, not "cheapest"', [priced(null), priced(null), priced(null)], 0, 'order'],
  ] as const)('cheapest: %s', (_name, facts, index, why) => {
    const picked = pickModelGroupCandidate(route('cheapest'), facts, { now: NOW });
    expect(picked.index).toBe(index);
    expect(picked.trace[index]).toMatchObject({ state: 'picked', why });
  });

  it('keeps only sources that can see images when the message has one, and says when none can', () => {
    const vision = [fact(null), { ...fact(null), acceptsImage: true }, fact(null)];
    const applied = pickModelGroupCandidate(route('order'), vision, { now: NOW, needsImage: true });
    expect(applied).toMatchObject({ index: 1, image: 'applied' });
    expect(applied.trace[0]).toMatchObject({ state: 'skipped', why: 'noVision' });
    const fallback = pickModelGroupCandidate(route('order'), FACTS, { now: NOW, needsImage: true });
    expect(fallback).toMatchObject({ index: 0, image: 'fallback' });
  });

  it('picks nothing when no source is connected', () => {
    const picked = pickModelGroupCandidate(route('expiring'), [fact(null, false), fact(null, false), fact(null, false)], { now: NOW });
    expect(picked.index).toBeNull();
  });
});

describe('strategies added on 2026-11-21', () => {
  const key = (providerId: string) => `codex\u0000${providerId}\u0000gpt`;

  it.each([
    ['keeps the last source while it still has quota, even when an earlier one has more', 'b', FACTS, 1, 'drain'],
    ['moves on to the next one only after the last one runs out', 'b', [FACTS[0], fact([week(100, 20)]), fact(null)], 2, 'drainNext'],
    ['wraps to the start when the last one was at the end of the list', 'api', [FACTS[0], FACTS[1], fact(null, false)], 0, 'drainNext'],
    ['starts with the first usable source when nothing was used before', undefined, FACTS, 0, 'drain'],
  ] as const)('drain %s', (_name, last, facts, index, why) => {
    const picked = pickModelGroupCandidate(route('drain'), facts, { now: NOW, lastPickedKey: last ? key(last) : null });
    expect(picked.index).toBe(index);
    expect(picked.trace[index]).toMatchObject({ state: 'picked', why });
  });

  it('headroom picks the largest share left, by the weekly window when there is one, and says how much is left', () => {
    const facts = [fact([week(26, 100), fiveHour(90, 2)]), fact([week(39, 20)]), fact(null)];
    const picked = pickModelGroupCandidate(route('headroom'), facts, { now: NOW });
    expect(picked.index).toBe(0);
    expect(picked.trace[0]).toMatchObject({ why: 'headroom', quota: { usedPercent: 26, windowMs: WEEK } });
    const short = pickModelGroupCandidate(route('headroom'), [fact([fiveHour(50, 2)]), fact([fiveHour(20, 2)]), fact([fiveHour(20, 1)])], { now: NOW });
    expect(short.index).toBe(1);
    const unknown = pickModelGroupCandidate(route('headroom'), [fact(null), fact(null), fact(null)], { now: NOW });
    expect(unknown.trace[0]).toMatchObject({ state: 'picked', why: 'order' });
  });

  const twoRoutes = (exceptions: unknown): ModelGroupsConfig => normalizeModelGroupsConfig({ routes: [
    { ...route('order'), exceptions },
    { id: 'r2', name: '周末', strategy: 'order', candidates: [{ agentKind: 'codex', providerId: 'b', model: 'gpt' }] },
  ] });

  it('saves weights and weekdays in their bounds and drops the ones that mean the default', () => {
    const saved = twoRoutes([
      { when: { type: 'hours', from: 23, to: 8, days: [6, 5, 5, 9, 'x'] }, use: { type: 'route', routeId: 'r2' } },
      { when: { type: 'hours', from: 9, to: 18, days: [0, 1, 2, 3, 4, 5, 6] }, use: { type: 'route', routeId: 'r2' } },
      { when: { type: 'hours', from: 9, to: 18, days: [] }, use: { type: 'route', routeId: 'r2' } },
    ]);
    expect(saved.routes[0].exceptions?.map((item) => item.when)).toEqual([
      { type: 'hours', from: 23, to: 8, days: [5, 6] },
      { type: 'hours', from: 9, to: 18 },
      { type: 'hours', from: 9, to: 18 },
    ]);
    const weights = normalizeModelGroupsConfig({ routes: [{ id: 'w', name: 'W', strategy: 'weighted', candidates: [
      { agentKind: 'codex', providerId: 'a', model: 'gpt', weight: 2.6 },
      { agentKind: 'codex', providerId: 'b', model: 'gpt', weight: 5000 },
      { agentKind: 'codex', providerId: 'c', model: 'gpt', weight: 1 },
      { agentKind: 'codex', providerId: 'd', model: 'gpt', weight: 'heavy' },
    ] }] });
    expect(weights.routes[0].candidates.map((item) => item.weight)).toEqual([3, 1000, undefined, undefined]);
  });

  it('sends phones and other computers a strategy they already know, with the real one alongside', () => {
    const config = normalizeModelGroupsConfig({ routes: [route('drain'), { ...route('order'), id: 'r2' }] });
    const wire = modelGroupsConfigForRemote(config);
    expect(wire.routes.map((item) => [item.strategy, (item as { pick?: string }).pick])).toEqual([['order', 'drain'], ['order', undefined]]);
    expect(normalizeModelGroupsConfig(JSON.parse(JSON.stringify(wire))).routes.map((item) => item.strategy)).toEqual(['drain', 'order']);
  });
});

describe('auto switch setting', () => {
  it.each([
    ['never set', {}, true, undefined],
    ['turned off', { autoSwitch: false }, false, false],
    ['a stray true', { autoSwitch: true }, true, undefined],
    ['junk', { autoSwitch: 'no' }, true, undefined],
  ] as const)('reads a mode with %s', (_name, extra, on, stored) => {
    const [saved] = normalizeModelGroupsConfig({ routes: [{ ...route('order'), ...extra }] }).routes;
    expect(modelGroupAutoSwitchOn(saved)).toBe(on);
    expect(saved.autoSwitch).toBe(stored);
  });

  it('follows the mode the task was opened with, and stops once that mode is gone', () => {
    const config = normalizeModelGroupsConfig({ routes: [route('order'), { ...route('order'), id: 'r2', autoSwitch: false }] });
    expect(modelGroupAutoSwitchFor(config, { type: 'route', id: 'r1' })).toBe(true);
    expect(modelGroupAutoSwitchFor(config, { type: 'route', id: 'r2' })).toBe(false);
    expect(modelGroupAutoSwitchFor(config, { type: 'route', id: 'gone' })).toBe(false);
  });
});

describe('minimum quota reserve floor', () => {
  const shortWindow = (usedPercent: number, resetInHours: number): ModelGroupTraceQuota =>
    ({ usedPercent, resetAtMs: NOW + resetInHours * HOUR, windowMs: 5 * HOUR });
  const makeFact = (
    windows: ModelGroupTraceQuota[] | null,
    extra: Partial<ModelGroupCandidateFacts> = {},
  ): ModelGroupCandidateFacts => ({
    available: true,
    modelName: extra.modelName ?? 'Model',
    sourceName: extra.sourceName ?? 'Source',
    windows,
    ...extra,
  });

  it('skips candidates whose short, long, or scoped window falls at or below reservePercent while keeping pay-as-you-go unaffected', () => {
    const route: ModelGroupRoute = {
      id: 'r-reserve',
      name: 'Claude Safe',
      strategy: 'order',
      reservePercent: 10,
      candidates: [
        { agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', accountId: 'main' },
        { agentKind: 'cc', providerId: 'claude', model: 'claude-sonnet-4-6', accountId: 'main' },
        { agentKind: 'pi', providerId: 'anthropic-api', model: 'claude-sonnet-4-6' },
      ],
    };

    const opusScopedHit = pickModelGroupCandidate(route, [
      makeFact([week(52, 48), shortWindow(91, 0.2)], { modelName: 'Opus', sourceName: 'Claude Main' }),
      makeFact([week(52, 48), shortWindow(18, 3)], { modelName: 'Sonnet', sourceName: 'Claude Main' }),
      makeFact(null, { payAsYouGo: true, modelName: 'Sonnet API', sourceName: 'API' }),
    ], { now: NOW });

    expect(opusScopedHit.index).toBe(1);
    expect(opusScopedHit.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10, quota: { usedPercent: 91 } });
    expect(opusScopedHit.trace[1]).toMatchObject({ state: 'picked' });

    const sharedBucketHit = pickModelGroupCandidate(route, [
      makeFact([week(90, 48), shortWindow(20, 3)], { modelName: 'Opus', sourceName: 'Claude Main' }),
      makeFact([week(90, 48), shortWindow(18, 3)], { modelName: 'Sonnet', sourceName: 'Claude Main' }),
      makeFact(null, { payAsYouGo: true, modelName: 'Sonnet API', sourceName: 'API' }),
    ], { now: NOW });

    expect(sharedBucketHit.index).toBe(2);
    expect(sharedBucketHit.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });
    expect(sharedBucketHit.trace[1]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });
    expect(sharedBucketHit.trace[2]).toMatchObject({ state: 'picked' });
  });

  it('hard-stops with null index when all candidates hit reserve instead of falling back to soonest or credits', () => {
    const route: ModelGroupRoute = {
      id: 'r-hard-stop',
      name: 'Hard Stop',
      strategy: 'order',
      reservePercent: 10,
      candidates: [
        { agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', accountId: 'a', allowCredits: true },
        { agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', accountId: 'b', allowCredits: true },
      ],
    };

    const picked = pickModelGroupCandidate(route, [
      makeFact([week(91, 2)], { credits: true }),
      makeFact([week(100, 1)], { credits: true }),
    ], { now: NOW });

    expect(picked.index).toBeNull();
    expect(picked.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });
    expect(picked.trace[1]).toMatchObject({ state: 'skipped', why: 'limited', reservePercent: 10 });
    expect(isBelowReserveUnavailable({ outcome: 'unavailable', groupName: 'Hard Stop', trace: [picked.trace[1]!] })).toBe(true);
    expect(isBelowReserveUnavailable({
      outcome: 'unavailable',
      groupName: 'No Reserve',
      trace: [{ ...picked.trace[1]!, reservePercent: undefined }],
    })).toBe(false);

    const unapprovedCreditsRoute: ModelGroupRoute = {
      id: 'r-hard-stop-no-credits-flag',
      name: 'Hard Stop Unapproved Credits',
      strategy: 'order',
      reservePercent: 10,
      candidates: [{ agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', accountId: 'a' }],
    };
    const belowReserveOnly = pickModelGroupCandidate(unapprovedCreditsRoute, [
      makeFact([week(91, 2)], { credits: true }),
    ], { now: NOW });
    expect(belowReserveOnly.index).toBeNull();
    expect(belowReserveOnly.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });
    expect(belowReserveOnly.creditsExcludedIndices).toBeUndefined();
  });

  it('isolates different reserve thresholds across independent routes and uses the stricter floor for merged inner routes', () => {
    const candidate = { agentKind: 'cc' as const, providerId: 'claude', model: 'claude-opus-4-6', accountId: 'main' };
    const factAt18 = [makeFact([week(82, 24)])];

    const routeA: ModelGroupRoute = { id: 'ra', name: 'A', strategy: 'order', reservePercent: 20, candidates: [candidate] };
    const routeB: ModelGroupRoute = { id: 'rb', name: 'B', strategy: 'order', reservePercent: 10, candidates: [candidate] };

    expect(pickModelGroupCandidate(routeA, factAt18, { now: NOW }).index).toBeNull();
    expect(pickModelGroupCandidate(routeB, factAt18, { now: NOW }).index).toBe(0);

    const expanded = expandMergedSources(
      {
        id: 'outer',
        name: 'Outer',
        strategy: 'order',
        reservePercent: 10,
        candidates: [{ agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', merged: { id: 'auto:claude', model: 'opus' } }],
      },
      {
        sourceRoutes: [{ id: 'auto:claude', name: 'Claude', strategy: 'expiring', reservePercent: 20, auto: true, sources: [{ providerId: 'claude', accountId: 'main' }] }],
        routes: [{
          id: 'src:child',
          name: 'Claude Opus',
          strategy: 'expiring',
          reservePercent: 20,
          parent: { id: 'auto:claude', name: 'Claude', model: 'opus' },
          candidates: [candidate],
        }],
      },
    );
    expect(expanded.candidates[0]?.via?.reservePercent).toBe(20);
    const nestedPick = pickModelGroupCandidate(expanded, factAt18, { now: NOW });
    expect(nestedPick.index).toBeNull();
    expect(nestedPick.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 20 });
  });

  it.each([91, 100])('switches within the same account when only the current model scoped window is %i%% used', async (scopedUsed) => {
    const opus = { agentKind: 'cc' as const, providerId: 'claude', model: 'claude-opus-4-6', accountId: 'main' };
    const sonnet = { agentKind: 'cc' as const, providerId: 'claude', model: 'claude-sonnet-4-6', accountId: 'main' };
    const route: ModelGroupRoute = {
      id: 'r-mid',
      name: 'Daily',
      strategy: 'order',
      reservePercent: 10,
      candidates: [opus, sonnet],
    };

    const run = (facts: ModelGroupCandidateFacts[], autoSwitch?: false) => evaluateModelGroupBeforeSend({
      readBinding: () => ({ selection: { type: 'route', id: 'r-mid' }, pickedKey: modelGroupCandidateKey(opus), at: NOW }),
      config: () => normalizeModelGroupsConfig({ routes: [{ ...route, ...(autoSwitch === false ? { autoSwitch } : {}) }] }),
      candidateFacts: async () => facts,
      now: () => NOW,
    }, 's1', {
      source: 'desktop',
      agentKind: 'cc',
      providerId: 'claude',
      model: 'claude-opus-4-6',
      lastTurnEndedAt: NOW - 30_000,
    }, { hasImages: false });

    const switched = await run([
      makeFact([week(52, 48), shortWindow(scopedUsed, 3)], { modelName: 'Opus', sourceName: 'Claude Main' }),
      makeFact([week(52, 48), shortWindow(20, 3)], { modelName: 'Sonnet', sourceName: 'Claude Main' }),
    ]);
    expect(switched).toMatchObject({
      action: 'switch',
      cause: 'preflight-unavailable',
      target: { providerId: 'claude', model: 'claude-sonnet-4-6', accountId: 'main' },
    });

    const blockedAll = await run([
      makeFact([week(91, 48)], { modelName: 'Opus', sourceName: 'Claude Main' }),
      makeFact([week(91, 48)], { modelName: 'Sonnet', sourceName: 'Claude Main' }),
    ]);
    expect(blockedAll).toEqual({
      action: 'block',
      reason: 'below-reserve',
      groupName: 'Daily',
      reasons: ['belowReserve'],
    });

    const blockedAutoSwitchOff = await run([
      makeFact([week(52, 48), shortWindow(scopedUsed, 3)], { modelName: 'Opus', sourceName: 'Claude Main' }),
      makeFact([week(52, 48), shortWindow(20, 3)], { modelName: 'Sonnet', sourceName: 'Claude Main' }),
    ], false);
    expect(blockedAutoSwitchOff).toEqual({
      action: 'block',
      reason: 'below-reserve',
      groupName: 'Daily',
      reasons: scopedUsed === 100 ? ['belowReserve', 'limited'] : ['belowReserve'],
    });
  });

  it('evaluates the actual account of an already-bound pool source before reusing it', async () => {
    const pool = { agentKind: 'cc' as const, providerId: 'claude', model: 'claude-opus-4-6' };
    const standby = { agentKind: 'cc' as const, providerId: 'backup', model: 'claude-opus-4-6' };
    const selected: ModelGroupRoute = { id: 'bound-pool', name: 'Daily', strategy: 'order', reservePercent: 10, candidates: [pool, standby] };
    const key = modelGroupCandidateKey(pool);
    const result = await evaluateModelGroupBeforeSend({
      readBinding: () => ({ selection: { type: 'route', id: selected.id }, pickedKey: key, at: NOW }),
      readTaskAccount: () => 'existing',
      config: () => ({ routes: [selected] }),
      candidateFacts: async (_route, _context, options) => [
        makeFact([week(options?.boundQuotaSource?.key === key && options.boundQuotaSource.accountId === 'existing' ? 95 : 20, 48)]),
        makeFact([week(20, 48)]),
      ],
      now: () => NOW,
    }, 'bound', { source: 'desktop', ...pool, lastTurnEndedAt: NOW - 1000 }, {});
    expect(result).toMatchObject({ action: 'switch', currentBelowReserve: true, target: { providerId: 'backup' } });
  });

  it('gives inner pool quota precedence over shadowed local windows for reserve checks', () => {
    const groupRoute: ModelGroupRoute = {
      id: 'inner-precedence',
      name: 'Pool',
      strategy: 'order',
      reservePercent: 10,
      candidates: [
        { agentKind: 'cc', providerId: 'claude-pool', model: 'claude-opus-4-6' },
      ],
    };
    const healthyInner = pickModelGroupCandidate(groupRoute, [
      {
        available: true,
        modelName: 'Opus',
        sourceName: 'Claude Pool',
        windows: [week(95, 12)],
        inner: { limited: false, fiveHourTight: false, urgency: 10, headroom: 80 },
      },
    ], { now: NOW });
    expect(healthyInner.index).toBe(0);

    const lowInner = pickModelGroupCandidate(groupRoute, [
      {
        available: true,
        modelName: 'Opus',
        sourceName: 'Claude Pool',
        windows: [week(20, 12)],
        inner: { limited: false, fiveHourTight: false, urgency: 10, headroom: 5 },
      },
    ], { now: NOW });
    expect(lowInner.index).toBeNull();
    expect(lowInner.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });

    const limitedInnerWithCredits = pickModelGroupCandidate(groupRoute, [
      {
        available: true,
        modelName: 'Opus',
        sourceName: 'Claude Pool',
        credits: true,
        windows: [week(20, 12)],
        inner: { limited: true, limitedUntilMs: NOW + 3_600_000, fiveHourTight: false, urgency: null, headroom: 0 },
      },
    ], { now: NOW });
    expect(limitedInnerWithCredits.index).toBeNull();

    const fiveHourLowInner = pickModelGroupCandidate(groupRoute, [
      {
        available: true,
        modelName: 'Opus',
        sourceName: 'Claude Pool',
        windows: [week(20, 12)],
        inner: { limited: false, fiveHourTight: false, urgency: 10, headroom: 70, minWindowLeft: 5 },
      },
    ], { now: NOW });
    expect(fiveHourLowInner.index).toBeNull();
    expect(fiveHourLowInner.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });
  });

  it('still hard-blocks mid-session when current drops straight to 0% on a reserved route', async () => {
    const opus = { agentKind: 'cc' as const, providerId: 'claude', model: 'claude-opus-4-6' };
    const noAutoRoute: ModelGroupRoute = {
      id: 'zero-drop-no-auto',
      name: 'NoAuto',
      strategy: 'order',
      autoSwitch: false,
      reservePercent: 10,
      candidates: [
        opus,
        { agentKind: 'codex', providerId: 'openai', model: 'gpt-5.4' },
      ],
    };
    const blockedNoAuto = await evaluateModelGroupBeforeSend(
      {
        readBinding: () => ({ selection: { type: 'route', id: noAutoRoute.id }, pickedKey: modelGroupCandidateKey(opus), at: NOW }),
        config: () => ({ routes: [noAutoRoute] }),
        candidateFacts: async () => [
          { available: true, modelName: 'Opus', sourceName: 'Claude', credits: true, windows: [week(100, 12)] },
          { available: true, modelName: 'GPT', sourceName: 'OpenAI', windows: [week(20, 12)] },
        ],
        now: () => NOW + 1_000,
      },
      'sess-zero-no-auto',
      { source: 'desktop', agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', lastTurnEndedAt: NOW },
      {},
    );
    expect(blockedNoAuto).toEqual({
      action: 'block',
      reason: 'below-reserve',
      groupName: 'NoAuto',
      reasons: ['belowReserve', 'limited'],
    });

    const singleRoute: ModelGroupRoute = {
      id: 'zero-drop-only',
      name: 'OnlyOne',
      strategy: 'order',
      reservePercent: 10,
      candidates: [opus],
    };
    const blockedOnly = await evaluateModelGroupBeforeSend(
      {
        readBinding: () => ({ selection: { type: 'route', id: singleRoute.id }, pickedKey: modelGroupCandidateKey(opus), at: NOW }),
        config: () => ({ routes: [singleRoute] }),
        candidateFacts: async () => [
          { available: true, modelName: 'Opus', sourceName: 'Claude', credits: true, windows: [week(100, 12)] },
        ],
        now: () => NOW + 1_000,
      },
      'sess-zero-only',
      { source: 'desktop', agentKind: 'cc', providerId: 'claude', model: 'claude-opus-4-6', lastTurnEndedAt: NOW },
      {},
    );
    expect(blockedOnly).toEqual({
      action: 'block',
      reason: 'below-reserve',
      groupName: 'OnlyOne',
      reasons: ['belowReserve', 'limited'],
    });
  });

  it('ignores below-reserve vision candidates when falling back from a disabled member in an auto route', async () => {
    const disabledCurrent = { agentKind: 'cc' as const, providerId: 'claude-a', model: 'claude-opus-4-6', off: true };
    const visionBelowReserve = { agentKind: 'cc' as const, providerId: 'claude-b', model: 'claude-opus-4-6' };
    const healthyTextOnly = { agentKind: 'cc' as const, providerId: 'claude-c', model: 'claude-opus-4-6' };
    const autoChild: ModelGroupRoute = {
      id: 'src:auto:anthropic|opus',
      name: 'Opus',
      strategy: 'order',
      reservePercent: 10,
      parent: { id: 'auto:anthropic', name: 'Anthropic', model: 'opus' },
      candidates: [disabledCurrent, visionBelowReserve, healthyTextOnly],
    };
    const decision = await evaluateModelGroupBeforeSend(
      {
        readBinding: () => ({ selection: { type: 'route', id: autoChild.id }, pickedKey: modelGroupCandidateKey(disabledCurrent), at: NOW }),
        config: () => ({ routes: [autoChild] }),
        candidateFacts: async () => [
          { available: true, modelName: 'Opus', sourceName: 'Claude A', acceptsImage: true, windows: [week(20, 12)] },
          { available: true, modelName: 'Opus', sourceName: 'Claude B', acceptsImage: true, credits: true, windows: [week(92, 12)] },
          { available: true, modelName: 'Opus', sourceName: 'Claude C', acceptsImage: false, windows: [week(20, 12)] },
        ],
        now: () => NOW + 1_000,
      },
      'sess-disabled-auto',
      { source: 'desktop', agentKind: 'cc', providerId: 'claude-a', model: 'claude-opus-4-6', lastTurnEndedAt: NOW },
      { hasImages: true },
    );
    expect(decision).toMatchObject({
      action: 'switch',
      cause: 'source-disabled',
      target: { providerId: 'claude-c', model: 'claude-opus-4-6' },
    });

    const blockedDisabled = await evaluateModelGroupBeforeSend(
      {
        readBinding: () => ({ selection: { type: 'route', id: autoChild.id }, pickedKey: modelGroupCandidateKey(disabledCurrent), at: NOW }),
        config: () => ({ routes: [autoChild] }),
        candidateFacts: async () => [
          { available: true, modelName: 'Opus', sourceName: 'Claude A', acceptsImage: true, windows: [week(92, 12)] },
          { available: true, modelName: 'Opus', sourceName: 'Claude B', acceptsImage: true, windows: [week(95, 12)] },
          { available: true, modelName: 'Opus', sourceName: 'Claude C', acceptsImage: false, windows: [week(91, 12)] },
        ],
        now: () => NOW + 1_000,
      },
      'sess-disabled-auto-blocked',
      { source: 'desktop', agentKind: 'cc', providerId: 'claude-a', model: 'claude-opus-4-6', lastTurnEndedAt: NOW },
      {},
    );
    expect(blockedDisabled).toEqual({
      action: 'block',
      reason: 'below-reserve',
      groupName: 'Anthropic',
      reasons: ['off', 'belowReserve'],
    });
  });

  it('respects route reservePercent in modelGroupCandidateHasQuota and image fallback filtering', () => {
    const reservedRoute: ModelGroupRoute = {
      id: 'r-reserve-vision',
      name: 'Reserved Vision',
      strategy: 'order',
      reservePercent: 10,
      candidates: [
        { agentKind: 'cc', providerId: 'claude-vision', model: 'claude-opus-4-6' },
        { agentKind: 'cc', providerId: 'claude-text', model: 'claude-sonnet-4-6' },
      ],
    };
    const belowReserveVisionFact = makeFact([week(92, 12)], { acceptsImage: true });
    const healthyNonVisionFact = makeFact([week(20, 12)], { acceptsImage: false });

    expect(modelGroupCandidateHasQuota(reservedRoute.candidates[0]!, belowReserveVisionFact, NOW, reservedRoute)).toBe(false);
    expect(modelGroupCandidateHasQuota(reservedRoute.candidates[1]!, healthyNonVisionFact, NOW, reservedRoute)).toBe(true);

    const picked = pickModelGroupCandidate(reservedRoute, [belowReserveVisionFact, healthyNonVisionFact], {
      now: NOW,
      needsImage: true,
    });
    expect(picked.index).toBe(1);
    expect(picked.image).toBe('fallback');
    expect(picked.trace[0]).toMatchObject({ state: 'skipped', why: 'belowReserve', reservePercent: 10 });
  });
});
