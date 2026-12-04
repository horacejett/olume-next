import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron-store', () => ({ default: class {} }));
vi.mock('electron', () => ({
  app: { getAppPath: () => '/tmp/olume-test/app', getPath: () => '/tmp/olume-test', getVersion: () => '0.0.0-test' },
  powerSaveBlocker: { start: () => 0, stop: () => {}, isStarted: () => false },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
}));
vi.mock('../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
const revokedControllers = vi.hoisted(() => [] as string[]);
vi.mock('../settings-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-store')>()),
  readDeviceLinkSettings: () => ({ remoteControlEnabled: true, keepAwake: false, revokedControllers, disabledControlDeviceIds: [] }),
}));

import { applyControllerPresenceDirectorySnapshot, createControllerPresenceFreshnessTracker, markControllerPresenceFresh, resetControllerPresenceFreshness } from '../controllerPresenceDirectory';
import { clearControllerPlatforms, setControllerPlatform } from '../controllerPlatform';
import { __testing as dispatch, runInvoke } from '../dispatch';
import { __testing as registry } from '../invoke-registry';
import { runDeviceLinkInvokeContext, supportsOriginalAudioAttachments } from '../invoke-context';
import { MAKER_INVOKE } from '../../maker-ipc/channels';

const deviceId = 'h5-fixture';
const channel = MAKER_INVOKE.GET_CAPABILITIES;
const request = { channel, args: ['claude-code'] };

beforeEach(() => {
  dispatch.reset();
  registry.reset();
  registry.register(channel, () => ({ supportsOriginalAudioAttachments: supportsOriginalAudioAttachments() }));
});

afterEach(() => {
  revokedControllers.length = 0;
  clearControllerPlatforms();
  registry.reset();
  dispatch.reset();
});

describe('desktop original audio capability over DeviceLink', () => {
  it('advertises for both realtime presence and directory recovery after desktop reconnect', async () => {
    const freshness = createControllerPresenceFreshnessTracker();
    setControllerPlatform(deviceId, 'web');
    markControllerPresenceFresh(freshness, deviceId);
    await expect(runInvoke(deviceId, request)).resolves.toMatchObject({ ok: true, result: { supportsOriginalAudioAttachments: true } });

    resetControllerPresenceFreshness(freshness);
    clearControllerPlatforms();
    await expect(runInvoke(deviceId, request)).resolves.toMatchObject({ ok: true, result: { supportsOriginalAudioAttachments: false } });
    const directory = [{ deviceId, online: true, platform: 'web' }];
    applyControllerPresenceDirectorySnapshot({
      devices: directory,
      requestEpoch: freshness.epoch,
      selfDeviceId: 'desktop-fixture',
      freshness,
      getOnline: () => undefined,
      setOnline: vi.fn(),
      forgetOnline: vi.fn(),
      setPlatform: setControllerPlatform,
      setName: vi.fn(),
      shouldNotifyPeerOnline: () => false,
      onPeerBecameOnline: vi.fn(),
    });
    for (const agent of ['claude-code', 'codex', 'pi']) {
      await expect(runInvoke(deviceId, { channel, args: [agent] })).resolves
        .toMatchObject({ ok: true, result: { supportsOriginalAudioAttachments: true } });
    }
  });

  it('retains revocation and leaves native and shared task callers outside the recording format', async () => {
    setControllerPlatform(deviceId, 'web');
    revokedControllers.push(deviceId);
    await expect(runInvoke(deviceId, request)).resolves.toMatchObject({ ok: false, error: { code: 'ACCESS_REVOKED' } });
    setControllerPlatform('native-fixture', 'ios');
    await expect(runInvoke('native-fixture', request)).resolves.toMatchObject({ ok: true, result: { supportsOriginalAudioAttachments: false } });
    expect(runDeviceLinkInvokeContext({
      channel,
      controllerDeviceId: deviceId,
      controllerPlatform: 'web',
      sharedTask: {
        author: { sharedTaskId: 'shared-fixture', sessionId: 'task-fixture', memberId: 'guest-fixture', accountId: 'guest-account', displayName: 'Guest' },
        isCurrent: () => true,
        authorize: () => true,
      },
    }, supportsOriginalAudioAttachments)).toBe(false);
  });
});
