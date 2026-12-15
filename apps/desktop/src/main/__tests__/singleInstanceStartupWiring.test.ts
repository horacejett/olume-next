import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createDesktopReadyInitializer } from '../desktopStartupLifecycle';
import { runSingleInstanceStartupGate } from '../singleInstanceStartupGate';

const bootstrap = readFileSync(new URL('../bootstrap-electron.ts', import.meta.url), 'utf8');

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

  it('keeps launch, OS integration, ready, activation and quit handling behind admission', () => {
    const start = bootstrap.indexOf('const startupGate = runSingleInstanceStartupGate({');
    const gate = bootstrap.slice(start, bootstrap.indexOf('const createWindow =', start));
    expect(start).toBeGreaterThan(0);
    expect(bootstrap).not.toContain('initStartupDiagnostics();');
    expect(gate).toContain('initStartupDiagnostics,');
    expect(gate).toMatch(/deliverVersionOpenEvents:.*\{\s*registerStartupOpenEvents\(\);\s*deliverCindyVersionOpenEvents\(\);/);
    expect(gate).toMatch(/registerPackagedOsIntegrations:[\s\S]*registerDeepLinkProtocol\(\)/);
    expect(gate).toMatch(/onLockAcquired:[\s\S]*app\.on\('second-instance'/);
    expect(gate).toMatch(/runColdStartLaunchAction:[\s\S]*findDeepLinkInArgv\(process.argv\)/);
    expect(bootstrap).toContain('createDesktopReadyInitializer(app, startupGate.shouldRunAppReady, initializeReadyDesktop)');
    expect(bootstrap).toMatch(/if \(startupGate.canRunPrimaryLifecycle\) \{\s*installQuitHandler\(/);
    expect(bootstrap).toMatch(/app\.on\('activate', \(\) => \{\s*if \(!startupGate.canRunPrimaryLifecycle\) return;/);
  });
});

it.each(['../index.ts', '../cindy-make/versionStartup.ts'])('uses the configured brand for %s startup diagnostics', (file) => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  expect(source).not.toMatch(/\[cindy\]/i);
  expect(source).toContain('[${BRAND_NAME}]');
});
