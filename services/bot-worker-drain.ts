import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { readBotWorkCounts } from './companion-cloud/execution-preflight.ts';
import { BOT_SQLITE_FILENAME, requirePrivateDirectory, requirePrivateFile } from './companion-cloud/storage-migration.ts';

const pauseMs = 30_000;
type Phase = 'held' | 'serving' | 'paused' | 'closing' | 'closed';

interface DrainOptions {
  directory: string;
  busy(): boolean;
  check(): Promise<void>;
  close(): Promise<void>;
}

/** 仅供隔离演练。初始不接业务，控制权随父子进程通道结束，不写入数据卷。 */
export function createBotWorkerDrain({ directory, busy, check, close }: DrainOptions) {
  const roots = [directory, path.join(directory, 'objects')];
  const files = roots.flatMap(root => [root, path.join(root, BOT_SQLITE_FILENAME)]);
  const original = files.map(file => lstatSync(file, { bigint: true }));
  let phase: Phase = 'held';
  let generation = randomUUID();
  let expires = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function enter(next: Phase) {
    clearTimeout(timer);
    phase = next;
    generation = randomUUID();
    if (next === 'paused') {
      expires = performance.now() + pauseMs;
      timer = setTimeout(() => enter('serving'), pauseMs);
      timer.unref();
    }
  }

  function expire() {
    if (phase === 'paused' && performance.now() >= expires) enter('serving');
  }

  function preflight() {
    if (busy()) return 'traffic';
    try {
      for (const root of roots) {
        requirePrivateDirectory(root);
        requirePrivateFile(path.join(root, BOT_SQLITE_FILENAME));
        const lock = path.join(root, '.writer.lock');
        requirePrivateFile(lock);
        if (readFileSync(lock, 'utf8') !== `${process.pid}\n`) return 'unavailable';
      }
      for (const [index, filename] of files.entries()) {
        const file = lstatSync(filename, { bigint: true });
        if (file.dev !== original[index].dev || file.ino !== original[index].ino) return 'unavailable';
      }
      const counts = readBotWorkCounts(directory);
      if (Object.values(counts).some(n => n !== 0)) return 'work';
    } catch {
      return 'unavailable';
    }
  }

  async function control(message: unknown) {
    expire();
    if (!message || typeof message !== 'object' || !('action' in message))
      return { status: 'rejected' };
    if (message.action === 'status' && Object.keys(message).length === 1)
      return { status: phase, generation };
    if (!('generation' in message) || Object.keys(message).length !== 2 || message.generation !== generation)
      return { status: 'rejected' };
    if (message.action === 'activate' && phase === 'held') {
      try { await check(); } catch { return { status: 'unavailable' }; }
      if (message.generation !== generation) return { status: 'rejected' };
      const reason = preflight();
      if (reason) return { status: 'busy', reason };
      enter('serving');
    } else if (message.action === 'pause' && phase === 'serving') {
      enter('paused');
    } else if (message.action === 'resume' && phase === 'paused') {
      enter('serving');
    } else if (message.action === 'commit' && phase === 'paused') {
      // 让出一轮 I/O 处理连接。内核等待队列仍需上游先停止接入，最后一次检查和关监听同步完成。
      await setImmediate();
      expire();
      if (message.generation !== generation) return { status: 'rejected' };
      const reason = preflight();
      expire();
      if (message.generation !== generation) return { status: 'rejected' };
      if (reason) {
        enter('serving');
        return { status: 'busy', reason };
      }
      enter('closing');
      await close();
      enter('closed');
    } else {
      return { status: 'rejected' };
    }
    return { status: phase, generation };
  }

  return {
    control,
    admitsRequests: () => phase === 'serving' || phase === 'paused',
    claimsPaused: () => phase !== 'serving',
    disconnect() {
      if (phase === 'paused') enter('serving');
      if (phase !== 'held') return false;
      // 控制进程可能在授权桥检查期间退出。同步换代，迟到的激活回执不可放行。
      enter('closing');
      return true;
    },
    stop: () => { if (phase !== 'closing') enter('closing'); },
  };
}
