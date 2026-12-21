import { Buffer } from 'node:buffer';
import { expect, it } from 'vitest';
import fc from 'fast-check';
import { RoutineEventAdmission, ROUTINE_EVENT_LIMITS as limits, addRoutineReceipt, compactRoutineReceipts } from '../routine-event-admission.js';

it('enforces global frequency and pending limits across distinct authenticated sources', () => {
  const admission = new RoutineEventAdmission();
  const releases = Array.from({ length: limits.pendingGlobal }, (_, i) => admission.acquire(`source-${i}`, 1000));
  expect(() => admission.acquire('another', 1000)).toThrow('busy');
  releases.forEach((release) => release());
  for (let i = releases.length; i < limits.global; i++) admission.acquire(`source-${i}`, 1000)();
  expect(() => admission.acquire('another', 1000)).toThrow('rate limit');
  expect(() => admission.acquire('another', 1000 + limits.windowMs)()).not.toThrow();
});

it('keeps pending accounting exact under double release and recovers from a clock step back', () => {
  const admission = new RoutineEventAdmission();
  const first = admission.acquire('a', 1000);
  first();
  first();
  const held = Array.from({ length: limits.pendingGlobal }, (_, i) => admission.acquire(`h${i}`, 1000));
  expect(() => admission.acquire('another', 1000)).toThrow('busy');
  held.forEach((release) => release());

  for (let i = 0; i < limits.global; i++) admission.acquire(`s${i % 8}-${i}`, 10_000_000)();
  expect(() => admission.acquire('b', 10_000_000)).toThrow('rate limit');
  expect(() => admission.acquire('b', 1_000)()).not.toThrow();
});

it('admits exactly what the policy model admits under arbitrary sequences', () => {
  type Op =
    | { kind: 'acquire'; source: number }
    | { kind: 'release'; handle: number }
    | { kind: 'clock'; delta: number };
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    { weight: 5, arbitrary: fc.record({ kind: fc.constant('acquire' as const), source: fc.nat(2) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('release' as const), handle: fc.nat(40) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('clock' as const), delta: fc.constantFrom(1, 30_000, limits.windowMs, -5_000, -3_600_000) }) },
  );
  fc.assert(
    fc.property(fc.array(opArb, { maxLength: 300, size: 'max' }), (ops) => {
      const admission = new RoutineEventAdmission();
      let now = 10_000_000;
      const windows = new Map<string, { start: number; count: number }>();
      let global = { start: -Infinity, count: 0 };
      const handles: Array<{ source: string; release: () => void; live: boolean }> = [];
      const ended = (start: number) => now < start || now - start >= limits.windowMs;
      for (const op of ops) {
        if (op.kind === 'clock') {
          now += op.delta;
        } else if (op.kind === 'release') {
          const handle = handles[op.handle % Math.max(1, handles.length)];
          if (!handle) continue;
          handle.release();
          handle.live = false;
        } else {
          const source = `s${op.source}`;
          for (const [id, window] of windows) if (ended(window.start)) windows.delete(id);
          if (ended(global.start)) global = { start: now, count: 0 };
          const window = windows.get(source) ?? { start: now, count: 0 };
          const live = handles.filter((h) => h.live);
          const expected = window.count >= limits.perSource || global.count >= limits.global
            ? 'rate limit'
            : live.filter((h) => h.source === source).length >= limits.pendingPerSource || live.length >= limits.pendingGlobal
              ? 'busy'
              : 'ok';
          let actual: string;
          try {
            handles.push({ source, release: admission.acquire(source, now), live: true });
            actual = 'ok';
          } catch (error) {
            actual = String(error).includes('rate limit') ? 'rate limit' : 'busy';
          }
          expect(actual).toBe(expected);
          if (expected === 'ok') {
            window.count += 1;
            global.count += 1;
            windows.set(source, window);
          }
        }
      }
    }),
    { seed: Number(process.env.INVARIANT_SEED ?? 0x4c20), numRuns: Number(process.env.INVARIANT_RUNS ?? 200) },
  );
});

it('migrates oversized legacy receipts by UTF-8 bytes, including source caps and TTL', () => {
  const now = limits.receiptTtlMs + 10000;
  const legacy: Record<string, number> = {};
  for (let source = 0; source < 12; source++) {
    for (let i = 0; i < 400; i++) legacy[JSON.stringify([`source-${source}`, `${'界'.repeat(250)}${i}`])] = now - i;
  }
  legacy[JSON.stringify(['expired', 'old'])] = now - limits.receiptTtlMs;
  const compact = compactRoutineReceipts(legacy, now);
  expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThanOrEqual(limits.receiptBytesGlobal);
  expect(compact[JSON.stringify(['expired', 'old'])]).toBeUndefined();
  for (let source = 0; source < 12; source++) {
    const own = Object.fromEntries(Object.entries(compact).filter(([key]) => JSON.parse(key)[0] === `source-${source}`));
    expect(Buffer.byteLength(JSON.stringify(own))).toBeLessThanOrEqual(limits.receiptBytesPerSource);
  }
  expect(Object.keys(compact).length).toBeLessThan(Object.keys(legacy).length);
  expect(compact[JSON.stringify(['source-0', `${'界'.repeat(250)}0`])]).toBe(now);
});

it('rejects new receipts at capacity without evicting live deduplication, then admits after expiry', () => {
  const now = 1000;
  const receipts: Record<string, number> = {};
  let i = 0;
  const key = () => JSON.stringify(['source', `${'界'.repeat(250)}${i++}`]);
  try { while (true) addRoutineReceipt(receipts, 'source', key(), now); } catch (error) {
    expect(String(error)).toContain('storage is full');
  }
  const saved = JSON.stringify(receipts);
  expect(() => addRoutineReceipt(receipts, 'source', key(), now)).toThrow('storage is full');
  expect(JSON.stringify(receipts)).toBe(saved);
  addRoutineReceipt(receipts, 'another', JSON.stringify(['another', 'independent']), now);
  addRoutineReceipt(receipts, 'source', key(), now + limits.receiptTtlMs);
  expect(Object.keys(receipts)).toHaveLength(1);
});
