import { SETUP_SNAPSHOT_CHANNEL, SETUP_TRANSFER_CHANNEL } from '@cindy/device-link';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron-store', () => ({ default: class {} }));
vi.mock('electron', () => ({
  app: { getAppPath: () => '/tmp/olume-test/app', getPath: () => '/tmp/olume-test', getVersion: () => '0.0.0-test' },
  powerSaveBlocker: { start: () => 0, stop: () => {}, isStarted: () => false },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
}));
vi.mock('../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../device-link/settings-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../device-link/settings-store')>()),
  readDeviceLinkSettings: () => ({ remoteControlEnabled: true, keepAwake: false, revokedControllers: [], disabledControlDeviceIds: [] }),
}));

import { __testing as dispatch, runInvoke } from '../../device-link/dispatch';
import { __testing as registry } from '../../device-link/invoke-registry';

afterEach(() => {
  registry.reset();
  dispatch.reset();
});

describe('setup migration before desktop admission is wired', () => {
  it.each([SETUP_SNAPSHOT_CHANNEL, SETUP_TRANSFER_CHANNEL])('blocks %s before any handler runs', async channel => {
    const handler = vi.fn();
    registry.register(channel, handler);
    await expect(runInvoke('same-account-computer', { channel, args: [{ action: 'caps' }] }))
      .resolves.toMatchObject({ ok: false, error: { code: 'CHANNEL_NOT_ALLOWED' } });
    expect(handler).not.toHaveBeenCalled();
  });
});
