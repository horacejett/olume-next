// OLUME 修改自 Cindy v0.1.192 agent/startupResumeCore.test.ts（Apache-2.0）。
// 沿用原恢复调度与计时器，以隔离的候选集代替依赖登录的桌面数据库。
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import test, { type TestContext } from 'node:test';
import {
  createStartupResumeCore, STARTUP_RESUME_SUMMARY_WAIT_MS,
  type StartupResumeCandidate, type StartupResumeDispatcher, type StartupResumeOutcome, type StartupResumeReceipt,
} from './agent/startupResumeCore.js';

interface Fixture {
  current: object;
  rows: Map<string, StartupResumeCandidate>;
}

async function fixture(t: TestContext) {
  const root: Fixture = { current: {}, rows: new Map() };
  t.after(() => { root.rows.clear(); });
  return {
    root,
    async open(_owner: string) {
      root.current = {};
      return root;
    },
  };
}

function seed(root: Fixture, sessionId: string, interruptedAt: number) {
  root.rows.set(sessionId, { sessionId, interruptedAt, activity: null });
}

function mainCandidates(root: Fixture) {
  return Array.from(root.rows.values());
}

async function drain() {
  for (let round = 0; round < 5; round += 1) await new Promise<void>(resolve => setImmediate(resolve));
}

function settledBeforeDrain<T>(result: Promise<T>): Promise<T> {
  return Promise.race([result, drain().then(() => assert.fail('expected startup recovery to settle'))]);
}

function manualTimers() {
  const due = new Set<{ fn: () => void; delayMs: number }>();
  return {
    setTimer: (fn: () => void, delayMs: number) => {
      const handle = { fn, delayMs };
      due.add(handle);
      return handle;
    },
    clearTimer: (handle: unknown) => { due.delete(handle as { fn: () => void; delayMs: number }); },
    flushStagger() {
      for (const handle of [...due]) {
        if (handle.delayMs >= 60_000 || handle.delayMs === STARTUP_RESUME_SUMMARY_WAIT_MS) continue;
        due.delete(handle);
        handle.fn();
      }
    },
    pending(delayMs: number) {
      return [...due].filter(handle => handle.delayMs === delayMs).length;
    },
    flushSummaryBudget() {
      for (const handle of [...due]) {
        if (handle.delayMs !== STARTUP_RESUME_SUMMARY_WAIT_MS) continue;
        due.delete(handle);
        handle.fn();
      }
    },
    flushDecisionTimeout() {
      for (const handle of [...due]) {
        if (handle.delayMs !== 60_000) continue;
        due.delete(handle);
        handle.fn();
      }
    },
    flushDispatchTimeouts() {
      for (const handle of [...due]) {
        if (handle.delayMs < 120_000) continue;
        due.delete(handle);
        handle.fn();
      }
    },
  };
}

function testDispatcher(store: Map<string, StartupResumeReceipt>) {
  const calls = { receipt: 0, probe: 0, resume: [] as string[], park: [] as string[], models: 0, released: [] as string[] };
  const control = {
    online: true,
    unreadable: new Set<string>(),
    released: true,
    abandons: new Map<string, () => void>(),
    abandonBeforeAcceptance: new Set<string>(),
    ineligible: new Set<string>(),
    goalOwns: async (_sessionId: string) => false,
    onReceipt: (_sessionId: string) => {},
    receiptGates: new Map<string, { reached: PromiseWithResolvers<void>; release: Promise<void> }>(),
    outcomes: new Map<string, StartupResumeOutcome | 'lost-reply'>(),
    probeGate: null as Promise<void> | null,
    resumeGate: null as { entered: PromiseWithResolvers<void>; release: Promise<void> } | null,
  };
  const settle = (sessionId: string, itemId: string, kind: StartupResumeReceipt['kind'], isCurrent: () => boolean) => {
    if (!isCurrent()) return 'superseded' as const;
    const outcome = control.outcomes.get(sessionId) ?? 'accepted';
    if (outcome === 'rejected' || outcome === 'superseded') return outcome;
    if (store.get(sessionId)?.id !== itemId) {
      store.set(sessionId, { kind, id: itemId });
      if (kind === 'queued') calls.models += 1;
    }
    if (outcome === 'lost-reply') throw new Error('reply lost after commit');
    return 'accepted' as const;
  };
  const dispatcher: StartupResumeDispatcher = {
    async receipt(sessionId) {
      calls.receipt += 1;
      if (control.unreadable.has(sessionId)) throw new Error('receipt store unavailable');
      const gate = control.receiptGates.get(sessionId);
      if (gate) {
        gate.reached.resolve();
        await gate.release;
      }
      control.onReceipt(sessionId);
      return store.get(sessionId) ?? null;
    },
    async isEligible(sessionId) { return !control.ineligible.has(sessionId) && !(await control.goalOwns(sessionId)); },
    async isStopped() { return false; },
    async probeConnectivity() {
      calls.probe += 1;
      await control.probeGate;
      return control.online;
    },
    async resume(sessionId, itemId, isCurrent, onAbandoned) {
      calls.resume.push(`${sessionId}:${itemId}`);
      if (onAbandoned) control.abandons.set(sessionId, onAbandoned);
      if (control.abandonBeforeAcceptance.has(sessionId)) {
        onAbandoned?.();
        return 'accepted';
      }
      const gate = control.resumeGate;
      if (gate) {
        control.resumeGate = null;
        gate.entered.resolve();
        await gate.release;
      }
      return settle(sessionId, itemId, 'queued', isCurrent);
    },
    async park(sessionId, itemId, isCurrent) {
      calls.park.push(`${sessionId}:${itemId}`);
      return settle(sessionId, itemId, 'waiting', isCurrent);
    },
    async releaseRestored(sessionId) {
      calls.released.push(sessionId);
      return control.released ? 'released' : 'refused';
    },
  };
  return { dispatcher, calls, control };
}

function harness(root: Fixture, store: Map<string, StartupResumeReceipt>) {
  const state = {
    scope: 'owner-a:1', held: false, holdGeneration: 0, declared: true, enabled: true,
    runtimeReady: true,
    companionShadow: (): ((botId: string) => boolean) | null => null,
    waitForCompanionShadow: async (): Promise<((botId: string) => boolean) | null> => null,
    heldSeen: Promise.withResolvers<void>(),
    interruptionGates: new Map<string, { reached: PromiseWithResolvers<void>; release: Promise<void> }>(),
    failDispatchTimer: false,
    unreadableInterruption: new Set<string>(), publishFaults: new Set<string>(),
  };
  const timers = manualTimers();
  const patches: Array<{ sessionId: string; patch: Record<string, unknown> }> = [];
  const logs: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const { dispatcher, calls, control } = testDispatcher(store);
  const create = () => {
    const ports = {
      db: () => root.current,
      isEnabled: () => state.enabled,
      listCandidates: async () => mainCandidates(root),
      listStartupCandidates: async (group: 'ordinary' | 'companion') => group === 'ordinary' ? mainCandidates(root) : [],
      readInterruption: async (id: string) => root.rows.get(id)?.interruptedAt ?? null,
      isHeld: () => {
        if (state.held) state.heldSeen.resolve();
        return state.held;
      },
      holdGeneration: () => state.holdGeneration,
      isDeclared: () => state.declared,
      canStart: () => state.runtimeReady,
      publishPatch(sessionId: string, patch: Record<string, unknown>) {
        if (state.publishFaults.has(sessionId)) throw new Error('session patch publish failed');
        patches.push({ sessionId, patch });
      },
      log(message: string, fields?: Record<string, unknown>) { logs.push({ message, fields }); },
    };
    return createStartupResumeCore({
      ...ports,
      readInterruption: async (sessionId) => {
        if (state.unreadableInterruption.has(sessionId)) throw new Error('interruption row unreadable');
        const gate = state.interruptionGates.get(sessionId);
        if (gate) {
          state.interruptionGates.delete(sessionId);
          gate.reached.resolve();
          await gate.release;
        }
        return ports.readInterruption(sessionId);
      },
      dispatcher,
      scope: () => state.scope,
      setTimer: (fn, delayMs) => {
        if (state.failDispatchTimer && delayMs === 120_000) throw new Error('timer registration failed');
        return timers.setTimer(fn, delayMs);
      },
      clearTimer: timers.clearTimer,
    });
  };
  return { state, timers, patches, logs, calls, control, create };
}
test('a hold during an online dispatch retries the same item after release', async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'held-task', 1_000);
  const h = harness(root, new Map());
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  h.control.resumeGate = { entered, release: release.promise };
  const core = h.create();
  core.start();
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  h.timers.flushStagger();
  await entered.promise;
  h.state.held = true;
  h.state.holdGeneration += 1;
  release.resolve();
  await h.state.heldSeen.promise;

  assert.equal(h.calls.resume.length, 1);
  assert.deepEqual(await core.candidates(), []);
  h.state.held = false;
  core.resumeAfterHold();
  await core.settled();

  const itemId = core.receiptId('held-task');
  assert.deepEqual(h.calls.resume, [`held-task:${itemId}`, `held-task:${itemId}`]);
  assert.equal(h.calls.models, 1);
  assert.deepEqual(await core.candidates(), []);
});

test('an unknown dispatch receipt stays covered and pending until the restart reconciles it', async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'lost-reply-task', 1_000);
  const store = new Map<string, StartupResumeReceipt>();
  const h = harness(root, store);
  h.control.outcomes.set('lost-reply-task', 'lost-reply');
  const first = h.create();
  first.start();
  await first.summary();
  h.timers.flushStagger();
  await first.settled();

  assert.deepEqual(await first.candidates(), []);
  assert.equal(first.isAutoContinuePending('lost-reply-task', 1_000), true);
  first.cancel();
  seed(await open('owner-a'), 'later-task', 3_000);
  const restarted = h.create();
  restarted.start();

  assert.deepEqual(await restarted.summary(), { mode: 'resumed', count: 2 });
  assert.equal(restarted.receiptId('lost-reply-task'), store.get('lost-reply-task')?.id);
  assert.equal(restarted.isAutoContinuePending('lost-reply-task', 1_000), true);
  assert.deepEqual(await restarted.candidates(), []);
  assert.equal(h.calls.resume.length, 1);
  assert.equal(h.calls.models, 1);
});

test('a database replaced under the same owner scope retires the batch until a new start reconciles it', async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'swapped-task', 1_000);
  const h = harness(root, new Map());
  const core = h.create();
  core.start();
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  h.timers.flushStagger();
  await core.settled();
  const itemId = core.receiptId('swapped-task');
  assert.notEqual(itemId, null);
  assert.deepEqual(await core.candidates(), []);

  await open('owner-a');
  assert.equal(core.receiptId('swapped-task'), null);
  assert.deepEqual(await core.candidates(), mainCandidates(root));
  const waiting = core.summary();
  core.resumeAfterHold();
  assert.deepEqual(await waiting, { mode: 'resumed', count: 1 });
  assert.equal(core.receiptId('swapped-task'), itemId);
  assert.equal(core.isAutoContinuePending('swapped-task', 1_000), true);
  assert.deepEqual(await core.candidates(), []);
  assert.equal(h.calls.models, 1);
});

test('a queued receipt on restart releases the paused continuation, and a refused release still covers it', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'released-task', 1_000);
  seed(client, 'stale-input-task', 2_000);
  const store = new Map<string, StartupResumeReceipt>([
    ['released-task', { kind: 'queued', id: 'queued-1' }],
    ['stale-input-task', { kind: 'queued', id: 'queued-2' }],
  ]);
  const h = harness(root, store);
  const releases: Record<string, boolean> = { 'released-task': true, 'stale-input-task': false };
  const core = h.create();
  h.control.onReceipt = sessionId => { h.control.released = releases[sessionId]!; };
  core.start();

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  h.timers.flushStagger();
  await core.settled();
  assert.deepEqual(h.calls.released, ['released-task', 'stale-input-task']);
  assert.equal(core.receiptId('stale-input-task'), 'queued-2');
  assert.deepEqual(await core.candidates(), []);
  assert.deepEqual(h.calls.resume, []);
});

test('a started batch with a pending probe answers none when the summary budget expires', { timeout: 10_000 }, async t => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'task', 1_000);
  const h = harness(root, new Map());
  const probe = Promise.withResolvers<void>();
  h.control.probeGate = probe.promise;
  const core = h.create();
  core.start();
  try {
    await drain();
    assert.equal(h.calls.probe, 1);
    const waiting = core.summary();
    h.timers.flushSummaryBudget();
    assert.deepEqual(await settledBeforeDrain(waiting), { mode: 'none', count: 0 });
  } finally {
    probe.resolve();
    core.cancel();
  }
});

test('a continuation the scheduler took but could not queue returns to the manual list without changing the summary', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'abandoned-task', 1_000);
  seed(client, 'sent-task', 2_000);
  const h = harness(root, new Map());
  const core = h.create();
  core.start();
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  h.timers.flushStagger();
  await core.settled();
  assert.deepEqual(await core.candidates(), []);
  assert.equal(core.isAutoContinuePending('abandoned-task', 1_000), true);

  h.control.abandons.get('abandoned-task')!();
  assert.deepEqual((await core.candidates()).map(row => row.sessionId), ['abandoned-task']);
  assert.equal(core.receiptId('abandoned-task'), null);
  await patchArrives(h.patches, 'abandoned-task', { interruptedTurnStartedAt: 1_000, autoContinuePending: false });
  assert.equal(core.isAutoContinuePending('sent-task', 2_000), true);
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });

  core.cancel();
  h.control.abandons.get('sent-task')!();
  assert.deepEqual(h.patches.map(event => event.sessionId), ['abandoned-task']);
});

test('a scheduler abandonment before the acceptance reply does not hide the interrupted task', async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'deferred-task', 1_000);
  const h = harness(root, new Map());
  h.control.abandonBeforeAcceptance.add('deferred-task');
  const core = h.create();
  core.start();
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  h.timers.flushStagger();
  await core.settled();
  assert.equal(core.receiptId('deferred-task'), null);
  assert.deepEqual((await core.candidates()).map(row => row.sessionId), ['deferred-task']);
  await patchArrives(h.patches, 'deferred-task', { interruptedTurnStartedAt: 1_000, autoContinuePending: false });
});

async function patchArrives(patches: Array<{ sessionId: string; patch: Record<string, unknown> }>, sessionId: string, patch: Record<string, unknown>) {
  const deadline = Date.now() + 2_000;
  while (!patches.some(event => event.sessionId === sessionId && isDeepStrictEqual(event.patch, patch))) {
    if (Date.now() > deadline) assert.fail(`missing session patch for ${sessionId}: ${JSON.stringify(patch)}`);
    await new Promise<void>(resolve => setTimeout(resolve, 5));
  }
}

// Copyright 2026 XD Inc. Apache-2.0. v0.1.198 原测通过 isEnabled 端口控制开关，实际读写见 CLI 测试。
test('with the resume switch off a test dispatcher is never consulted', { timeout: 10_000 }, async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'task', 1_000);
  const h = harness(root, new Map());
  h.state.enabled = false;
  const core = h.create();
  core.start();
  assert.deepEqual(await settledBeforeDrain(core.summary()), { mode: 'disabled', count: 0 });
  assert.deepEqual(await core.candidates(), mainCandidates(root));
  h.timers.flushStagger();
  await core.settled();

  assert.deepEqual(h.calls, { receipt: 0, probe: 0, resume: [], park: [], models: 0, released: [] });
  assert.deepEqual(h.patches, []);
});

test('any disabled answer latches the owner scope against a later batch', { timeout: 10_000 }, async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'task', 1_000);
  const undeclared = harness(root, new Map());
  undeclared.state.declared = false;
  const first = undeclared.create();
  assert.deepEqual(await settledBeforeDrain(first.summary()), { mode: 'disabled', count: 0 });
  undeclared.state.declared = true;
  first.start();
  await settledBeforeDrain(first.settled());
  assert.deepEqual(await settledBeforeDrain(first.summary()), { mode: 'disabled', count: 0 });
  assert.equal(undeclared.calls.receipt, 0);

  const switchedOff = harness(root, new Map());
  switchedOff.state.enabled = false;
  const second = switchedOff.create();
  assert.deepEqual(await settledBeforeDrain(second.summary()), { mode: 'disabled', count: 0 });
  switchedOff.state.enabled = true;
  second.start();
  await settledBeforeDrain(second.settled());
  assert.deepEqual(await settledBeforeDrain(second.summary()), { mode: 'disabled', count: 0 });
  assert.equal(switchedOff.calls.receipt, 0);
  assert.deepEqual(switchedOff.patches, []);
});

test('turning the switch off mid-batch keeps the batch result for the summary and the manual candidates', { timeout: 10_000 }, async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'task', 1_000);
  const h = harness(root, new Map());
  const core = h.create();
  core.start();
  assert.deepEqual(await settledBeforeDrain(core.summary()), { mode: 'resumed', count: 1 });
  h.timers.flushStagger();
  await core.settled();
  h.state.enabled = false;

  assert.deepEqual(await settledBeforeDrain(core.summary()), { mode: 'resumed', count: 1 });
  assert.deepEqual(await core.candidates(), []);
  assert.equal(h.calls.resume.length, 1);
});
