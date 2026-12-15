import { afterEach, expect, it, vi } from 'vitest';
import { ConnectionRetry, withConnectionRetryGuard } from '../connectionRetry.js';

afterEach(() => { vi.useRealTimers(); });

it('checks the original instance before scheduling and dispatch while leaving unguarded timers alone', async () => {
  vi.useFakeTimers();
  let current = false;
  const random = vi.fn(() => 0);
  const retry = vi.fn();
  const timer = withConnectionRetryGuard(() => { if (!current) throw Error('retired'); }, () => new ConnectionRetry({ random }));
  timer.schedule(retry);
  expect(random).not.toHaveBeenCalled();
  current = true;
  timer.schedule(retry);
  expect(random).toHaveBeenCalledOnce();
  current = false;
  new ConnectionRetry().schedule(retry);
  await vi.advanceTimersByTimeAsync(1200);
  expect(retry).toHaveBeenCalledOnce();
});
