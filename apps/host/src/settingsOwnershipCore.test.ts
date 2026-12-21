// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.198 device-link/settingsOwnershipCore.test.ts。
import assert from 'node:assert/strict';
import test from 'node:test';

import { createSettingsOwnership } from './device-link/settingsOwnershipCore.ts';

const DESKTOP = 4242;

function owned(options: { gone?: boolean; rereadFails?: boolean } = {}) {
  const world = { gone: options.gone ?? false, rereadFails: options.rereadFails ?? false, rereads: 0 };
  const ownership = createSettingsOwnership({
    reread() {
      world.rereads++;
      if (world.rereadFails) throw new Error('synthetic unreadable settings');
    },
    desktopGone: witness => {
      assert.equal(witness.pid, DESKTOP);
      return world.gone;
    },
  });
  return { world, ownership };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { opened, open };
}

test('without an observation Host keeps writing exactly as before', async () => {
  const { ownership } = owned();
  assert.equal(ownership.state(), 'host');
  assert.equal(await ownership.hostWrite(async assertWritable => { assertWritable(); return 'written'; }), 'written');
  ownership.assertHostWritable();
  assert.equal(ownership.state(), 'host');
});

test('a handover refuses new Host writes, aborts in-flight ones at their commit point and confirms only after they drain', async () => {
  const { ownership } = owned();
  let writes = 0;
  const slow = gate();
  const inFlight = ownership.hostWrite(async check => { await slow.opened; check(); writes++; });
  const handover = ownership.begin({ pid: DESKTOP });
  assert.equal(ownership.state(), 'handing-over');
  await assert.rejects(ownership.hostWrite(async () => 'late'), /PRECONDITION_FAILED/);
  assert.throws(() => handover.confirm(), /PRECONDITION_FAILED/);
  let drained = false;
  void handover.drained.then(() => { drained = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  slow.open();
  await assert.rejects(inFlight, /PRECONDITION_FAILED/);
  await handover.drained;
  assert.equal(writes, 0);
  handover.confirm();
  assert.equal(ownership.state(), 'desktop');
  await assert.rejects(ownership.hostWrite(async () => 'late'), /PRECONDITION_FAILED/);
  assert.equal(writes, 0);
});

test('a Host write that cannot be fenced inside finishes before the handover is confirmed and never after', async () => {
  const { ownership } = owned();
  const slow = gate();
  const order: string[] = [];
  const write = ownership.hostWrite(async () => {
    await slow.opened;
    order.push('host-write');
  });
  const handover = ownership.begin({ pid: DESKTOP });
  const confirmed = handover.drained.then(() => {
    handover.confirm();
    order.push('confirmed');
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, []);
  slow.open();
  await write;
  await confirmed;
  assert.deepEqual(order, ['host-write', 'confirmed']);
});

test('an abnormal end keeps Host refused while the Desktop writer may live and recovers once it is gone', async () => {
  const { world, ownership } = owned();
  const handover = ownership.begin({ pid: DESKTOP });
  await handover.drained;
  handover.confirm();
  handover.release('abnormal');
  assert.equal(ownership.state(), 'fenced');
  assert.throws(() => ownership.assertHostWritable(), /PRECONDITION_FAILED/);
  await assert.rejects(ownership.hostWrite(async () => 'late'), /PRECONDITION_FAILED/);
  ownership.handback({ pid: DESKTOP + 1 });
  assert.equal(ownership.state(), 'fenced');
  assert.equal(world.rereads, 0);
  world.gone = true;
  assert.equal(ownership.state(), 'host');
  assert.equal(world.rereads, 1);
  ownership.assertHostWritable();
});

test('an explicit handback from the same Desktop restores Host writes after a fenced end', async () => {
  const { world, ownership } = owned();
  const handover = ownership.begin({ pid: DESKTOP });
  await handover.drained;
  handover.confirm();
  handover.release('abnormal');
  ownership.handback({ pid: DESKTOP });
  assert.equal(ownership.state(), 'host');
  assert.equal(world.rereads, 1);
});

test('a normal end rereads the Desktop file before Host may write and stays refused until the reread succeeds', async () => {
  const { world, ownership } = owned({ rereadFails: true });
  const handover = ownership.begin({ pid: DESKTOP });
  await handover.drained;
  handover.confirm();
  handover.release('normal');
  assert.equal(ownership.state(), 'fenced');
  assert.throws(() => ownership.assertHostWritable(), /PRECONDITION_FAILED/);
  world.rereadFails = false;
  assert.equal(ownership.state(), 'host');
  assert.ok(world.rereads >= 2);
});

test('competing handovers: a second begin waits for the first, a stale release cannot touch the newer one', async () => {
  const { ownership } = owned();
  const first = ownership.begin({ pid: DESKTOP });
  assert.throws(() => ownership.begin({ pid: DESKTOP }), /PRECONDITION_FAILED/);
  await first.drained;
  first.confirm();
  first.release('abnormal');
  const second = ownership.begin({ pid: DESKTOP });
  await second.drained;
  first.release('normal');
  assert.equal(ownership.state(), 'handing-over');
  assert.throws(() => first.confirm(), /PRECONDITION_FAILED/);
  second.confirm();
  assert.equal(ownership.state(), 'desktop');
  assert.throws(() => ownership.begin({ pid: 1 }), /PRECONDITION_FAILED/);
});
