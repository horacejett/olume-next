import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { probePublicOlume } from './olume-public-probe.mjs';

const confirmationSamples = 2;
const maximumSampleGapMs = 90 * 60_000;
const expectedStateKeys = ['incidentOpen', 'lastSampleAt', 'schemaVersion', 'streak', 'unhealthy'];

function initialState(sampleAt) {
  return { schemaVersion: 1, lastSampleAt: sampleAt, unhealthy: false, streak: 0, incidentOpen: false };
}

function validateState(state) {
  if (Object.keys(state).sort().join(',') !== expectedStateKeys.join(',') || state.schemaVersion !== 1 ||
      !Number.isSafeInteger(state.lastSampleAt) || state.lastSampleAt < 0 ||
      typeof state.unhealthy !== 'boolean' || typeof state.incidentOpen !== 'boolean' ||
      !Number.isInteger(state.streak) || state.streak < 0 || state.streak > confirmationSamples) {
    throw new Error('invalid_monitor_state');
  }
  return state;
}

export function advanceMonitor(previous, { ok }, sampleAt) {
  const state = previous ?? initialState(sampleAt);
  if (!Number.isSafeInteger(sampleAt) || sampleAt < state.lastSampleAt) {
    throw new Error('invalid_sample_time');
  }
  const unhealthy = !ok;
  const canCountPrevious = sampleAt - state.lastSampleAt <= maximumSampleGapMs && state.unhealthy === unhealthy;
  const streak = canCountPrevious ? Math.min(state.streak + 1, confirmationSamples) : 1;
  const incidentOpen = streak >= confirmationSamples ? unhealthy : state.incidentOpen;
  let event = 'unchanged';
  if (incidentOpen !== state.incidentOpen) event = incidentOpen ? 'incident_opened' : 'incident_recovered';
  return { event, state: { ...state, lastSampleAt: sampleAt, unhealthy, streak, incidentOpen } };
}

function isPrivateFile(info) {
  return info.isFile() && info.uid === process.getuid() && info.nlink === 1 && (info.mode & 0o077) === 0;
}

async function loadState(stateFile) {
  let file;
  try {
    file = await open(stateFile, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await file.stat();
    if (!isPrivateFile(info) || info.size > 1024) throw new Error('untrusted_monitor_state');
    const raw = Buffer.alloc(1025);
    const { bytesRead } = await file.read(raw);
    if (bytesRead !== info.size) throw new Error('untrusted_monitor_state');
    return validateState(JSON.parse(raw.subarray(0, bytesRead).toString('utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  } finally {
    await file?.close();
  }
}

export async function sampleMonitor(stateFile, { probe = probePublicOlume, clock = Date.now } = {}) {
  if (!path.isAbsolute(stateFile)) throw new Error('state_path_required');
  const directory = path.dirname(stateFile);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error('untrusted_monitor_directory');
  }
  const checked = await probe();
  const previous = await loadState(stateFile);
  const { event, state } = advanceMonitor(previous, checked, clock());
  const pending = path.join(directory, `.public-monitor-${randomUUID()}`);
  await writeFile(pending, `${JSON.stringify(state)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    await rename(pending, stateFile);
  } finally {
    await unlink(pending).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return { event, incidentOpen: state.incidentOpen, ok: checked.ok, checks: checked.results };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error('state_path_required');
    const report = await sampleMonitor(process.argv[2]);
    console.log(JSON.stringify(report));
    process.exitCode = report.event === 'incident_opened' ? 1 : 0;
  } catch {
    console.error(JSON.stringify({ event: 'monitor_error' }));
    process.exitCode = 2;
  }
}
