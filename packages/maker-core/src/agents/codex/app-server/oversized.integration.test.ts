import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Logger } from '../../../interfaces/logger.js';
import { AppServerHost } from './host.js';
import { createStdioTransport } from './stdioTransport.js';

const logger: Logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child: () => logger };

// 只有对端使用本地夹具。真实 stdout 管道会在 UTF-8 字符中间分块。
it('isolates oversized RPCs and terminal tool results on one running app-server pipe', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'olume-codex-line-'));
  const spawned = vi.fn();
  const retired = vi.fn();
  const omitted = vi.fn();
  const done = vi.fn();
  const host = new AppServerHost({
    createTransport: () => createStdioTransport({
      binaryPath: process.execPath, cwd, env: { HOME: cwd }, exclusiveReader: true, onProcessSpawned: spawned,
    }),
    logger, clientInfo: { name: 'olume-test', version: '0' },
  });
  try {
    await writeFile(join(cwd, 'app-server'), String.raw`
      const lines = require('node:readline').createInterface({ input: process.stdin });
      const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
      lines.on('line', line => {
        const { id, method } = JSON.parse(line);
        if (id == null) return;
        if (method === 'initialize') return send({ id, result: { userAgent: 'fixture', platformOs: process.platform } });
        if (method === 'thread/resume') {
          const body = '图'.repeat(5600000);
          send({ id, result: { history: body } });
          send({ method: 'item/completed', params: {
            item: { type: 'commandExecution', id: 'cmd', status: 'completed', aggregatedOutput: body },
            threadId: 'a', turnId: 'turn-a',
          }, emittedAtMs: 123 });
          return;
        }
        if (method === 'thread/read') {
          send({ method: 'turn/completed', params: { threadId: 'b', turn: { id: 'turn-b', status: 'completed' } } });
        }
        send({ id, result: { pid: process.pid } });
      });
    `);
    await host.ensureStartedWithTimeout(5_000, 'fixture');
    const a = host.subscribeThread('a', { itemOmitted: omitted, hostForcedRetire: retired });
    const b = host.subscribeThread('b', { turnCompleted: done, hostForcedRetire: retired });
    const [large, other] = await Promise.allSettled([
      host.request('thread/resume', { threadId: 'a' }, { timeoutMs: 5_000 }),
      host.request('thread/read', { threadId: 'b' }, { timeoutMs: 5_000 }),
    ]);
    expect(large).toMatchObject({ status: 'rejected', reason: { name: 'AppServerMessageTooLargeError', method: 'thread/resume' } });
    expect(other).toEqual({ status: 'fulfilled', value: { pid: spawned.mock.calls[0]![0] } });
    expect(omitted).toHaveBeenCalledExactlyOnceWith({
      threadId: 'a', turnId: 'turn-a', phase: 'completed', item: { type: 'commandExecution', id: 'cmd', status: 'completed' },
    });
    expect(done).toHaveBeenCalledExactlyOnceWith({ threadId: 'b', turn: { id: 'turn-b', status: 'completed' } });
    await expect(host.request('thread/loaded/list', {}, { timeoutMs: 5_000 })).resolves.toEqual({ pid: spawned.mock.calls[0]![0] });
    expect(spawned).toHaveBeenCalledOnce();
    expect(retired).not.toHaveBeenCalled();
    await Promise.all([a.release(), b.release()]);
  } finally {
    await host.shutdown('fixture done', { throwOnTransportError: true });
    await rm(cwd, { recursive: true, force: true });
  }
}, 20_000);
