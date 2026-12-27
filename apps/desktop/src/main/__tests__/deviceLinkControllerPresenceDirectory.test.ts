import { describe, expect, it, vi } from 'vitest';

import { isDesktopPlatform, isMobilePlatform } from '../device-link/controllerPlatform';

import {
  applyControllerPresenceDirectorySnapshot,
  createControllerPresenceFreshnessTracker,
  markControllerPresenceFresh,
  isVerifiedControllerDataPath,
  projectDirectDataDeviceIds,
  resolveControllerPresence,
  runAuthoritativeBackgroundDirectoryRefresh,
  resetControllerPresenceFreshness,
} from '../device-link/controllerPresenceDirectory';

function createHarness() {
  const freshness = createControllerPresenceFreshnessTracker();
  const onlineByDevice = new Map<string, boolean>();
  const platformByDevice = new Map<string, string>();
  const nameByDevice = new Map<string, string>();
  const exchanged = vi.fn();
  const confirmed = vi.fn();
  const refused = vi.fn();
  const evidence = vi.fn();

  return {
    freshness,
    onlineByDevice,
    platformByDevice,
    nameByDevice,
    exchanged,
    confirmed,
    refused,
    evidence,
    markPresence(deviceId: string, online: boolean, platform: string) {
      markControllerPresenceFresh(freshness, deviceId);
      onlineByDevice.set(deviceId, online);
      platformByDevice.set(deviceId, platform);
    },
    apply(
      devices: Parameters<typeof applyControllerPresenceDirectorySnapshot>[0]['devices'],
      requestEpoch = freshness.epoch,
    ) {
      applyControllerPresenceDirectorySnapshot({
        devices,
        requestEpoch,
        selfDeviceId: 'self-device',
        freshness,
        getOnline: (deviceId) => onlineByDevice.get(deviceId),
        setOnline: (deviceId, online) => onlineByDevice.set(deviceId, online),
        forgetOnline: (deviceId) => onlineByDevice.delete(deviceId),
        setPlatform: (deviceId, platform) => {
          if (platform) platformByDevice.set(deviceId, platform);
          else platformByDevice.delete(deviceId);
        },
        setName: (deviceId, name) => nameByDevice.set(deviceId, name),
        shouldNotifyPeerOnline: ({ online, platform }) =>
          online &&
          platform !== null &&
          ['darwin', 'win32', 'linux', 'ios', 'android'].includes(platform),
        onPeerBecameOnline: exchanged,
        onPeerControlEnabled: confirmed,
        onPeerControlDisabled: refused,
        onPeerControlEvidence: evidence,
      });
    },
  };
}

describe('controller presence directory snapshot', () => {
  it('separates raw online control evidence from the retained display projection', () => {
    const h = createHarness();
    h.apply([
      { deviceId: 'enabled', online: true, remoteControlEnabled: true, platform: 'darwin' },
      { deviceId: 'disabled', online: true, remoteControlEnabled: false, platform: 'darwin' },
      { deviceId: 'offline', online: false, remoteControlEnabled: false, platform: 'darwin' },
    ]);
    expect(h.confirmed).toHaveBeenCalledWith('enabled');
    expect(h.refused).toHaveBeenCalledWith('disabled');
    expect(h.evidence).toHaveBeenCalledWith('enabled', { online: true, enabled: true });
    expect(h.evidence).toHaveBeenCalledWith('disabled', { online: true, enabled: false });
    expect(h.evidence).toHaveBeenCalledWith('offline', { online: false });
  });

  it('ignores a late directory update after newer live control evidence', () => {
    const h = createHarness();
    const epoch = h.freshness.epoch;
    h.markPresence('peer', true, 'web');
    h.apply([{ deviceId: 'peer', online: true, remoteControlEnabled: true, platform: 'darwin' }], epoch);
    expect(h.confirmed).not.toHaveBeenCalled();
    expect(h.evidence).not.toHaveBeenCalled();
  });

  it.each(['newer', 'generation', 'owner', 'offline', 'partial', 'valid'])(
    'applies only complete, current background directory results (%s)', async scenario => {
      let owner = 'a';
      const onAuthoritativeResult = vi.fn();
      const ok = await runAuthoritativeBackgroundDirectoryRefresh({
        fetchDirectory: async () => {
          if (scenario === 'owner') owner = 'b';
          return { devices: [{ deviceId: 'desktop' }], partial: scenario === 'partial' };
        },
        getOwnerScope: () => owner,
        isGenerationStale: () => scenario === 'generation',
        isSuperseded: () => scenario === 'newer',
        isLinkOnline: () => scenario !== 'offline',
        onAuthoritativeResult,
      });
      expect(ok).toBe(scenario === 'valid');
      expect(onAuthoritativeResult).toHaveBeenCalledTimes(scenario === 'valid' ? 1 : 0);
    },
  );

  it.each([
    ['keeps a known usable group path', { online: false, remoteControlEnabled: true }, true, true,
      { directOnline: true, online: true, available: true }],
    ['does not revive a relay-only peer', { online: false, remoteControlEnabled: true }, false, true,
      { directOnline: false, online: false, available: false }],
    ['honors an explicit online control-off report', { online: true, remoteControlEnabled: false }, true, true,
      { directOnline: false, online: true, available: false }],
    ['keeps an offline mask available only from prior verified control', { online: false, remoteControlEnabled: false }, true, true,
      { directOnline: true, online: true, available: true }],
    ['keeps a previously refused peer unavailable while offline', { online: false, remoteControlEnabled: false }, true, false,
      { directOnline: true, online: true, available: false }],
    ['treats an authenticated retained path as prior control evidence', { online: false, remoteControlEnabled: true }, true, undefined,
      { directOnline: true, online: true, available: true }],
    ['allows a freshly controllable peer to recover', { online: true, remoteControlEnabled: true }, false, false,
      { directOnline: false, online: true, available: true }],
  ] as const)('%s', (_name, snapshot, retained, previous, expected) => {
    expect(resolveControllerPresence(snapshot, retained, previous)).toEqual(expected);
  });


  it.each([
    ['healthy relay data path', { linkStatus: 'online' as const, linkReady: true, offlineDirect: false,
      presenceAvailable: true, revoked: false, locallyDisabled: false }, true],
    ['unknown presence', { linkStatus: 'online' as const, linkReady: true, offlineDirect: false,
      presenceAvailable: undefined, revoked: false, locallyDisabled: false }, false],
    ['explicit control-off', { linkStatus: 'online' as const, linkReady: true, offlineDirect: false,
      presenceAvailable: false, revoked: false, locallyDisabled: false }, false],
    ['incomplete link handshake', { linkStatus: 'online' as const, linkReady: false, offlineDirect: false,
      presenceAvailable: true, revoked: false, locallyDisabled: false }, false],
    ['connecting without retained direct', { linkStatus: 'connecting' as const, linkReady: true, offlineDirect: false,
      presenceAvailable: true, revoked: false, locallyDisabled: false }, false],
    ['retained offline direct path', { linkStatus: 'connecting' as const, linkReady: true, offlineDirect: true,
      presenceAvailable: true, revoked: false, locallyDisabled: false }, true],
    ['revoked target', { linkStatus: 'online' as const, linkReady: true, offlineDirect: false,
      presenceAvailable: true, revoked: true, locallyDisabled: false }, false],
    ['locally disabled target', { linkStatus: 'online' as const, linkReady: true, offlineDirect: false,
      presenceAvailable: true, revoked: false, locallyDisabled: true }, false],
  ] as const)('%s', (_name, proof, expected) => {
    expect(isVerifiedControllerDataPath(proof)).toBe(expected);
  });

  it('reports direct readiness only for ordinary targets with a verified data path', () => {
    expect(projectDirectDataDeviceIds(['verified', 'denied', 'share:guest'], id => id === 'verified'))
      .toEqual(['verified']);
  });


  it('冷启动时从目录初始化已在线桌面并触发一次词典握手', () => {
    const h = createHarness();

    h.apply([
      {
        deviceId: 'peer-desktop',
        name: 'Database Name',
        selfName: 'MacBook Pro',
        online: true,
        platform: 'darwin',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
    expect(h.platformByDevice.get('peer-desktop')).toBe('darwin');
    expect(h.nameByDevice.get('peer-desktop')).toBe('MacBook Pro');
    expect(h.exchanged).toHaveBeenCalledWith('peer-desktop', 'darwin');
  });

  it('桌面后上线时从目录恢复网页控制端，且不启动原生手机或桌面词典同步', () => {
    const h = createHarness();
    h.apply([{ deviceId: 'peer-web', online: true, platform: 'web' }]);

    const platform = h.platformByDevice.get('peer-web');
    expect(h.onlineByDevice.get('peer-web')).toBe(true);
    expect(platform).toBe('web');
    expect(isDesktopPlatform(platform)).toBe(false);
    expect(isMobilePlatform(platform)).toBe(false);
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('网页控制端切换连接代后只采纳当前目录，拒绝更早请求的快照', () => {
    const h = createHarness();
    h.markPresence('peer-web', true, 'web');
    const previousRequestEpoch = h.freshness.epoch;
    resetControllerPresenceFreshness(h.freshness);
    h.onlineByDevice.clear();
    h.platformByDevice.clear();
    h.apply([{ deviceId: 'peer-web', online: true, platform: 'web' }]);
    expect(h.platformByDevice.get('peer-web')).toBe('web');
    h.markPresence('peer-web', false, 'web');
    h.apply([{ deviceId: 'peer-web', online: true, platform: 'web' }], previousRequestEpoch);

    expect(h.onlineByDevice.get('peer-web')).toBe(false);
    expect(h.platformByDevice.get('peer-web')).toBe('web');
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('排除本机和离线设备，桌面与手机重复目录都不重复制造上线边沿', () => {
    const h = createHarness();
    const devices = [
      { deviceId: 'self-device', online: true, platform: 'darwin', isSelf: true },
      { deviceId: 'peer-phone', online: true, platform: 'ios', isSelf: false },
      { deviceId: 'peer-offline', online: false, platform: 'win32', isSelf: false },
      { deviceId: 'peer-desktop', online: true, platform: 'linux', isSelf: false },
    ];

    h.apply(devices);
    h.apply(devices);

    expect(h.exchanged).toHaveBeenCalledTimes(2);
    expect(h.exchanged).toHaveBeenCalledWith('peer-phone', 'ios');
    expect(h.exchanged).toHaveBeenCalledWith('peer-desktop', 'linux');
    expect(h.onlineByDevice.get('peer-phone')).toBe(true);
    expect(h.onlineByDevice.get('peer-offline')).toBe(false);
    expect(h.onlineByDevice.has('self-device')).toBe(false);
  });

  it('请求期间到达的实时 presence 优先，不被在途旧目录覆盖', () => {
    const h = createHarness();
    const requestEpoch = h.freshness.epoch;

    markControllerPresenceFresh(h.freshness, 'peer-desktop');
    h.onlineByDevice.set('peer-desktop', false);
    h.platformByDevice.set('peer-desktop', 'win32');
    h.nameByDevice.set('peer-desktop', 'Live Name');
    h.apply(
      [
        {
          deviceId: 'peer-desktop',
          name: 'Stale Name',
          online: true,
          platform: 'darwin',
          isSelf: false,
        },
      ],
      requestEpoch,
    );

    expect(h.onlineByDevice.get('peer-desktop')).toBe(false);
    expect(h.platformByDevice.get('peer-desktop')).toBe('win32');
    expect(h.nameByDevice.get('peer-desktop')).toBe('Live Name');
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('首次看到的在线目录项缺平台时保持未知，让后续真实 presence 仍能触发上线', () => {
    const h = createHarness();

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: null,
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.has('peer-desktop')).toBe(false);
    expect(h.platformByDevice.has('peer-desktop')).toBe(false);
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('在线目录项的平台不受支持时保持未知，后续规范平台仍能形成上线边沿', () => {
    const h = createHarness();

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: 'legacy-desktop',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.has('peer-desktop')).toBe(false);
    expect(h.platformByDevice.has('peer-desktop')).toBe(false);
    expect(h.exchanged).not.toHaveBeenCalled();

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: 'darwin',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
    expect(h.platformByDevice.get('peer-desktop')).toBe('darwin');
    expect(h.exchanged).toHaveBeenCalledWith('peer-desktop', 'darwin');
  });

  it.each([null, 'legacy-desktop'])(
    '后续在线目录项平台为 %s 时保留可信状态，明确离线后再清除',
    (incompletePlatform) => {
      const h = createHarness();

      h.apply([
        {
          deviceId: 'peer-desktop',
          online: true,
          platform: 'darwin',
          isSelf: false,
        },
      ]);
      h.apply([
        {
          deviceId: 'peer-desktop',
          online: true,
          platform: incompletePlatform,
          isSelf: false,
        },
      ]);

      expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
      expect(h.platformByDevice.get('peer-desktop')).toBe('darwin');
      expect(h.exchanged).toHaveBeenCalledTimes(1);

      h.apply([
        {
          deviceId: 'peer-desktop',
          online: false,
          platform: incompletePlatform,
          isSelf: false,
        },
      ]);

      expect(h.onlineByDevice.get('peer-desktop')).toBe(false);
      expect(h.platformByDevice.has('peer-desktop')).toBe(false);
      expect(h.exchanged).toHaveBeenCalledTimes(1);
    },
  );

  it('在线目录项缺平台时不清除实时 presence 已确认的在线状态与平台', () => {
    const h = createHarness();
    h.markPresence('peer-desktop', true, 'darwin');

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: null,
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
    expect(h.platformByDevice.get('peer-desktop')).toBe('darwin');
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('目录离线快照不把实时 presence 已确认的在线设备降级', () => {
    const h = createHarness();
    h.markPresence('peer-desktop', true, 'darwin');

    h.apply([
      {
        deviceId: 'peer-desktop',
        selfName: 'Directory Name',
        online: false,
        platform: 'win32',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
    expect(h.platformByDevice.get('peer-desktop')).toBe('darwin');
    expect(h.nameByDevice.get('peer-desktop')).toBe('Directory Name');
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('目录在线快照不把实时 presence 已确认的离线设备升级', () => {
    const h = createHarness();
    h.markPresence('peer-desktop', false, 'win32');

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: 'darwin',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(false);
    expect(h.platformByDevice.get('peer-desktop')).toBe('win32');
    expect(h.exchanged).not.toHaveBeenCalled();
  });

  it('实时 presence 到达前，后续目录快照持续更新状态并只在上线边沿握手', () => {
    const h = createHarness();

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: false,
        platform: 'win32',
        isSelf: false,
      },
    ]);
    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: 'darwin',
        isSelf: false,
      },
    ]);
    h.apply([
      {
        deviceId: 'peer-desktop',
        online: true,
        platform: 'darwin',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
    expect(h.platformByDevice.get('peer-desktop')).toBe('darwin');
    expect(h.exchanged).toHaveBeenCalledTimes(1);
    expect(h.exchanged).toHaveBeenCalledWith('peer-desktop', 'darwin');

    h.apply([
      {
        deviceId: 'peer-desktop',
        online: false,
        platform: 'win32',
        isSelf: false,
      },
    ]);

    expect(h.onlineByDevice.get('peer-desktop')).toBe(false);
    expect(h.platformByDevice.get('peer-desktop')).toBe('win32');
    expect(h.exchanged).toHaveBeenCalledTimes(1);
  });

  it('连接代重置后允许新目录重新初始化同一设备', () => {
    const h = createHarness();
    const oldRequestEpoch = h.freshness.epoch;
    markControllerPresenceFresh(h.freshness, 'peer-desktop');
    resetControllerPresenceFreshness(h.freshness);

    h.apply(
      [
        {
          deviceId: 'peer-desktop',
          online: true,
          platform: 'darwin',
          isSelf: false,
        },
      ],
      oldRequestEpoch + 2,
    );

    expect(h.onlineByDevice.get('peer-desktop')).toBe(true);
    expect(h.exchanged).toHaveBeenCalledWith('peer-desktop', 'darwin');
  });
});
