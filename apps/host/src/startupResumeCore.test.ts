// OLUME 修改自 Cindy v0.1.198 agent/startupResumeCore.test.ts（Copyright 2026 XD Inc.，Apache-2.0）。
// 沿用原恢复调度与计时器，以隔离的候选集代替依赖登录的桌面数据库。
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import test, { type TestContext } from 'node:test';
import { HOST_IPC_DEFAULT_TIMEOUT_MS } from './host-ipc-registry.js';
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
    async open(owner: string) {
      root.current = { owner };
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
    goalOwns: async () => false,
    onReceipt: (() => {}) as (sessionId: string) => void,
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
    async isEligible(sessionId) { return !control.ineligible.has(sessionId) && !(await control.goalOwns()); },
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

// v198 启动声明和回执恢复。已有用例只验证正常确认和持有，未覆盖超时、读取失败与旧批次迟到。
// unit 通过公开 core 接口和手动计时器验证同一任务的手动候选、回执和未决标记，不依赖桌面账号。
test('an unreadable receipt is counted, marked and hidden, and a recheck that still fails keeps it hidden without dispatching', async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'unreadable-task', 1_000);
  const store = new Map<string, StartupResumeReceipt>([['unreadable-task', { kind: 'queued', id: 'queued-1' }]]);
  const h = harness(root, store);
  h.control.unreadable.add('unreadable-task');
  const core = h.create();
  core.start();

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  h.timers.flushStagger();
  await core.settled();
  assert.deepEqual(await core.candidates(), []);
  assert.equal(core.isAutoContinuePending('unreadable-task', 1_000), true);
  assert.equal(core.receiptId('unreadable-task'), null);
  h.timers.flushDispatchTimeouts();
  await drain();
  assert.deepEqual(await core.candidates(), []);
  assert.ok(h.logs.some(entry => entry.message === 'startup resume receipt still unknown'
    && entry.fields?.sessionId === 'unreadable-task' && entry.fields?.failures === 2));
  assert.deepEqual(h.calls.resume, []);
  assert.deepEqual(h.calls.released, []);
  core.cancel();
  h.control.unreadable.clear();
  await open('owner-a');
  const restarted = h.create();
  restarted.start();

  assert.deepEqual(await restarted.summary(), { mode: 'resumed', count: 1 });
  assert.equal(restarted.receiptId('unreadable-task'), 'queued-1');
  assert.equal(restarted.isAutoContinuePending('unreadable-task', 1_000), true);
  assert.deepEqual(await restarted.candidates(), []);
  assert.deepEqual(h.calls.resume, []);
  assert.deepEqual(h.calls.released, ['unreadable-task']);
  assert.equal(h.calls.models, 0);
});

test('a recheck that finds no continuation returns the task to the manual list, and one that finds it covers and releases it', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'empty-task', 1_000);
  seed(client, 'queued-task', 2_000);
  const store = new Map<string, StartupResumeReceipt>([['queued-task', { kind: 'queued', id: 'queued-2' }]]);
  const h = harness(root, store);
  h.control.unreadable.add('empty-task');
  h.control.unreadable.add('queued-task');
  const core = h.create();
  core.start();
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  h.timers.flushStagger();
  await core.settled();
  assert.deepEqual(await core.candidates(), []);

  h.control.unreadable.clear();
  h.timers.flushDispatchTimeouts();
  await drain();
  assert.deepEqual((await core.candidates()).map(row => row.sessionId), ['empty-task']);
  assert.equal(core.receiptId('queued-task'), 'queued-2');
  assert.deepEqual(h.calls.released, ['queued-task']);
  assert.deepEqual(h.calls.resume, []);
  assert.deepEqual(h.calls.park, []);
});

test('a declared Host answers the summary from the batch once it starts, within the budget and never as disabled', { timeout: 10_000 }, async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'task', 1_000);
  const h = harness(root, new Map());
  h.state.waitForCompanionShadow = () => assert.fail('desktop-only recovery must not wait for companion authority');
  const core = h.create();
  const early = core.summary();
  await drain();
  assert.equal(h.timers.pending(STARTUP_RESUME_SUMMARY_WAIT_MS), 1);
  assert.ok(STARTUP_RESUME_SUMMARY_WAIT_MS < HOST_IPC_DEFAULT_TIMEOUT_MS);
  core.start();
  assert.deepEqual(await settledBeforeDrain(early), { mode: 'resumed', count: 1 });

  const late = harness(root, new Map());
  const idle = late.create();
  const waiting = idle.summary();
  await drain();
  late.timers.flushSummaryBudget();
  assert.deepEqual(await settledBeforeDrain(waiting), { mode: 'none', count: 0 });
  idle.start();
  assert.deepEqual(await settledBeforeDrain(idle.summary()), { mode: 'resumed', count: 1 });
});

test('a restored continuation whose interruption ends before its marker is read leaves no lasting pending marker', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'cleared-task', 1_000);
  seed(client, 'kept-task', 2_000);
  const store = new Map<string, StartupResumeReceipt>([
    ['cleared-task', { kind: 'queued', id: 'queued-cleared' }],
    ['kept-task', { kind: 'queued', id: 'queued-kept' }],
  ]);
  const h = harness(root, store);
  h.control.onReceipt = (sessionId) => {
    if (sessionId === 'cleared-task') client.rows.delete(sessionId);
  };
  const core = h.create();
  core.start();

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  assert.equal(core.receiptId('cleared-task'), 'queued-cleared');
  assert.equal(core.isAutoContinuePending('cleared-task', 5_000), false);
  assert.equal(core.isAutoContinuePending('kept-task', 2_000), true);
  h.timers.flushDispatchTimeouts();
  await patchArrives(h.patches, 'kept-task', { interruptedTurnStartedAt: 2_000, autoContinuePending: false });
  assert.equal(core.isAutoContinuePending('kept-task', 2_000), false);
  assert.deepEqual(h.patches, [{ sessionId: 'kept-task', patch: { interruptedTurnStartedAt: 2_000, autoContinuePending: false } }]);
  assert.deepEqual(h.calls.resume, []);
});

test('an unreadable interruption on one restored continuation leaves the others and the manual candidates intact', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'unreadable-marker-task', 1_000);
  seed(client, 'restored-task', 2_000);
  seed(client, 'manual-task', 3_000);
  const store = new Map<string, StartupResumeReceipt>([
    ['unreadable-marker-task', { kind: 'queued', id: 'queued-unreadable' }],
    ['restored-task', { kind: 'queued', id: 'queued-restored' }],
  ]);
  const h = harness(root, store);
  h.state.unreadableInterruption.add('unreadable-marker-task');
  h.control.ineligible.add('manual-task');
  const core = h.create();
  core.start();

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  assert.deepEqual(await core.candidates(), mainCandidates(root).filter(row => row.sessionId === 'manual-task'));
  assert.equal(core.receiptId('unreadable-marker-task'), 'queued-unreadable');
  assert.equal(core.isAutoContinuePending('unreadable-marker-task', 1_000), false);
  assert.equal(core.isAutoContinuePending('restored-task', 2_000), true);
  h.timers.flushStagger();
  await core.settled();
  assert.deepEqual(h.calls.resume, []);
});

test('a failed session patch while restored markers settle still ends the decision', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'restored-task', 2_000);
  seed(client, 'manual-task', 3_000);
  const h = harness(root, new Map([['restored-task', { kind: 'queued', id: 'queued-restored' }]]));
  h.state.publishFaults.add('manual-task');
  h.control.ineligible.add('manual-task');
  const core = h.create();
  core.start();
  assert.equal(core.isAutoContinuePending('manual-task', 3_000), true);

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  assert.deepEqual(await core.candidates(), mainCandidates(root).filter(row => row.sessionId === 'manual-task'));
  assert.equal(core.isAutoContinuePending('manual-task', 3_000), false);
  assert.equal(core.isAutoContinuePending('restored-task', 2_000), true);
  h.timers.flushDispatchTimeouts();
  await patchArrives(h.patches, 'restored-task', { interruptedTurnStartedAt: 2_000, autoContinuePending: false });
  assert.equal(core.isAutoContinuePending('restored-task', 2_000), false);
});

test('a restored interruption that ends after the decision times out is not marked pending again', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'cleared-task', 2_000);
  seed(client, 'slow-task', 1_000);
  const h = harness(root, new Map<string, StartupResumeReceipt>([
    ['cleared-task', { kind: 'queued', id: 'queued-cleared' }],
    ['slow-task', { kind: 'queued', id: 'queued-slow' }],
  ]));
  const slow = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  h.control.receiptGates.set('slow-task', { reached: slow.reached, release: slow.release.promise });
  const core = h.create();
  core.start();
  assert.equal(core.isAutoContinuePending('cleared-task', 2_000), true);
  await slow.reached.promise;
  h.timers.flushDecisionTimeout();
  assert.equal(core.isAutoContinuePending('cleared-task', 2_000), false);
  client.rows.delete('cleared-task');
  slow.release.resolve();

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  assert.equal(core.isAutoContinuePending('cleared-task', 5_000), false);
  assert.equal(core.isAutoContinuePending('slow-task', 1_000), true);
  h.timers.flushDispatchTimeouts();
  await drain();
  assert.equal(core.isAutoContinuePending('slow-task', 1_000), false);
  assert.deepEqual(h.patches.filter(event => event.sessionId === 'cleared-task').map(event => event.patch), [
    { interruptedTurnStartedAt: 2_000, autoContinuePending: false },
  ]);
  assert.deepEqual(h.patches.filter(event => event.sessionId === 'slow-task').map(event => event.patch), [
    { interruptedTurnStartedAt: null, autoContinuePending: true },
    { interruptedTurnStartedAt: 1_000, autoContinuePending: false },
  ]);
  assert.deepEqual(h.calls.resume, []);
});

test('a failed clearing patch for an observed restored interruption is logged instead of escaping', async (t) => {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => { rejections.push(reason); };
  process.on('unhandledRejection', onRejection);
  t.after(() => { process.off('unhandledRejection', onRejection); });
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'cleared-task', 2_000);
  seed(client, 'restored-task', 1_000);
  const h = harness(root, new Map<string, StartupResumeReceipt>([
    ['cleared-task', { kind: 'queued', id: 'queued-cleared' }],
    ['restored-task', { kind: 'queued', id: 'queued-restored' }],
  ]));
  h.control.onReceipt = (sessionId) => {
    if (sessionId === 'cleared-task') client.rows.delete(sessionId);
  };
  h.state.publishFaults.add('cleared-task');
  const core = h.create();
  core.start();
  assert.equal(core.isAutoContinuePending('cleared-task', 2_000), true);

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 2 });
  await drain();
  assert.deepEqual(rejections, []);
  assert.equal(core.isAutoContinuePending('cleared-task', 5_000), false);
  assert.equal(core.isAutoContinuePending('restored-task', 1_000), true);
  assert.deepEqual(await core.candidates(), []);
  h.timers.flushDispatchTimeouts();
  await drain();
  assert.equal(core.isAutoContinuePending('restored-task', 1_000), false);
  assert.deepEqual(h.patches.filter(event => event.sessionId === 'restored-task').at(-1)?.patch, { interruptedTurnStartedAt: 1_000, autoContinuePending: false });
  assert.deepEqual(rejections, []);
  assert.deepEqual(h.calls.resume, []);
});

test('a superseded restore that finishes reading late leaves the new batch marker for the same task alone', async (t) => {
  const { root, open } = await fixture(t);
  seed(await open('owner-a'), 'same-task', 1_000);
  const store = new Map<string, StartupResumeReceipt>([['same-task', { kind: 'queued', id: 'queued-old' }]]);
  const h = harness(root, store);
  const stale = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  h.state.interruptionGates.set('same-task', { reached: stale.reached, release: stale.release.promise });
  const core = h.create();
  core.start();
  const staleSummary = core.summary();
  await stale.reached.promise;

  const swapped = await open('owner-a');
  seed(swapped, 'same-task', 2_000);
  store.set('same-task', { kind: 'queued', id: 'queued-new' });
  core.resumeAfterHold();
  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  assert.equal(core.receiptId('same-task'), 'queued-new');
  assert.equal(core.isAutoContinuePending('same-task', 2_000), true);
  assert.equal(h.timers.pending(120_000), 1);
  const patchesBefore = h.patches.length;

  stale.release.resolve();
  await staleSummary;
  await drain();
  assert.equal(core.receiptId('same-task'), 'queued-new');
  assert.equal(core.isAutoContinuePending('same-task', 2_000), true);
  assert.equal(h.timers.pending(120_000), 1);
  assert.equal(h.patches.length, patchesBefore);
  assert.deepEqual(h.calls.resume, []);
});

test('an unexpected failure while settling restored markers still returns the summary and the manual candidates', async (t) => {
  const { root, open } = await fixture(t);
  const client = await open('owner-a');
  seed(client, 'restored-task', 2_000);
  seed(client, 'manual-task', 3_000);
  const h = harness(root, new Map([['restored-task', { kind: 'queued', id: 'queued-restored' }]]));
  h.control.ineligible.add('manual-task');
  h.state.failDispatchTimer = true;
  const core = h.create();
  core.start();

  assert.deepEqual(await core.summary(), { mode: 'resumed', count: 1 });
  assert.deepEqual(await core.candidates(), mainCandidates(root).filter(row => row.sessionId === 'manual-task'));
  assert.equal(core.receiptId('restored-task'), 'queued-restored');
  assert.deepEqual(h.calls.resume, []);
});
