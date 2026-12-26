import { describe, expect, it, vi } from 'vitest';
import { DL_HISTORY_QUERY_CHANNEL, DeviceLinkError, type InvokeResultPayload } from '@cindy/device-link';
import { XdtHelperToolRegistry, registerListTasksTool, historyPayload } from '@cindy/mcps';
import type { DeviceLinkDeviceView } from '../../../shared/deviceLinkIpc.js';
import {
  createDesktopHostDevicesReader,
  createHistoryRemoteDeps,
  isHostDevicesSessionBlocked,
  projectHostDevices,
} from '../historyDevices.js';

function device(id: string, changes: Partial<DeviceLinkDeviceView> = {}): DeviceLinkDeviceView {
  return {
    deviceId: id,
    name: id,
    platform: 'darwin',
    appVersion: null,
    lastSeenAt: null,
    online: true,
    busy: false,
    remoteControlEnabled: true,
    controlEnabled: true,
    isSelf: false,
    ...changes,
  };
}
function setup(devices: DeviceLinkDeviceView[] = []) {
  const invoke = vi.fn(async (): Promise<InvokeResultPayload> => ({
    ok: true as const,
    result: { ok: true, sessions: [], hasMore: false, nextCursor: null },
  }));
  const getLocalDeviceId = vi.fn((): string | null => 'origin');
  let owner = 1;
  const captureAccess = () => {
    const captured = owner;
    return () => {
      if (captured !== owner) throw new Error('Owner changed');
    };
  };
  const listDevices = vi.fn(async () => ({ devices }));
  return {
    invoke,
    listDevices,
    changeOwner: () => owner++,
    getLocalDeviceId,
    remote: createHistoryRemoteDeps({ invoke, listDevices, captureAccess, getLocalDeviceId }),
  };
}
describe('desktop history discovery/transport', () => {
  it('includes local and candidate desktops with explicit disabled/offline reasons, excluding phones', async () => {
    const s = setup([
      device('self', { isSelf: true }),
      device('mac', { app: 'cindy' }),
      device('other-app', { app: 'other-client' }),
      device('local'), device('all'), device('other::mac'), device(' mac '),
      device('phone-harmony', { platform: 'harmonyos' }),
      device('h5', { platform: 'web', remoteControlEnabled: false }),
      device('phone', { platform: 'ios' }),
      device('disabled', { controlEnabled: false }),
      device('sleeping', { online: false }),
    ]);
    expect(await s.remote.listDevices()).toEqual([
      { deviceId: 'local', deviceName: 'self', local: true, available: true },
      { deviceId: 'mac', deviceName: 'mac', local: false, available: true },
      {
        deviceId: 'disabled',
        deviceName: 'disabled',
        local: false,
        available: false,
        unavailableReason: 'REMOTE_DISABLED',
      },
      {
        deviceId: 'sleeping',
        deviceName: 'sleeping',
        local: false,
        available: false,
        unavailableReason: 'REMOTE_DEVICE_OFFLINE',
      },
    ]);
    expect(s.invoke).not.toHaveBeenCalled();
  });
  it('keeps local available even before the relay registers this host', async () => {
    expect(await setup().remote.listDevices()).toEqual([
      { deviceId: 'local', deviceName: 'Local', local: true, available: true },
    ]);
  });
  it('跨机查询本任务派出的收件箱任务时限定来源设备，断开后不复用旧标识', async () => {
    const s = setup([device('studio')]);
    const registry = new XdtHelperToolRegistry();
    const listTasks = vi.fn();
    registerListTasksTool(registry, {
      history: {
        remote: s.remote, listTasks, listWorkdirs: vi.fn(), listSessions: vi.fn(),
        getMessages: vi.fn(), searchChatHistory: vi.fn(),
      },
      getSessionContext: () => ({ sessionId: 'caller', agentKind: 'claude-code', workingDir: '/repo' }),
    });
    const query = async () => historyPayload(await registry.call('list_tasks', {
      device: 'studio', view: 'inbox', scope: 'mine',
    }));
    s.invoke.mockResolvedValueOnce({ ok: true, result: { ok: true, tasks: [{ id: 'work' }] } });
    expect(await query()).toMatchObject({ partial: false, groups: [{ tasks: [{ id: 'studio::work' }] }] });
    expect(s.invoke).toHaveBeenCalledExactlyOnceWith(
      'studio', DL_HISTORY_QUERY_CHANNEL,
      [{ tool: 'list_tasks', args: { device: 'local', view: 'inbox', limit: 30, origin_session_id: 'origin::caller' } }],
      { preSend: expect.any(Function) },
    );
    s.getLocalDeviceId.mockReturnValue(null);
    expect(await query()).toMatchObject({ partial: true, groups: [{ errorCode: 'REMOTE_UNAVAILABLE' }] });
    expect(s.invoke).toHaveBeenCalledOnce();
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('uses the read-only channel and preserves source pagination', async () => {
    const s = setup();
    expect(await s.remote.query('mac', 'list_sessions', { limit: 5 })).toMatchObject({ ok: true });
    expect(s.invoke).toHaveBeenCalledWith(
      'mac',
      DL_HISTORY_QUERY_CHANNEL,
      [{ tool: 'list_sessions', args: { limit: 5 } }],
      { preSend: expect.any(Function) },
    );
  });
  it.each([
    ['CHANNEL_NOT_ALLOWED', 'REMOTE_UNSUPPORTED'],
    ['ACCESS_REVOKED', 'REMOTE_ACCESS_REVOKED'],
    ['DEVICE_OFFLINE', 'REMOTE_DEVICE_OFFLINE'],
    ['INVOKE_TIMEOUT', 'REMOTE_TIMEOUT'],
    ['PAYLOAD_TOO_LARGE', 'REMOTE_PAYLOAD_TOO_LARGE'],
  ] as const)('reports %s without retries or local fallback', async (code, expected) => {
    const s = setup();
    s.invoke.mockResolvedValueOnce({ ok: false, error: { code, message: 'Unavailable' } });
    expect(await s.remote.query('mac', 'search_chat_history', { query: 'x' })).toMatchObject({
      ok: false,
      errorCode: expected,
    });
    expect(s.invoke).toHaveBeenCalledTimes(1);
  });
  it('maps thrown transport errors and rejects malformed responses', async () => {
    const s = setup();
    s.invoke.mockRejectedValueOnce(new DeviceLinkError('ACCESS_REVOKED', 'revoked'));
    expect(await s.remote.query('mac', 'list_sessions', {})).toMatchObject({
      errorCode: 'REMOTE_ACCESS_REVOKED',
    });
    s.invoke.mockResolvedValueOnce({ ok: true, result: [] });
    expect(await s.remote.query('mac', 'list_sessions', {})).toMatchObject({
      errorCode: 'REMOTE_INVALID_RESPONSE',
    });
  });
  it('旧设备未提供收件箱查询时识别能力缺失，保留其他参数错误', async () => {
    const s = setup();
    s.invoke.mockResolvedValueOnce({
      ok: false,
      error: { code: 'IPC_ERROR', message: '[INVALID_PARAMS] Unsupported history query' },
    });
    expect(await s.remote.query('mac', 'list_tasks', { view: 'inbox' })).toMatchObject({
      ok: false,
      errorCode: 'REMOTE_UNSUPPORTED',
    });
    s.invoke.mockResolvedValueOnce({
      ok: false,
      error: { code: 'IPC_ERROR', message: '[INVALID_PARAMS] Invalid cursor' },
    });
    expect(await s.remote.query('mac', 'list_tasks', { view: 'inbox' })).toMatchObject({
      ok: false,
      errorCode: 'INVALID_ARGS',
    });
  });
  it('rejects discovery and late query replies across account changes', async () => {
    const s = setup();
    s.listDevices.mockImplementationOnce(async () => {
      s.changeOwner();
      return { devices: [] };
    });
    await expect(s.remote.listDevices()).rejects.toThrow('Owner changed');
    s.invoke.mockImplementationOnce(async () => {
      s.changeOwner();
      return { ok: true, result: { ok: true, sessions: [], hasMore: false, nextCursor: null } };
    });
    await expect(s.remote.query('mac', 'list_sessions', {})).rejects.toThrow('Owner changed');
  });

  // Cindy v0.1.198 原测，和既有历史查询共用同一份授权设备目录。
  it('projects host_devices entries with online and remote availability flags, excluding mobile controllers and unrelated apps', () => {
    expect(projectHostDevices([
      device('self', { isSelf: true, online: false }),
      device('mac', { app: 'olume' }),
      device('phone-android', { platform: 'android' }),
      device('phone-harmony', { platform: 'harmonyos' }),
      device('h5', { platform: 'web', remoteControlEnabled: false }),
      device('other-app', { app: 'other-client' }),
      device('disabled', { remoteControlEnabled: false }),
      device('sleeping', { online: false }),
    ])).toEqual([
      { deviceId: 'local', deviceName: 'self', local: true, online: true, available: true },
      { deviceId: 'mac', deviceName: 'mac', local: false, online: true, available: true },
      {
        deviceId: 'disabled',
        deviceName: 'disabled',
        local: false,
        online: true,
        available: false,
        unavailableReason: 'REMOTE_DISABLED',
      },
      {
        deviceId: 'sleeping',
        deviceName: 'sleeping',
        local: false,
        online: false,
        available: false,
        unavailableReason: 'REMOTE_DEVICE_OFFLINE',
      },
    ]);
    expect(projectHostDevices([])).toEqual([
      { deviceId: 'local', deviceName: 'Local', local: true, online: true, available: true },
    ]);
  });

  it('enforces local fallback, shared-session TOCTOU checks, and owner-switch error mapping in createDesktopHostDevicesReader', async () => {
    let canUseDeviceLink = false;
    let boundaryPending = false;
    let sharedBlocked = false;
    let owner = 1;
    const listDevices = vi.fn(async () => [device('self', { isSelf: true }), device('studio')]);
    const reader = createDesktopHostDevicesReader({
      withAccountDataAccess: async (_sessionId, op) => {
        const assertCurrent = async () => {
          if (boundaryPending) throw new Error('Account changed');
        };
        await assertCurrent();
        const result = await op(assertCurrent);
        await assertCurrent();
        return result;
      },
      isSharedSessionBlocked: () => sharedBlocked,
      canUseDeviceLink: () => canUseDeviceLink,
      isBoundaryPending: () => boundaryPending,
      listDevices,
      captureRemoteAccess: () => {
        const captured = owner;
        return () => {
          if (captured !== owner) throw new Error('History owner changed');
        };
      },
    });

    expect(await reader({ sessionId: 's-local' })).toEqual({
      devices: [{ deviceId: 'local', deviceName: 'Local', local: true, online: true, available: true }],
      crossDeviceAvailable: false,
    });
    expect(listDevices).not.toHaveBeenCalled();

    canUseDeviceLink = true;
    expect(await reader({ sessionId: 's-local' })).toEqual({
      devices: [
        { deviceId: 'local', deviceName: 'self', local: true, online: true, available: true },
        { deviceId: 'studio', deviceName: 'studio', local: false, online: true, available: true },
      ],
      crossDeviceAvailable: true,
    });

    sharedBlocked = true;
    await expect(reader({ sessionId: 's-shared' })).rejects.toThrow('PERMISSION_DENIED');
    sharedBlocked = false;

    listDevices.mockImplementationOnce(async () => {
      sharedBlocked = true;
      return [device('self', { isSelf: true }), device('studio')];
    });
    await expect(reader({ sessionId: 's-raced' })).rejects.toThrow('PERMISSION_DENIED');
    sharedBlocked = false;

    listDevices.mockImplementationOnce(async () => {
      owner++;
      return [device('self', { isSelf: true }), device('studio')];
    });
    await expect(reader({ sessionId: 's-owner-switch' })).rejects.toThrow('PERMISSION_DENIED');

    listDevices.mockImplementationOnce(async () => {
      owner++;
      throw new Error('[DEVICE_LINK_NOT_CONNECTED] device directory account changed');
    });
    await expect(reader({ sessionId: 's-dir-switch' })).rejects.toThrow('PERMISSION_DENIED');

    listDevices.mockRejectedValueOnce(new Error('relay timeout'));
    await expect(reader({ sessionId: 's-net-err' })).rejects.toThrow('relay timeout');

    boundaryPending = true;
    await expect(reader({ sessionId: 's-boundary' })).rejects.toThrow('PERMISSION_DENIED');
    boundaryPending = false;

    const restrictedReader = createDesktopHostDevicesReader({
      withAccountDataAccess: async () => {
        throw new Error('Account data is unavailable for this task');
      },
      isSharedSessionBlocked: () => false,
      canUseDeviceLink: () => true,
      isBoundaryPending: () => false,
      listDevices,
    });
    await expect(restrictedReader({ sessionId: 's-restricted' })).rejects.toThrow('PERMISSION_DENIED');

    const degradedReader = createDesktopHostDevicesReader({
      withAccountDataAccess: async (_sessionId, op) => op(async () => {}),
      isSharedSessionBlocked: () => false,
      canUseDeviceLink: () => true,
      isBoundaryPending: () => false,
      listDeviceDirectory: async () => ({
        devices: [device('self', { isSelf: true }), device('studio')],
        stale: true,
        partial: true,
      }),
    });
    expect(await degradedReader({ sessionId: 's-degraded' })).toEqual({
      devices: [
        { deviceId: 'local', deviceName: 'self', local: true, online: true, available: true },
        { deviceId: 'studio', deviceName: 'studio', local: false, online: true, available: true },
      ],
      crossDeviceAvailable: true,
      stale: true,
      partial: true,
    });
  });

  it('账号检查收尾时权限被撤销，丢弃已读取的目录', async () => {
    let shared = false;
    const reader = createDesktopHostDevicesReader({
      withAccountDataAccess: async (_sessionId, operation) => {
        const result = await operation(async () => {});
        shared = true;
        return result;
      },
      isSharedSessionBlocked: () => shared,
      canUseDeviceLink: () => true,
      isBoundaryPending: () => false,
      listDeviceDirectory: async () => ({ devices: [device('private')] }),
    });
    await expect(reader({ sessionId: 'now-shared' })).rejects.toThrow('PERMISSION_DENIED');
  });

  it('插件管理的调用者不能读取账号设备，保留统一权限错误', async () => {
    const listDeviceDirectory = vi.fn();
    const reader = createDesktopHostDevicesReader({
      withAccountDataAccess: async () => {
        throw new Error('Account data is unavailable for plugin-managed tasks');
      },
      isSharedSessionBlocked: () => false,
      canUseDeviceLink: () => true,
      isBoundaryPending: () => false,
      listDeviceDirectory,
    });
    await expect(reader({ sessionId: 'restricted' })).rejects.toThrow('PERMISSION_DENIED');
    expect(listDeviceDirectory).not.toHaveBeenCalled();
  });

  it('blocks shared tasks, guest turns, non-owner channel turns, and non-account-scoped inputs', () => {
    expect(isHostDevicesSessionBlocked({
      sharedTaskActive: false,
      sharedGuestTurnActive: false,
      accountScopedInput: true,
    })).toBe(false);
    expect(isHostDevicesSessionBlocked({
      sharedTaskActive: false,
      sharedGuestTurnActive: false,
      accountScopedInput: true,
      channelRequesterIsOwner: true,
    })).toBe(false);
    expect(isHostDevicesSessionBlocked({
      sharedTaskActive: false,
      sharedGuestTurnActive: false,
      accountScopedInput: true,
      channelRequesterIsOwner: false,
    })).toBe(true);
    expect(isHostDevicesSessionBlocked({
      sharedTaskActive: false,
      sharedGuestTurnActive: false,
      accountScopedInput: false,
      channelRequesterIsOwner: true,
    })).toBe(true);
    expect(isHostDevicesSessionBlocked({
      sharedTaskActive: true,
      sharedGuestTurnActive: false,
      accountScopedInput: true,
    })).toBe(true);
    expect(isHostDevicesSessionBlocked({
      sharedTaskActive: false,
      sharedGuestTurnActive: true,
      accountScopedInput: true,
    })).toBe(true);
  });
});
