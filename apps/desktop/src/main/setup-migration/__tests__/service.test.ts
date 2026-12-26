import { describe, expect, it, vi } from 'vitest';

import { mergeSetupChecklist, type PersistedSetupMigrationState, type SetupMigrationServiceDeps } from '../service.js';
import { snapshot } from './fixtures.js';
import { device, harness } from './serviceHarness.js';

describe('setup migration service', () => {
  it.each([
    ['missing', null, 'NOT_FOUND'],
    ['offline', { online: false }, 'SETUP_SOURCE_UNAVAILABLE'],
    ['remote control off', { remoteControlEnabled: false }, 'SETUP_SOURCE_UNAVAILABLE'],
    ['control disabled', { controlEnabled: false }, 'SETUP_SOURCE_UNAVAILABLE'],
    ['self', { isSelf: true }, 'NOT_FOUND'],
    ['mobile', { platform: 'ios' }, 'NOT_FOUND'],
  ] as const)('rejects a %s source before remote reads', async (_name, changes, code) => {
    const listDevices = vi.fn(async () => [
      ...(changes === null ? [] : [device(changes)]),
      device({ deviceId: 'another', name: 'Another Mac' }),
    ]);
    const { service, remote } = harness({ listDevices });
    await expect(service.preview('dev-old', 1)).rejects.toMatchObject({ code });
    expect(listDevices).toHaveBeenCalledTimes(1);
    expect(remote).not.toHaveBeenCalled();
  });

  it('rechecks standalone Skills and distinguishes an unavailable scan from an empty installation', async () => {
    const localSkills = vi.fn<SetupMigrationServiceDeps['localSkills']>()
      .mockResolvedValueOnce(new Map([['deploy', { enabled: true }]]))
      .mockRejectedValueOnce(new Error('scan failed'))
      .mockResolvedValueOnce(new Map());
    const { service } = harness({ localSkills });
    const read = async () => (await service.preview('dev-old', 1)).skills[0].state;
    expect(await read()).toBe('present');
    expect(await read()).toBe('unavailable');
    expect(await read()).toBe('ready');
  });

  it('uses one directory read to validate and preview exactly the chosen source', async () => {
    const listDevices = vi.fn(async () => [device({ deviceId: 'another' }), device()]);
    const { service, remote } = harness({ listDevices });
    const plan = await service.preview('dev-old', 1);
    expect(listDevices).toHaveBeenCalledTimes(1);
    expect(plan.source.deviceId).toBe('dev-old');
    expect(remote.mock.calls).toEqual([
      ['dev-old', { action: 'caps' }],
      ['dev-old', { action: 'snapshot' }],
    ]);
  });

  it('lists other desktops of the account, readable ones first, with why the rest are not', async () => {
    const { service } = harness();
    expect(await service.sources()).toEqual([
      { deviceId: 'dev-old', name: 'Mac mini', platform: 'darwin', online: true, lastSeenAt: '2026-10-19T00:00:00.000Z' },
      {
        deviceId: 'pc',
        name: 'Office PC',
        platform: 'win32',
        online: true,
        lastSeenAt: '2026-10-19T00:00:00.000Z',
        unavailable: 'remote-control-off',
      },
    ]);
  });

  it('asks to update an older computer instead of treating it as unreachable', async () => {
    const { service } = harness({
      invokeRemote: async () => {
        throw Object.assign(new Error('not allowed'), { code: 'CHANNEL_NOT_ALLOWED' });
      },
    });
    await expect(service.preview('dev-old', 1)).rejects.toMatchObject({ code: 'SETUP_SOURCE_OUTDATED' });
  });

  describe.each(['caps', 'snapshot'])('preview failure during %s', (action) => {
    it.each([
      ['SETUP_LOCAL_CONNECTION_UNAVAILABLE', 'SETUP_LOCAL_CONNECTION_UNAVAILABLE'],
      ['DEVICE_OFFLINE', 'SETUP_SOURCE_UNAVAILABLE'],
      ['INVOKE_TIMEOUT', 'SETUP_SOURCE_UNAVAILABLE'],
      ['REMOTE_DISABLED', 'SETUP_SOURCE_UNAVAILABLE'],
      ['CHANNEL_NOT_ALLOWED', 'SETUP_SOURCE_OUTDATED'],
      ['NOT_CONNECTED', 'SETUP_READ_FAILED'],
      [undefined, 'SETUP_READ_FAILED'],
    ])('maps %s to %s', async (code, expected) => {
      const { service } = harness({
        invokeRemote: async (_id, request) => {
          if (request.action === action) throw Object.assign(new Error('read failed'), { code });
          return { setupSnapshot: 1 };
        },
      });
      await expect(service.preview('dev-old', 1)).rejects.toMatchObject({ code: expected });
    });
  });

  it('keeps a local connection failure eligible for retry without marking the source offline', async () => {
    const { service, state } = harness({
      invokeRemote: async () => {
        throw Object.assign(new Error('local connection unavailable'), { code: 'SETUP_LOCAL_CONNECTION_UNAVAILABLE' });
      },
    });
    const guide = await service.firstRunGuide();
    const source = guide.otherDesktops?.find(item => item.deviceId === 'dev-old');
    expect(source).toMatchObject({ online: true });
    expect(source?.unavailable).toBeUndefined();
    expect(state().pendingMigrationOffer).toBe(true);
  });

  it('reports an unreadable reply as invalid, not as a working snapshot', async () => {
    const { service } = harness({
      invokeRemote: async (_id, request) => (request.action === 'caps' ? { setupSnapshot: 1 } : { version: 99 }),
    });
    await expect(service.preview('dev-old', 1)).rejects.toMatchObject({ code: 'SETUP_SNAPSHOT_INVALID' });
  });

  it('answers another computer with caps without an account, and a snapshot only with one', async () => {
    const { service, setOwner } = harness();
    expect(await service.handleRemote({ action: 'caps' })).toEqual({ setupSnapshot: 1 });
    expect(await service.handleRemote({ action: 'snapshot' })).toMatchObject({ version: 1, createdAt: 5 });
    setOwner(null);
    await expect(service.handleRemote({ action: 'snapshot' })).rejects.toThrow();
    await expect(service.handleRemote({ action: 'write' })).rejects.toThrow('SETUP_SNAPSHOT_INVALID');
  });

  it('shows the guide once on a new computer, caches the probed snapshot for immediate preview, and leads with migration', async () => {
    const { service, remote, state } = harness();
    const first = await service.firstRunGuide();
    expect(first).toMatchObject({
      show: true,
      migration: true,
      legacyMigrated: false,
      hasOtherDesktops: true,
      recommendedSource: {
        deviceId: 'dev-old',
        name: 'Mac mini',
        platform: 'darwin',
        skills: 1,
      },
    });
    expect(state().suggestionDismissed).toBe(true);
    expect(remote).toHaveBeenCalledTimes(2);

    const cachedPlan = await service.preview('dev-old', 1);
    expect(cachedPlan.source.deviceId).toBe('dev-old');
    expect(remote).toHaveBeenCalledTimes(2);

    await service.preview('dev-old', 1);
    expect(remote).toHaveBeenCalledTimes(4);

    expect(await service.firstRunGuide()).toEqual({ show: false, migration: false, legacyMigrated: false });
  });

  it('evicts a cached snapshot when forceRefresh is requested', async () => {
    const { service, remote } = harness();
    await service.firstRunGuide();
    expect(remote).toHaveBeenCalledTimes(2);
    await service.preview('dev-old', 1, { forceRefresh: true });
    expect(remote).toHaveBeenCalledTimes(4);
    await service.preview('dev-old', 1);
    expect(remote).toHaveBeenCalledTimes(6);
  });

  it('does not treat online-but-empty desktops as unreachable or set pendingMigrationOffer', async () => {
    const { service, state } = harness({
      listDevices: async () => [device(), device({ deviceId: 'self', isSelf: true })],
      invokeRemote: async (_deviceId, request) =>
        request.action === 'caps' ? { setupSnapshot: 1 } : snapshot({ settings: [{ id: 'appearance', values: { theme: 'dark' } }] }),
    });
    const result = await service.firstRunGuide();
    expect(result).toEqual({ show: true, migration: false, legacyMigrated: false });
    expect(state().pendingMigrationOffer).toBe(false);
  });

  it.each([
    ['dev-old', 'Old name', true],
    ['another-device', 'Mac mini', false],
    [undefined, 'Mac mini', false],
  ] as const)('merges the prior checklist only for the same device ID (%s, %s)', async (sourceDeviceId, sourceName, sameSource) => {
    const { service, state } = harness({
      invokeRemote: async (_deviceId, request) =>
        request.action === 'caps'
          ? { setupSnapshot: 1 }
          : snapshot({
              skills: [{ name: 'deploy', version: '1.0.0', catalogScope: 'market', origin: 'installed', enabled: true }],
              hints: { builtinKeys: ['gemini'], imChannels: ['telegram'], sshHostCount: 0 },
            }),
    });
    state().lastRun = {
      sourceDeviceId,
      sourceName,
      finishedAt: 1,
      checklist: [
        { id: 'provider-sign-in:custom-oauth', kind: 'provider-sign-in', label: 'Custom OAuth', ref: 'custom-oauth' },
        { id: 'im-channel:telegram', kind: 'im-channel', label: 'telegram', ref: 'telegram', done: true },
        { id: 'skill-manual:deploy', kind: 'skill-manual', label: 'deploy', ref: 'deploy' },
      ],
    };
    const plan = await service.preview('dev-old', 7);
    const result = {
      checklist: mergeSetupChecklist(state(), plan.source.deviceId, {
        results: [{ key: 'skill:deploy', outcome: 'done' }],
        checklist: plan.checklist,
      }),
    };
    expect(result.checklist.some((item) => item.id === 'provider-sign-in:custom-oauth')).toBe(sameSource);
    expect(!!result.checklist.find((item) => item.id === 'im-channel:telegram')?.done).toBe(sameSource);
    expect(result.checklist.find((item) => item.id === 'skill-manual:deploy')).toBeUndefined();
    expect(state().lastRun?.sourceDeviceId).toBe(sourceDeviceId);
    expect(await service.state()).not.toHaveProperty('lastRun.sourceDeviceId');
  });

  it('records pendingMigrationOffer when all other desktops are unreachable and supports recheck, pendingOnly, and dismiss', async () => {
    let online = false;
    const { service, state } = harness({
      listDevices: async () => [
        device({ online, remoteControlEnabled: online }),
        device({ deviceId: 'self', isSelf: true }),
      ],
    });
    const initial = await service.firstRunGuide();
    expect(initial).toMatchObject({
      show: true,
      migration: false,
      hasOtherDesktops: true,
    });
    expect(initial.recommendedSource).toBeUndefined();
    expect(initial.otherDesktops?.[0]?.unavailable).toBe('offline');
    expect(state().pendingMigrationOffer).toBe(true);
    expect((await service.state()).pendingMigrationOffer).toBe(true);

    expect(await service.firstRunGuide({ pendingOnly: true })).toEqual({
      show: false,
      migration: false,
      legacyMigrated: false,
    });
    expect(state().pendingMigrationOffer).toBe(true);

    online = true;
    const rechecked = await service.firstRunGuide({ recheck: true });
    expect(rechecked).toMatchObject({
      show: true,
      migration: true,
      hasOtherDesktops: true,
      recommendedSource: { deviceId: 'dev-old', name: 'Mac mini', skills: 1 },
    });
    expect(state().pendingMigrationOffer).toBe(true);

    const deferred = await service.firstRunGuide({ pendingOnly: true });
    expect(deferred).toMatchObject({
      show: true,
      migration: true,
      recommendedSource: { deviceId: 'dev-old', name: 'Mac mini' },
    });

    await service.dismiss({ kind: 'pending-offer' });
    expect(state().pendingMigrationOffer).toBe(false);
    expect(await service.firstRunGuide({ pendingOnly: true })).toEqual({
      show: false,
      migration: false,
      legacyMigrated: false,
    });
  });

  it('stays hidden on a computer that is already set up, unless earlier-version data was just brought over', async () => {
    const used = harness({ looksNew: async () => false });
    expect(await used.service.firstRunGuide()).toEqual({ show: false, migration: false, legacyMigrated: false });
    expect(used.remote).not.toHaveBeenCalled();
    expect(used.state().suggestionDismissed).toBe(false);

    const upgraded = harness({ looksNew: async () => false, legacyMigrated: () => true });
    expect(await upgraded.service.firstRunGuide()).toMatchObject({ show: true, legacyMigrated: true });
  });

  it.each(['owner-b', 'owner-a:next-generation', null])('rejects a stale migration summary when the owner changes to %s during a checklist read', async next => {
    let finish!: (done: boolean) => void;
    const checking = new Promise<boolean>(resolve => { finish = resolve; });
    const check = vi.fn(() => checking);
    const seeded = harness({ checklistItemDone: check });
    seeded.state().lastRun = {
      sourceName: 'Original computer',
      finishedAt: 1,
      checklist: [{ id: 'skill-manual:original', kind: 'skill-manual', label: 'Original skill' }],
    };
    const pending = seeded.service.state();
    expect(check).toHaveBeenCalledTimes(1);
    seeded.setOwner(next);
    finish(true);
    const error = await pending.then(() => null, (reason: unknown) => reason as Error);
    expect(error).toMatchObject({ code: 'SETUP_PLAN_EXPIRED' });
    expect(`${error?.message} ${JSON.stringify(error)}`).not.toMatch(/Original/);
    seeded.state().lastRun = null;
    await expect(seeded.service.state()).resolves.toEqual({ lastRun: null });
  });

  it('marks checklist items done from live state or by the user', async () => {
    const seeded = harness({ checklistItemDone: (item) => (item.kind === 'plugin-setup' ? true : null) });
    seeded.state().lastRun = {
      sourceName: 'Mac mini',
      finishedAt: 1,
      checklist: [
        { id: 'plugin-setup:x', kind: 'plugin-setup', label: 'X', ref: 'x' },
        { id: 'ssh', kind: 'ssh', label: '2' },
      ],
    };
    const live = await seeded.service.state();
    expect(live.lastRun?.checklist.map((item) => [item.id, item.done ?? false])).toEqual([
      ['plugin-setup:x', true],
      ['ssh', false],
    ]);
    const dismissed = await seeded.service.dismiss({ kind: 'checklist-item', id: 'ssh' });
    expect(dismissed.lastRun?.checklist.find((item) => item.id === 'ssh')?.done).toBe(true);
  });
});

describe('MCP copy evidence through the service state boundary', () => {
  it('keeps pre-existing done while unknown MCP items remain available for manual completion', async () => {
    const state: PersistedSetupMigrationState = { suggestionDismissed: false, lastRun: { sourceName: 'Old', finishedAt: 1, checklist: [
      { id: 'mcp-token:old', kind: 'mcp-token', label: 'Old', ref: 'old', done: true },
      { id: 'mcp-token:unknown', kind: 'mcp-token', label: 'Unknown', ref: 'unknown' },
    ] } };
    const live = vi.fn<SetupMigrationServiceDeps['checklistItemDone']>(() => false);
    const { service } = harness({ readState: () => state, checklistItemDone: live });
    expect((await service.state()).lastRun?.checklist.map((item) => !!item.done)).toEqual([true, false]);
    expect(live).toHaveBeenCalledTimes(1);
    expect(live.mock.calls[0][0]).toMatchObject({ ref: 'unknown' });
  });

  it('allocates one checklist checker per state() pass and skips it when every item is already done', async () => {
    const state: PersistedSetupMigrationState = {
      suggestionDismissed: false,
      lastRun: {
        sourceName: 'Old',
        finishedAt: 1,
        checklist: [
          { id: 'skill-manual:a', kind: 'skill-manual', label: 'a', ref: 'a' },
          { id: 'skill-manual:b', kind: 'skill-manual', label: 'b', ref: 'b' },
          { id: 'skill-manual:done', kind: 'skill-manual', label: 'done', ref: 'done', done: true },
        ],
      },
    };
    const scan = vi.fn(async () => new Set(['a']));
    const createChecklistDoneChecker = vi.fn(() => {
      let cached: Promise<Set<string>> | null = null;
      return async (item: { ref?: string }) => (await (cached ??= scan())).has(item.ref ?? '');
    });
    const { service } = harness({ readState: () => state, createChecklistDoneChecker });

    const first = await service.state();
    expect(first.lastRun?.checklist.map((item) => !!item.done)).toEqual([true, false, true]);
    expect(createChecklistDoneChecker).toHaveBeenCalledTimes(1);
    expect(scan).toHaveBeenCalledTimes(1);

    state.lastRun!.checklist = state.lastRun!.checklist.map((item) => ({ ...item, done: true }));
    const second = await service.state();
    expect(second.lastRun?.checklist.every((item) => item.done)).toBe(true);
    expect(createChecklistDoneChecker).toHaveBeenCalledTimes(1);
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
