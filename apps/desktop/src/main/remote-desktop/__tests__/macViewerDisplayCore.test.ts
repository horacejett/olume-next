// Cindy v0.1.206 apps/remote-daemon/src/__tests__/macDisplayAndAudio.test.ts
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteDesktopDisplay } from '@cindy/device-link';
import {
  createMacViewerDisplayCore,
  waitForMacViewerDisplayRestoreCore,
} from '../macViewerDisplayCore';

function fakeViewerDisplayProcess() {
  const proc = new EventEmitter() as unknown as ChildProcessWithoutNullStreams & {
    killed: boolean;
  };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const written: string[] = [];
  stdin.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
  Object.assign(proc, {
    stdin,
    stdout,
    stderr,
    killed: false,
    kill: vi.fn(() => {
      proc.killed = true;
      proc.emit('exit', 0, 'SIGTERM');
      return true;
    }),
  });
  return { proc, stdin, stdout, written };
}

describe('macOS viewer display core', () => {
  it('rejects a stale source before launching a helper for the only remaining display', async () => {
    const spawnProcess = vi.fn();
    await expect(
      createMacViewerDisplayCore({
        executable: '/tools/olume-viewer-display',
        sourceDisplayId: '10',
        listDisplays: () => [{ id: '11', name: 'Other', width: 1920, height: 1080 }],
        isCurrent: () => true,
        onFailure: vi.fn(),
        spawnProcess,
      }),
    ).rejects.toThrow('DESKTOP_DISPLAY_MISSING');
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('creates, resizes, and restores a macOS virtual viewer display without Electron', async () => {
    const fake = fakeViewerDisplayProcess();
    let displays: RemoteDesktopDisplay[] = [
      { id: '10', name: 'Display 1', width: 2560, height: 1440 },
    ];
    fake.stdin.on('end', () => {
      displays = [{ id: '10', name: 'Display 1', width: 2560, height: 1440 }];
      setImmediate(() => fake.proc.emit('exit', 0, null));
    });
    const onFailure = vi.fn();
    const handle = await createMacViewerDisplayCore({
      executable: '/tools/olume-viewer-display',
      sourceDisplayId: '10',
      listDisplays: async () => displays,
      isCurrent: () => true,
      onFailure,
      spawnProcess: () => fake.proc,
      resizePollAttempts: 10,
      resizePollDelayMs: 1,
    });

    const resizing = handle.resize(1920, 1080, () => true);
    await vi.waitFor(() => expect(fake.written.length).toBeGreaterThan(0));
    expect(JSON.parse(fake.written.join(''))).toEqual({
      sourceDisplayId: '10',
      width: 1920,
      height: 1080,
    });
    displays = [{ id: '77', name: 'OLUME Remote Desktop', width: 1920, height: 1080 }];
    fake.stdout.write(
      `${JSON.stringify({ id: 77, width: 1920, height: 1080, logicalWidth: 1920, logicalHeight: 1080 })}\n`,
    );

    const resized = await resizing;
    expect(resized).toEqual({ id: '77', name: 'OLUME Remote Desktop', width: 1920, height: 1080 });
    expect(handle.displayId).toBe('77');

    const restored = await handle.restore!(() => true);
    expect(restored).toEqual({ id: '10', name: 'Display 1', width: 2560, height: 1440 });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('restores a headless macOS virtual display when macOS assigns a new placeholder display ID', async () => {
    const fake = fakeViewerDisplayProcess();
    let displays: RemoteDesktopDisplay[] = [
      { id: '50', name: 'Display 1', width: 1920, height: 1080 },
    ];
    fake.stdin.on('end', () => {
      displays = [{ id: '52', name: 'Display 1', width: 1920, height: 1080 }];
      setImmediate(() => fake.proc.emit('exit', 0, null));
    });
    const handle = await createMacViewerDisplayCore({
      executable: '/tools/olume-viewer-display',
      sourceDisplayId: '50',
      listDisplays: async () => displays,
      isCurrent: () => true,
      onFailure: vi.fn(),
      spawnProcess: () => fake.proc,
      resizePollAttempts: 10,
      resizePollDelayMs: 1,
    });

    const resizing = handle.resize(1600, 900, () => true);
    await vi.waitFor(() => expect(fake.written.length).toBeGreaterThan(0));
    displays = [{ id: '51', name: 'Display 1', width: 1600, height: 900 }];
    fake.stdout.write(
      `${JSON.stringify({ id: 51, width: 1600, height: 900, logicalWidth: 1600, logicalHeight: 900, headless: true })}\n`,
    );

    const resized = await resizing;
    expect(resized).toEqual({ id: '51', name: 'Display 1', width: 1600, height: 900 });

    const restored = await handle.restore!(() => true);
    expect(restored).toEqual({ id: '52', name: 'Display 1', width: 1920, height: 1080 });
  });

  it('refuses headless fallback onto another display on multi-display hosts and counts released attempts after release', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeViewerDisplayProcess();
      let displays: RemoteDesktopDisplay[] = [
        { id: '1', name: 'Built-in', width: 1440, height: 900 },
        { id: '2', name: 'External', width: 1920, height: 1080 },
      ];
      fake.stdin.on('end', () => {
        displays = [{ id: '1', name: 'Built-in', width: 1440, height: 900 }];
        queueMicrotask(() => fake.proc.emit('exit', 0, null));
      });
      const handle = await createMacViewerDisplayCore({
        executable: '/tools/olume-viewer-display',
        sourceDisplayId: '2',
        listDisplays: async () => displays,
        isCurrent: () => true,
        onFailure: vi.fn(),
        spawnProcess: () => fake.proc,
        resizePollAttempts: 10,
        resizePollDelayMs: 50,
      });

      const resizing = handle.resize(1600, 900, () => true);
      await vi.waitFor(() => expect(fake.written.length).toBeGreaterThan(0));
      displays = [
        { id: '1', name: 'Built-in', width: 1440, height: 900 },
        { id: '77', name: 'OLUME Remote Desktop', width: 1600, height: 900 },
      ];
      fake.stdout.write(
        `${JSON.stringify({ id: 77, width: 1600, height: 900, logicalWidth: 1600, logicalHeight: 900, headless: true })}\n`,
      );
      await expect(resizing).resolves.toMatchObject({ id: '77' });

      const restored = handle.restore!(() => true);
      await vi.advanceTimersByTimeAsync(100);
      await expect(restored).resolves.toMatchObject({ id: '2' });

      let polls = 0;
      const waitPending = waitForMacViewerDisplayRestoreCore({
        displayId: '50',
        expected: { width: 1920, height: 1080 },
        listDisplays: async () => {
          polls++;
          if (polls <= 12) return [{ id: '51', name: 'Virtual', width: 1600, height: 900 }];
          if (polls <= 15) return [{ id: '52', name: 'Display 1', width: 1024, height: 768 }];
          return [{ id: '52', name: 'Display 1', width: 1920, height: 1080 }];
        },
        requireCurrent: () => {},
        released: (list) => !list.some((d) => d.id === '51'),
        headlessReplacement: true,
        attempts: 30,
        delayMs: 50,
      });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(waitPending).resolves.toEqual({
        id: '52',
        name: 'Display 1',
        width: 1920,
        height: 1080,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
