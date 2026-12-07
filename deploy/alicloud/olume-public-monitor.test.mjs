import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { advanceMonitor, sampleMonitor } from './olume-public-monitor.mjs';

const healthy = { ok: true, results: [{ id: 'account_health', code: 'ok' }] };
const unhealthy = { ok: false, results: [{ id: 'account_health', code: 'request_failed' }] };

test('opens and recovers once after consecutive failures and successes', () => {
  let state;
  for (const [index, [result, event, incidentOpen]] of [
    [unhealthy, 'unchanged', false],
    [healthy, 'unchanged', false],
    [unhealthy, 'unchanged', false],
    [unhealthy, 'incident_opened', true],
    [unhealthy, 'unchanged', true],
    [healthy, 'unchanged', true],
    [healthy, 'incident_recovered', false],
    [healthy, 'unchanged', false],
  ].entries()) {
    const actual = advanceMonitor(state, result, index * 1000);
    assert.equal(actual.event, event);
    assert.equal(actual.state.incidentOpen, incidentOpen);
    state = actual.state;
  }
});

test('samples separated by a long suspension do not confirm an incident', () => {
  const first = advanceMonitor(undefined, unhealthy, 1000);
  const next = advanceMonitor(first.state, unhealthy, 2 * 60 * 60_000);
  assert.equal(next.event, 'unchanged');
  assert.equal(next.state.streak, 1);
  assert.throws(() => advanceMonitor(next.state, unhealthy, 1000), /invalid_sample_time/);
});

test('persists only private monitor state and resumes in a fresh invocation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'olume-public-monitor-'));
  const state = path.join(root, 'public-probe.json');
  try {
    assert.equal((await sampleMonitor(state, { probe: () => unhealthy, clock: () => 1000 })).event, 'unchanged');
    assert.equal((await stat(state)).mode & 0o777, 0o600);
    assert.equal((await sampleMonitor(state, { probe: () => unhealthy, clock: () => 2000 })).event, 'incident_opened');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a nonprivate state directory or an untrusted state symlink', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'olume-public-monitor-'));
  const openDirectory = path.join(root, 'open');
  const state = path.join(root, 'public-probe.json');
  const otherState = path.join(root, 'other.json');
  try {
    await mkdir(openDirectory, { mode: 0o755 });
    await assert.rejects(sampleMonitor(path.join(openDirectory, 'state'), { probe: () => healthy }), /untrusted_monitor_directory/);
    await writeFile(otherState, 'null', { mode: 0o600 });
    await symlink(otherState, state);
    await assert.rejects(sampleMonitor(state, { probe: () => healthy }), { code: 'ELOOP' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
