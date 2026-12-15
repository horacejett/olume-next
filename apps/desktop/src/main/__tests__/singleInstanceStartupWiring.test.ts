import { describe, expect, it, vi } from 'vitest';
import { createDesktopReadyInitializer } from '../desktopStartupLifecycle';
import { runSingleInstanceStartupGate } from '../singleInstanceStartupGate';

describe('desktop startup admission', () => {
  it.each([
    { readyFirst: true, locked: true, count: 1 },
    { readyFirst: false, locked: true, count: 1 },
    { readyFirst: true, locked: false, count: 0 },
    { readyFirst: false, locked: false, count: 0 },
  ])('readyFirst=$readyFirst locked=$locked', async ({ readyFirst, locked, count }) => {
    const ready = Promise.withResolvers<void>();
    const app = { whenReady: () => ready.promise };
    const initialize = vi.fn(async () => {});
    if (readyFirst) ready.resolve();
    const gate = runSingleInstanceStartupGate({
      shouldRequestLock: true,
      isPackaged: true,
      acquireLock: () => locked,
      onLockAcquired: vi.fn(),
      onLockRejected: vi.fn(),
      initStartupDiagnostics: vi.fn(),
      shouldDeliverVersionOpenEvents: () => true,
      deliverVersionOpenEvents: vi.fn(),
      runColdStartLaunchAction: vi.fn(),
      registerPackagedOsIntegrations: vi.fn(),
    });
    const start = createDesktopReadyInitializer(app, gate.shouldRunAppReady, initialize);
    const initialized = start();
    expect(start()).toBe(initialized);
    if (!readyFirst) {
      await Promise.resolve();
      expect(initialize).not.toHaveBeenCalled();
      ready.resolve();
    }
    await initialized;
    expect(initialize).toHaveBeenCalledTimes(count);
  });
});
