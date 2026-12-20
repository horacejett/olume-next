import { describe, expect, it } from 'vitest';
import {
  modelGroupAutoSwitchFor, modelGroupAutoSwitchOn, modelGroupsConfigForRemote, normalizeModelGroupsConfig,
  type ModelGroupRoute, type ModelGroupsConfig, type ModelGroupTraceQuota,
} from '../../../shared/modelGroups.js';
import { pickModelGroupCandidate, type ModelGroupCandidateFacts } from '../pick.js';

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
