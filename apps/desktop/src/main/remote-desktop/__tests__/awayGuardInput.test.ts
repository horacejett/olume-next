import { EventEmitter } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { devNull } from 'node:os';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { watchAwayGuardInput, watchPrivacyInput } from '../privacyInput';
import { isSystemLockShortcutHeld } from '../systemLockShortcut';

vi.mock('../inputHost', () => ({ resolveDesktopInputBinary: vi.fn() }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, closeSync: vi.fn(fs.closeSync) };
});
const platform = process.platform;
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', { value: platform });
});
function fixture() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: { resume() {} },
    stdin: Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn(), writableLength: 0 }),
    kill: vi.fn(),
  });
  const local = vi.fn();
  const failed = vi.fn();
  const runtime = {
    resolveBinary: async () => '/helper',
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
  };
  const line = (text: string) => child.stdout.emit('data', Buffer.from(text));
  return { child, local, failed, runtime, line };
}

it.each([
  ['lock', 'locked', true, undefined],
  ['lock', 'lock-failed timeout', false, 'timeout'],
  ['lock', 'lock-failed', false, 'unknown'],
  ['lock', 'error', false, 'unconfirmed'],
  ['release', 'released', false, undefined],
] as const)('away guard %s reports %s as locked=%s', async (command, reply, locked, failure) => {
  const f = fixture();
  Object.assign(f.child.stdin, { writable: true });
  const ended = vi.fn();
  const starting = watchAwayGuardInput(ended, undefined, f.runtime);
  await Promise.resolve();
  f.line(process.platform === 'win32' ? 'away-ready\n' : 'ready\n');
  const monitor = await starting;
  const finishing = command === 'lock' ? monitor.lock() : monitor.stop().then(() => false);
  expect(f.child.stdin.write).toHaveBeenLastCalledWith(`${command}\n`);
  f.line(`${reply}\n`);
  if (!locked) f.child.emit('close');
  await expect(finishing).resolves.toBe(locked);
  if (failure) expect(ended).toHaveBeenCalledExactlyOnceWith(locked, failure);
  else expect(ended).toHaveBeenCalledExactlyOnceWith(locked);
  await monitor.stop();
  f.child.emit('close');
  expect(f.child.kill).not.toHaveBeenCalled();
  expect(ended).toHaveBeenCalledOnce();
});

it.each(['ready', 'away-ready'])('Windows away startup requires its own acknowledgement: %s', async (word) => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const f = fixture();
  Object.assign(f.child.stdin, { writable: true });
  f.child.kill.mockImplementation(() => { f.child.emit('close'); });
  const starting = watchAwayGuardInput(vi.fn(), undefined, f.runtime);
  const rejected = word === 'ready'
    ? expect(starting).rejects.toThrow('DESKTOP_PRIVACY_UNAVAILABLE') : undefined;
  await Promise.resolve();
  f.line(`${word}\n`);
  if (rejected) {
    await vi.advanceTimersByTimeAsync(5000);
    await rejected;
    expect(f.child.kill).toHaveBeenCalledOnce();
  } else {
    const monitor = await starting;
    const stopping = monitor.stop();
    f.child.emit('close');
    await stopping;
    expect(f.child.kill).not.toHaveBeenCalled();
  }
});

it('keeps Windows away helper alive when lock confirmation times out', async () => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const f = fixture();
  const starting = watchAwayGuardInput(f.local, f.failed, f.runtime);
  await Promise.resolve();
  f.line('away-ready\n');
  const monitor = await starting;
  const locking = monitor.lock();
  await vi.advanceTimersByTimeAsync(8000);
  expect(await locking).toBe(false);
  expect(f.child.kill).not.toHaveBeenCalled();
  expect(f.local).not.toHaveBeenCalled();
  f.line('locked\n');
  expect(f.local).toHaveBeenCalledWith(true);
  f.child.emit('close');
});
it.each(['locked', 'lock-failed', 'lock-failed timeout', 'released', ''])(
  'does not publish an away guard that reports %s during startup',
  async (reply) => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const f = fixture();
    const ended = vi.fn();
    const starting = watchAwayGuardInput(ended, undefined, f.runtime);
    const rejected = expect(starting).rejects.toThrow('DESKTOP_PRIVACY_UNAVAILABLE');
    await Promise.resolve();
    f.line(`ready\n${reply}\n`);
    if (reply) await Promise.resolve();
    f.child.emit('close');
    await rejected;
    expect(ended).not.toHaveBeenCalled();
  },
);

it('accepts a macOS watchdog lock after a stall and stops pinging without restarting the tap', async () => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const f = fixture();
  Object.assign(f.child.stdin, { writable: true });
  const ended = vi.fn();
  const reason = vi.fn();
  const starting = watchAwayGuardInput(ended, reason, f.runtime);
  await Promise.resolve();
  f.line('ready\n');
  const monitor = await starting;
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.child.stdin.write).toHaveBeenCalledTimes(2);
  expect(f.child.stdin.write).toHaveBeenLastCalledWith('ping\n');
  f.line('reason main-timeout\n');
  expect(reason).toHaveBeenCalledWith('main-timeout');
  expect(ended).not.toHaveBeenCalled();
  f.line('locked\n');
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.child.stdin.write).toHaveBeenCalledTimes(2);
  await monitor.stop();
  f.child.emit('close');
  await Promise.resolve();
  expect(ended).toHaveBeenCalledExactlyOnceWith(true);
  expect(isSystemLockShortcutHeld()).toBe(false);
});

it('keeps the macOS permission denial when the away helper closes before ready', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const f = fixture();
  const starting = watchAwayGuardInput(f.local, undefined, f.runtime);
  await Promise.resolve();
  f.line('permission\n');
  f.child.emit('close');
  await expect(starting).rejects.toThrow('DESKTOP_ACCESSIBILITY_REQUIRED');
});

it.each([false, true])('closes the macOS lock signal writer after spawn, failure=%s', async (fail) => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const f = fixture();
  const closeWriter = vi.mocked(closeSync).mockClear();
  const writeFd = openSync(devNull, 'w');
  const watchLock = vi.fn(() => true);
  const spawn = vi.fn(() => {
    if (fail) throw new Error('spawn failure');
    return f.runtime.spawn();
  });
  const starting = watchAwayGuardInput(vi.fn(), undefined, {
    ...f.runtime,
    openSignal: () => ({ writeFd, watchLock }),
    spawn,
  });
  const outcome = starting.then(monitor => ({ monitor }), error => ({ error }));
  await Promise.resolve();
  expect(spawn).toHaveBeenCalledWith('/helper', writeFd);
  expect(closeWriter).toHaveBeenCalledExactlyOnceWith(writeFd);
  expect(closeWriter).toHaveReturnedTimes(1);
  expect(isSystemLockShortcutHeld()).toBe(!fail);
  if (fail) {
    expect(await outcome).toEqual({ error: new Error('spawn failure') });
  } else {
    f.line('ready\n');
    const monitor = await starting;
    expect(monitor.watchLock).toBe(watchLock);
    f.child.emit('close');
  }
  expect(isSystemLockShortcutHeld()).toBe(false);
});

it('releases the macOS system lock shortcut while the away guard helper is alive', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const f = fixture();
  expect(isSystemLockShortcutHeld()).toBe(false);
  const starting = watchAwayGuardInput(vi.fn(), undefined, f.runtime);
  await Promise.resolve();
  expect(isSystemLockShortcutHeld()).toBe(true);
  f.line('ready\n');
  await starting;
  expect(isSystemLockShortcutHeld()).toBe(true);
  f.child.emit('close');
  expect(isSystemLockShortcutHeld()).toBe(false);

  const failing = fixture();
  const badStart = watchAwayGuardInput(vi.fn(), undefined, failing.runtime);
  await Promise.resolve();
  expect(isSystemLockShortcutHeld()).toBe(true);
  failing.line('permission\n');
  failing.child.emit('close');
  await expect(badStart).rejects.toThrow('DESKTOP_ACCESSIBILITY_REQUIRED');
  expect(isSystemLockShortcutHeld()).toBe(false);
});

it('rejects privacy input startup with DESKTOP_ACCESSIBILITY_REQUIRED on permission without invoking failed', async () => {
  const f = fixture();
  const starting = watchPrivacyInput(f.local, f.failed, f.runtime);
  await Promise.resolve();
  f.line('permission\n');
  f.child.emit('exit');
  await expect(starting).rejects.toThrow('DESKTOP_ACCESSIBILITY_REQUIRED');
  expect(f.failed).not.toHaveBeenCalled();
  expect(f.child.stdin.end).toHaveBeenCalledOnce();
});
