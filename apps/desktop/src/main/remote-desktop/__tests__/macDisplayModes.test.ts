// 移植自 v206 的 macDisplayAndAudio.test.ts，使用同一显示模式管理器，不调用系统显示服务。
import { describe, expect, it, vi } from 'vitest';
import {
  MacDisplayModesManager,
  waitForMacDisplaySize,
} from '../macDisplayModesCore.js';

describe('macOS display modes', () => {
  it('reads, validates, and switches macOS display modes and waits for display geometry', async () => {
    const exec = vi.fn(async (_bin: string, args: string[]) => {
      if (args[0] === '--display-modes') {
        return {
          stdout: JSON.stringify([
            { id: '1', width: 1440, height: 900, current: false },
            { id: '2', width: 2560, height: 1440, current: true, native: true },
          ]),
        };
      }
      return { stdout: '' };
    });
    const manager = new MacDisplayModesManager(() => '/tools/olume-macos-desktop-input', exec);
    expect(await manager.available()).toBe(true);
    expect(await manager.read('69733248')).toEqual([
      { id: '1', width: 1440, height: 900, current: false },
      { id: '2', width: 2560, height: 1440, current: true, native: true },
    ]);

    const beforeChange = vi.fn();
    await manager.set('69733248', '1', beforeChange);
    expect(beforeChange).toHaveBeenCalledOnce();
    expect(exec).toHaveBeenLastCalledWith(
      '/tools/olume-macos-desktop-input',
      ['--display-mode', '69733248', '1'],
      { timeout: 5000, maxBuffer: 1024 },
    );

    await expect(manager.set('69733248', '999', vi.fn())).rejects.toThrow('DESKTOP_DISPLAY_MODE_MISSING');
    await expect(manager.read('bad-id')).rejects.toThrow('DESKTOP_DISPLAY_MODES_UNAVAILABLE');

    let calls = 0;
    const settled = await waitForMacDisplaySize(
      async () => {
        calls++;
        return calls < 2
          ? [{ id: '69733248', name: 'Display 1', width: 2560, height: 1440 }]
          : [{ id: '69733248', name: 'Display 1', width: 1440, height: 900 }];
      },
      '69733248',
      { width: 1440, height: 900 },
      () => {},
      { requirePresent: true, attempts: 5, delayMs: 1 },
    );
    expect(settled).toEqual({ id: '69733248', name: 'Display 1', width: 1440, height: 900 });
  });

  it('rejects oversized or empty macOS display mode lists', async () => {
    const emptyExec = vi.fn(async () => ({ stdout: '[]' }));
    const emptyManager = new MacDisplayModesManager(() => '/tools/input', emptyExec);
    await expect(emptyManager.read('10')).rejects.toThrow('DESKTOP_DISPLAY_MODES_UNAVAILABLE');

    const huge = Array.from({ length: 257 }, (_, i) => ({
      id: String(i),
      width: 1920,
      height: 1080,
      current: i === 0,
    }));
    const hugeExec = vi.fn(async () => ({ stdout: JSON.stringify(huge) }));
    const hugeManager = new MacDisplayModesManager(() => '/tools/input', hugeExec);
    await expect(hugeManager.read('10')).rejects.toThrow('DESKTOP_DISPLAY_MODES_UNAVAILABLE');
  });


  it('restores the saved mode even if macOS now picks another mode of the same size', async () => {
    const exec = vi.fn(async () => ({ stdout: '[]' }));
    const resolve = vi.fn(() => '/tools/input');
    const manager = new MacDisplayModesManager(resolve, exec);
    const guard = vi.fn();
    await manager.set('20', '9', guard, { restoringOriginal: true });
    expect(guard).toHaveBeenCalledBefore(exec);
    expect(exec).toHaveBeenCalledExactlyOnceWith('/tools/input', ['--display-mode', '20', '9'], {
      timeout: 5000, maxBuffer: 1024,
    });
  });

  it('checks the lease after resolving the helper and releases busy state after a failed restore', async () => {
    const exec = vi.fn(async () => ({ stdout: '[]' }));
    const manager = new MacDisplayModesManager(() => '/tools/input', exec);
    await expect(manager.set('20', '9', () => {
      throw new Error('DESKTOP_LEASE_EXPIRED');
    }, { restoringOriginal: true })).rejects.toThrow('DESKTOP_LEASE_EXPIRED');
    expect(exec).not.toHaveBeenCalled();
    await manager.set('20', '9', vi.fn(), { restoringOriginal: true });
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
