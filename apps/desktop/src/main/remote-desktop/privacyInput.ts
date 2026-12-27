import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { closeSync } from 'node:fs';
import { openMacAwaySignal, type MacAwaySignal } from '../macosDesktopBlur';
import { holdSystemLockShortcut } from './systemLockShortcut';
import { resolveDesktopInputBinary } from './inputHost';

export interface PrivacyInputMonitor {
  watchLock?(handle: Buffer): boolean;
  confirm(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}

/** The existing signed helper runs in a separate, mask-owned observation mode.
 * Only fixed status words cross stdout; no key, text or pointer data leaves it.
 * Native hooks consume the initiating physical input, then fence injected input
 * before the local dialog opens. EOF/watchdog always unhooks.
 */
export async function watchPrivacyInput(
  localInput: () => void,
  failed: () => void,
  runtime = {
    resolveBinary: resolveDesktopInputBinary,
    spawn: (binary: string): ChildProcessWithoutNullStreams =>
      spawn(binary, ['--privacy-input'], { stdio: 'pipe', windowsHide: true }),
  },
): Promise<PrivacyInputMonitor> {
  const child = runtime.spawn(await runtime.resolveBinary());
  // Process close proves the OS has removed its hooks, unlike merely sending EOF.
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let stopped = false;
  let buffer = '';
  let pending: { expected: string; done(error?: Error): void } | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (stopped) return closed;
    stopped = true;
    clearInterval(heartbeat);
    pending?.done(new Error('DESKTOP_PRIVACY_UNAVAILABLE'));
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 1000);
    timer.unref();
    child.once('exit', () => clearTimeout(timer));
    return closed;
  };
  const fail = () => {
    if (stopped) return;
    stop();
    failed();
  };
  const wait = (expected: string, command?: string): Promise<void> =>
    new Promise((resolve, reject) => {
      if (stopped || pending) return reject(new Error('DESKTOP_PRIVACY_UNAVAILABLE'));
      const timer = setTimeout(fail, 5000);
      pending = {
        expected,
        done(error) {
          clearTimeout(timer);
          pending = undefined;
          error ? reject(error) : resolve();
        },
      };
      if (command) child.stdin.write(`${command}\n`);
    });
  const ready = wait('ready');
  child.stderr.resume();
  child.on('error', fail);
  child.on('exit', fail);
  child.stdin.on('error', fail);
  child.stdout.on('data', (data: Buffer) => {
    if (stopped) return;
    buffer += data.toString();
    if (buffer.length > 1024) return fail();
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line === pending?.expected) pending.done();
      else if (line === 'local-input') localInput();
      else if (line === 'permission' && pending?.expected === 'ready') {
        pending.done(new Error('DESKTOP_ACCESSIBILITY_REQUIRED'));
        void stop();
        return;
      }
      else return fail();
    }
  });
  heartbeat = setInterval(() => {
    if (child.stdin.writableLength > 1024) fail();
    else child.stdin.write('ping\n');
  }, 1000);
  try {
    await ready;
    return {
      confirm: () => wait('confirmed', 'confirm'),
      resume: () => wait('ready', 'resume'),
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}

export interface AwayGuardInputMonitor extends PrivacyInputMonitor {
  lock(): Promise<boolean>;
  lockOnExit(): void;
}

export async function watchAwayGuardInput(
  ended: (locked: boolean, failure?: string) => void,
  lockingBecause: (reason: string) => void = () => {},
  runtime: {
    resolveBinary(): Promise<string>;
    openSignal?(): MacAwaySignal | null;
    spawn(binary: string, writeFd?: number): ChildProcessWithoutNullStreams;
  } = {
    resolveBinary: resolveDesktopInputBinary,
    openSignal: openMacAwaySignal,
    spawn: (binary, writeFd) => writeFd === undefined
      ? spawn(binary, ['--away-guard'], { stdio: 'pipe', windowsHide: true })
      : spawn(binary, ['--away-guard', '--lock-signal'], {
          stdio: ['pipe', 'pipe', 'pipe', writeFd],
        }) as ChildProcessWithoutNullStreams,
  },
  pointer: () => void = () => {},
): Promise<AwayGuardInputMonitor> {
  const binary = await runtime.resolveBinary();
  const releaseLockShortcut = process.platform === 'darwin' ? holdSystemLockShortcut() : null;
  let child: ChildProcessWithoutNullStreams;
  let signal: MacAwaySignal | null | undefined;
  try {
    if (process.platform === 'darwin') signal = runtime.openSignal?.();
    child = runtime.spawn(binary, signal?.writeFd);
  } catch (error) {
    releaseLockShortcut?.();
    throw error;
  } finally {
    if (signal) closeSync(signal.writeFd);
  }
  let finished = false;
  const closed = new Promise<void>((resolve) => child.once('close', () => {
    finished = true;
    releaseLockShortcut?.();
    resolve();
  }));
  let locked = false;
  let failure: string | undefined;
  let lockRequested = false;
  let watching = false;
  let reported = false;
  let lockedNow: (() => void) | undefined;
  const lockConfirmed = new Promise<void>((resolve) => {
    lockedNow = resolve;
  });
  const report = () => {
    if (reported || !watching) return;
    reported = true;
    clearInterval(heartbeat);
    if (!locked && (failure || lockRequested)) ended(false, failure ?? 'unconfirmed');
    else ended(locked);
  };
  let buffer = '';
  let settleReady: ((error?: Error) => void) | undefined;
  const readyPromise = new Promise<void>((resolve, reject) => {
    settleReady = (error) => {
      settleReady = undefined;
      if (error) reject(error);
      else resolve();
    };
  });
  const readyTimer = setTimeout(
    () => settleReady?.(new Error('DESKTOP_PRIVACY_UNAVAILABLE')),
    5000,
  );
  const write = (command: string) => {
    if (child.stdin.writable) child.stdin.write(`${command}\n`);
  };
  const heartbeat = setInterval(() => write('ping'), 1000);
  child.stderr.resume();
  child.stdin.on('error', () => {});
  child.on('error', () => settleReady?.(new Error('DESKTOP_PRIVACY_UNAVAILABLE')));
  child.stdout.on('data', (data: Buffer) => {
    buffer += data.toString();
    if (buffer.length > 1024) buffer = '';
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line === (process.platform === 'win32' ? 'away-ready' : 'ready')) {
        settleReady?.();
      } else if (/^reason [a-z-]{1,16}$/.test(line)) {
        lockingBecause(line.slice('reason '.length));
      } else if (line === 'pointer') {
        if (!locked) pointer();
      } else if (/^lock-failed( [a-z-]{1,16})?$/.test(line)) {
        failure = line.slice('lock-failed '.length) || 'unknown';
        if (process.platform !== 'win32') finished = true;
      } else if (line === 'locked') {
        finished = true;
        locked = true;
        lockedNow?.();
        report();
      } else if (line === 'permission') {
        finished = true;
        settleReady?.(new Error('DESKTOP_ACCESSIBILITY_REQUIRED'));
      } else if (line === 'error' || line === 'released') {
        finished = true;
      }
    }
  });
  void closed.then(() => {
    clearTimeout(readyTimer);
    clearInterval(heartbeat);
    settleReady?.(new Error('DESKTOP_PRIVACY_UNAVAILABLE'));
    report();
  });
  const finish = (command: 'lock' | 'release', timeoutMs: number): Promise<void> => {
    if (locked) return Promise.resolve();
    if (command === 'lock') lockRequested = true;
    write(command);
    let timer: ReturnType<typeof setTimeout>;
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        if (process.platform === 'win32' && command === 'lock') resolve();
        else child.kill();
      }, timeoutMs);
      timer.unref();
    });
    return Promise.race([closed, lockConfirmed, timedOut]).finally(() => clearTimeout(timer));
  };
  try {
    await readyPromise;
    if (finished) throw new Error('DESKTOP_PRIVACY_UNAVAILABLE');
  } catch (error) {
    child.kill();
    await closed;
    releaseLockShortcut?.();
    throw error;
  }
  watching = true;
  return {
    ...(signal && { watchLock: signal.watchLock }),
    confirm: () => Promise.reject(new Error('DESKTOP_PRIVACY_UNAVAILABLE')),
    resume: () => Promise.reject(new Error('DESKTOP_PRIVACY_UNAVAILABLE')),
    stop: () => finish('release', 2000),
    lock: async () => {
      await finish('lock', 8000);
      return locked;
    },
    lockOnExit: () => {
      lockRequested = true;
      write('lock');
    },
  };
}
