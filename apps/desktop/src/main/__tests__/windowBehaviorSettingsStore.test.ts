import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const userData = vi.hoisted(() => ({ dir: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => userData.dir),
  },
}));

vi.mock('../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: {
    child: () => ({
      info: vi.fn(),
      warn: vi.fn(),
    }),
  },
}));

import { isAwayGuardSupportedPlatform } from '../../shared/awayGuard';
import { __testing } from '../window-behavior-settings-store';

describe('window behavior settings store', () => {
  it('asks for a Windows close behavior until the user chooses one', () => {
    expect(__testing.normalize(undefined).windowsCloseBehavior).toBeNull();
    expect(__testing.normalize({}).windowsCloseBehavior).toBeNull();
  });

  it('asks for a Linux close behavior until the user chooses one', () => {
    expect(__testing.normalize(undefined).linuxCloseBehavior).toBeNull();
    expect(__testing.normalize({}).linuxCloseBehavior).toBeNull();
  });

  it.each(['tray', 'quit'] as const)('accepts the %s Windows close behavior', (behavior) => {
    expect(__testing.normalize({ windowsCloseBehavior: behavior }).windowsCloseBehavior).toBe(
      behavior,
    );
  });

  it.each(['minimize', 'quit'] as const)('accepts the %s Linux close behavior', (behavior) => {
    expect(__testing.normalize({ linuxCloseBehavior: behavior }).linuxCloseBehavior).toBe(behavior);
  });

  it('rejects invalid persisted close behaviors', () => {
    expect(__testing.normalize({ windowsCloseBehavior: 'hide' }).windowsCloseBehavior).toBeNull();
    expect(__testing.normalize({ linuxCloseBehavior: 'tray' }).linuxCloseBehavior).toBeNull();
  });

  it('defaults the away guard appearance to the original screen and persists a chosen appearance', async () => {
    expect(__testing.normalize(undefined).awayGuardAppearance).toBe('default');
    expect(__testing.normalize({}).awayGuardAppearance).toBe('default');
    expect(__testing.normalize({ awayGuardAppearance: 'black' }).awayGuardAppearance).toBe('black');
    expect(__testing.normalize({ awayGuardAppearance: 'default' }).awayGuardAppearance).toBe('default');
    expect(__testing.normalize({ awayGuardAppearance: 'custom' }).awayGuardAppearance).toBe('default');
    userData.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-window-behavior-'));
    try {
      const store = await import('../window-behavior-settings-store');
      expect(store.readWindowBehaviorSettings().awayGuardAppearance).toBe('default');
      store.writeAwayGuardAppearance('black');
      expect(store.readWindowBehaviorSettings().awayGuardAppearance).toBe('black');
      store.writeAwayGuardAppearance('default');
      expect(store.readWindowBehaviorSettings().awayGuardAppearance).toBe('default');
    } finally {
      fs.rmSync(userData.dir, { recursive: true, force: true });
    }
  });

  it('defaults to off and ignores unknown values without enabling another platform', () => {
    expect(__testing.normalize({})).toMatchObject({
      awayGuard: false, awayGuardAppearance: 'default', awayGuardDelaySeconds: null,
    });
    expect(__testing.normalize({ awayGuard: 'true', awayGuardDelaySeconds: 0 })).toMatchObject({
      awayGuard: false, awayGuardDelaySeconds: null,
    });
    for (const value of [30, 60, 120, 300]) {
      expect(__testing.normalize({ awayGuardDelaySeconds: value }).awayGuardDelaySeconds).toBe(value);
    }
    expect(isAwayGuardSupportedPlatform('darwin', '23.0.0')).toBe(true);
    expect(isAwayGuardSupportedPlatform('darwin', '22.6.0')).toBe(false);
    expect(isAwayGuardSupportedPlatform('win32', '23.0.0')).toBe(false);
    expect(isAwayGuardSupportedPlatform('linux', '23.0.0')).toBe(false);
  });

  it('preserves existing window preferences and keeps away settings device-local in both directions', async () => {
    userData.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-window-behavior-'));
    try {
      const legacy = { swallowActivationClick: true, windowsCloseBehavior: 'tray', linuxCloseBehavior: 'quit' };
      const file = path.join(userData.dir, 'window-behavior-settings.json');
      fs.writeFileSync(file, JSON.stringify(legacy));
      const store = await import('../window-behavior-settings-store');
      expect(store.readWindowBehaviorSettings()).toMatchObject({ ...legacy, awayGuard: false });
      expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(legacy));

      store.writeAwayGuard(true);
      store.writeAwayGuardAppearance('black');
      store.writeAwayGuardDelay(120);
      const local = { awayGuard: true, awayGuardAppearance: 'black', awayGuardDelaySeconds: 120 };
      expect(store.readWindowBehaviorSettings()).toMatchObject({ ...legacy, ...local });
      expect(store.windowBehaviorPortableSettings.readCustomized()).toEqual(legacy);
      const imported = { awayGuard: false, awayGuardAppearance: 'default', awayGuardDelaySeconds: 30 };
      expect(await store.windowBehaviorPortableSettings.applyPatch(() => imported)).toBe(false);
      expect(await store.windowBehaviorPortableSettings.applyPatch(() => ({
        ...imported, windowsCloseBehavior: 'quit',
      }))).toBe(true);
      expect(store.readWindowBehaviorSettings()).toMatchObject({
        ...legacy, windowsCloseBehavior: 'quit', ...local,
      });
    } finally {
      fs.rmSync(userData.dir, { recursive: true, force: true });
    }
  });
});
