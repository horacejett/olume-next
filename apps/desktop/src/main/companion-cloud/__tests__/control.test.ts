import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeviceLinkDeviceView } from '../../../shared/deviceLinkIpc.js';
import { createCompanionCloudCommandCore } from '../commandCore.js';
import { createCompanionHomeRegistry } from '../homes.js';
import { readTranscriptPage } from '../room.js';
import { startCompanionCloud, type CompanionCloudHost, type CompanionCloudRuntime, type CompanionRuntimeActor } from '../runtime.js';
import { fakeApi, fakeLocal, memoryState, rejection, type ApiHandler } from './fakes.js';

const ROOM = '10000000-0000-4000-8000-000000000001';
const device = (deviceId: string, extra: Partial<DeviceLinkDeviceView> = {}): DeviceLinkDeviceView => ({
  deviceId, name: deviceId, platform: 'darwin', appVersion: '1', lastSeenAt: null, online: true, busy: false,
  remoteControlEnabled: true, controlEnabled: true, isSelf: false, ...extra,
});

// A complete profile snapshot as the home uploads it.
const MIA = { name: 'Mia', description: '', soul: '', systemPrompt: '', user: '' };

let runtime: CompanionCloudRuntime | undefined;
afterEach(() => { runtime?.dispose(); runtime = undefined; });

function setup(options: { sync?: { off: boolean; since?: number }; writeCloudSync?: CompanionCloudHost['writeCloudSync']; installRetirement?: () => boolean; deleteDisposition?: () => boolean; savedState?: string;
  onRetiredCopy?: CompanionCloudHost['onRetiredCopy']; home: string | null; handler?: ApiHandler; devices?: DeviceLinkDeviceView[]; profiles?: string[];
  installationId?: string; probe?: (deviceId: string) => Promise<boolean>; values?: Array<{ key: string; value: unknown }>;
  readValues?: () => Promise<Array<{ key: string; value: unknown }>>; syncProfile?: (botId: string) => Promise<void>;
  pendingReplyClientId?: CompanionCloudHost['pendingReplyClientId']; rowsAfter?: CompanionCloudHost['rowsAfter'];
  turnActive?: () => boolean; homeLink?: CompanionCloudHost['homeLink']; stopBotTurns?: CompanionCloudHost['stopBotTurns'];
  canonicalSession?: CompanionCloudHost['canonicalSession']; paused?: (botId: string) => boolean }) {
  const actors: CompanionRuntimeActor[] = [{ id: 'actor-1', kind: 'bot', externalId: 'bot_mia', name: 'Mia', avatar: null, homeDeviceId: options.home }];
  const { api, calls } = fakeApi(options.handler ?? ((route, method) => {
    // The home has uploaded the profile snapshot a take-over builds from.
    if (route === '/preferences') return method === 'GET' ? [{ key: 'companion.profile.v1', value: MIA, revision: 1 }] : { revision: 1 };
    if (route === '/conversations') return { id: ROOM };
    if (route.includes('/messages?')) return [];
    if (route.endsWith('/import')) return {};
    if (method === 'PATCH') return {};
    throw new Error(`unexpected ${method} ${route}`);
  }));
  const local = fakeLocal();
  const { state, files } = memoryState(options.savedState);
  const refresh = vi.fn(async () => undefined);
  const publish = vi.fn();
  const host: CompanionCloudHost = {
    homes: createCompanionHomeRegistry(), openState: () => state, writeCloudSync: options.writeCloudSync,
    readValues: options.readValues ?? (async () => options.values ?? [{ key: 'companion.profile.v1', value: { name: 'Mia' } }]),
    canonicalSession: options.canonicalSession ?? (async () => 'session-1'), rowsAfter: options.rowsAfter ?? (async () => []), latestRows: async () => [],
    deliverToCanonical: async () => ({ ok: true }),
    ...(options.pendingReplyClientId ? { pendingReplyClientId: options.pendingReplyClientId } : {}),
    ...(options.onRetiredCopy ? { onRetiredCopy: options.onRetiredCopy } : {}),
    materializer: local.host, listDevices: async () => options.devices ?? [],
    ...(options.installationId ? { installationId: () => options.installationId! } : {}),
    ...(options.probe ? { probeCompanionCloud: options.probe } : {}),
    ...(options.turnActive ? { isBotBusy: async () => options.turnActive!() } : {}),
    ...(options.homeLink ? { homeLink: options.homeLink } : {}),
    ...(options.stopBotTurns ? { stopBotTurns: options.stopBotTurns } : {}),
  };
  runtime = startCompanionCloud({ api, host, endpoint: 'https://chat', humanActorId: 'human', selfDeviceId: 'desk', current: () => true,
    bots: () => actors.filter(a => a.homeDeviceId === 'desk' && !state.isDemoted(a.externalId)).map(a => ({ botId: a.externalId, actorId: a.id, name: a.name })),
    hasLocalProfile: botId => botId === 'bot_mia',
    cloudSync: {
      read: botId => botId === 'bot_mia' && options.sync ? options.sync : { off: false },
      set: (_, value) => { options.sync = value; },
      offIds: () => options.sync?.off ? ['bot_mia'] : [],
    },
    actors: () => actors, refresh, publish, installRetirement: options.installRetirement, deleteDisposition: options.deleteDisposition, ...(options.syncProfile ? { syncProfile: options.syncProfile } : {}),
    ...(options.paused ? { paused: options.paused } : {}) });
  return { runtime, actors, calls, local, state, refresh, publish, files };
}

describe('本机 BOT 同步开关', () => {
  it('拒绝非法主体、非布尔开关和清空请求，只转发本机开关', async () => {
    const write = vi.fn(async () => ({ ok: true as const }));
    const ensure = vi.fn();
    const commands = createCompanionCloudCommandCore(ensure, () => ({ setCloudSync: write }));
    await expect(commands.setSync('  ', false, undefined)).rejects.toThrow();
    await expect(commands.setSync('mia', 'true', undefined)).rejects.toThrow();
    await expect(commands.setSync('mia', false, { clearCloud: true })).rejects.toThrow();
    expect(ensure).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(await commands.setSync('mia', false, undefined)).toEqual({ ok: true });
    expect(write).toHaveBeenCalledWith('mia', false);
    expect(await createCompanionCloudCommandCore(ensure, () => null).setSync('mia', true, undefined))
      .toEqual({ ok: false, code: 'NOT_ENABLED' });
  });

  it('关闭立即阻止新请求，重复切换返回忙，不停用或清空云端', async () => {
    const write = vi.fn(async () => undefined);
    const t = setup({ home: 'desk', writeCloudSync: write });
    const off = t.runtime.setCloudSync('bot_mia', false);
    expect(t.runtime.isLocalOnly('bot_mia')).toBe(true);
    expect(await t.runtime.setCloudSync('bot_mia', true)).toEqual({ ok: false, code: 'BUSY' });
    expect(await off).toEqual({ ok: true });
    expect(await t.runtime.setCloudSync('bot_mia', false)).toEqual({ ok: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(t.runtime.localOnly()).toEqual([{ botId: 'bot_mia' }]);
    expect(await t.runtime.switchHome('bot_mia', 'laptop')).toEqual({ ok: false, code: 'NOT_ENABLED' });
    expect((await t.runtime.homeChoices('bot_mia')).mode).toBe('unavailable');
    await t.runtime.syncNow();
    await expect(t.runtime.transcript('actor-1')).rejects.toThrow('COMPANION_NOT_FOUND');
    expect(await t.runtime.flushHere('bot_mia')).toEqual({ ok: false, code: 'NOT_ENABLED' });
    expect(await t.runtime.cindyCopies()).toEqual([]);
    expect(await t.runtime.mergeCindy('other', ['bot_mia'])).toEqual({ ok: false, code: 'NOT_ENABLED' });
    expect(t.calls).toEqual([]);
  });

  it('只能在主力电脑上修改', async () => {
    const write = vi.fn(async () => undefined);
    const t = setup({ home: 'laptop', writeCloudSync: write });
    expect(await t.runtime.setCloudSync('bot_mia', false)).toEqual({ ok: false, code: 'HOME_CONFLICT', homeDeviceId: 'laptop' });
    expect(write).not.toHaveBeenCalled();
  });

  it('确认期间切换账号或更换主力电脑时不写入', async () => {
    const write = vi.fn(async () => undefined);
    const t = setup({ home: 'desk', writeCloudSync: write });
    const first = t.runtime.setCloudSync('bot_mia', false);
    t.actors[0]!.homeDeviceId = 'laptop';
    expect(await first).toMatchObject({ ok: false, code: 'HOME_CONFLICT' });
    t.actors[0]!.homeDeviceId = 'desk';
    const second = t.runtime.setCloudSync('bot_mia', false);
    t.runtime.dispose();
    expect(await second).toMatchObject({ ok: false });
    expect(write).not.toHaveBeenCalled();
  });

  it('写入失败保留原值并允许重试', async () => {
    const write = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('write failed'));
    const t = setup({ home: 'desk', writeCloudSync: write });
    expect(await t.runtime.setCloudSync('bot_mia', false)).toEqual({ ok: false, code: 'FAILED' });
    expect(t.runtime.isLocalOnly('bot_mia')).toBe(false);
    expect(await t.runtime.setCloudSync('bot_mia', false)).toEqual({ ok: true });
  });

  it('恢复时离线、换主力或换安装均保留关闭偏好', async () => {
    const write = vi.fn(async () => undefined);
    let mode = 'offline';
    const t = setup({ home: 'desk', installationId: 'mine', sync: { off: true }, writeCloudSync: write, handler: route => {
      if (mode === 'offline') throw new Error('ECONNRESET');
      if (route === '/actors') return [{ ...t.actors[0], homeDeviceId: mode === 'moved' ? 'laptop' : 'desk' }];
      return [{ key: 'companion.install.v1', value: { installationId: mode, deviceId: 'desk' }, revision: 2 }];
    } });
    expect(await t.runtime.setCloudSync('bot_mia', true)).toMatchObject({ ok: false, code: 'OFFLINE' });
    for (mode of ['moved', 'other']) {
      expect(await t.runtime.setCloudSync('bot_mia', true)).toMatchObject({ ok: false, code: 'HOME_CONFLICT' });
      expect(t.runtime.isLocalOnly('bot_mia')).toBe(true);
    }
    expect(write).not.toHaveBeenCalled();
    mode = 'mine';
    expect(await t.runtime.setCloudSync('bot_mia', true)).toEqual({ ok: true });
    expect(t.runtime.isLocalOnly('bot_mia')).toBe(false);
    expect(t.refresh).toHaveBeenCalledOnce();
  });
});

describe('companion room history', () => {
  it.each(['关闭同步', '移交主力', '身份冲突'] as const)('%s 后丢弃在途响应，其他 BOT 保持可搜索', async change => {
    const sync = { off: false };
    const t = setup({ home: 'laptop', sync, handler: route => {
      if (route.includes(ROOM)) {
        if (change === '关闭同步') sync.off = true;
        if (change === '移交主力') t.actors[0]!.homeDeviceId = 'desk';
        if (change === '身份冲突') t.actors.push({ ...t.actors[0]!, id: 'duplicate' });
      }
      return [{ id: 'hit', seq: '1', authorId: 'human', createdAt: new Date(1_000).toISOString(), content: [{ type: 'text', text: 'tea' }] }];
    } });
    t.actors.push({ id: 'actor-2', kind: 'bot', externalId: 'bot_other', name: 'Other', homeDeviceId: 'laptop' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.roomId = ROOM; });
    t.state.update('bot_other', 'actor-2', entry => { entry.roomId = 'room-other'; });
    const result = await t.runtime.searchOtherRooms('tea', {});
    expect(result.hits.map(hit => hit.teammateId)).toEqual(['bot_other']);
    expect(result.incomplete).toBe(true);
  });


  it('supports searchOwnRoom and cached readOwnRoomHistory for local-home companions while respecting localOnly and excludeBotId', async () => {
    let historyCalls = 0;
    const t = setup({ home: 'desk',
      handler: (route) => {
        if (route.includes(`/conversations/${ROOM}/search?`)) {
          return [{ id: 's1', seq: '1', authorId: 'actor-1', createdAt: new Date(1_000).toISOString(), content: [{ type: 'text', text: 'coffee notes' }] }];
        }
        if (route.includes(`/conversations/${ROOM}/messages?`)) {
          historyCalls += 1;
          if (route.includes('before=1')) return [];
          return [{ id: 'm1', seq: '1', authorId: 'human', createdAt: new Date(2_000).toISOString(), content: [{ type: 'text', text: 'from old mac' }] }];
        }
        return [];
      },
    });
    t.actors.push({ id: 'actor-2', kind: 'bot', externalId: 'bot_other', name: 'Other', homeDeviceId: 'laptop' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.roomId = ROOM; });
    t.state.update('bot_other', 'actor-2', entry => { entry.roomId = 'room-other'; });

    const searched = await t.runtime.searchOwnRoom('bot_mia', 'coffee');
    expect(searched?.hits.map(hit => [hit.teammateId, hit.messageId])).toEqual([['bot_mia', 's1']]);

    const [first, second] = await Promise.all([
      t.runtime.readOwnRoomHistory('bot_mia'),
      t.runtime.readOwnRoomHistory('bot_mia'),
    ]);
    const third = await t.runtime.readOwnRoomHistory('bot_mia');
    expect(historyCalls).toBe(1);
    expect(first?.messages.map(m => m.id)).toEqual(['m1']);
    expect(second?.messages.map(m => m.id)).toEqual(['m1']);
    expect(third?.messages.map(m => m.id)).toEqual(['m1']);
    await expect(t.runtime.readOwnRoomHistory('bot_mia', '2')).resolves.toEqual(first);
    expect(historyCalls).toBe(1);
    await expect(t.runtime.readOwnRoomHistory('bot_mia', '1')).resolves.toMatchObject({ messages: [], snapshotBefore: '1' });
    await expect(t.runtime.readOwnRoomHistory('bot_mia')).resolves.toEqual(first);
    expect(historyCalls).toBe(3);

    const excluded = await t.runtime.searchOtherRooms('coffee', { excludeBotId: 'bot_other' });
    expect(excluded.hits).toEqual([]);

    t.runtime.dispose();
    const off = setup({ home: 'desk', sync: { off: true } });
    off.state.update('bot_mia', 'actor-1', entry => { entry.roomId = ROOM; });
    expect(await off.runtime.searchOwnRoom('bot_mia', 'coffee')).toBeNull();
    expect(await off.runtime.readOwnRoomHistory('bot_mia')).toBeNull();
  });

});

describe('take over', () => {
  it('moves the home with compare-and-set, then builds the local companion', async () => {
    const t = setup({ home: 'laptop' });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
    expect(t.calls.find(call => call.method === 'PATCH')).toMatchObject({ route: '/actors/actor-1', data: { homeDeviceId: 'desk', expectedHomeDeviceId: 'laptop' } });
    expect(t.actors[0]!.homeDeviceId).toBe('desk');
    expect(t.local.host.createProfile).toHaveBeenCalledOnce();
    expect(t.publish).toHaveBeenCalled();
  });

  it('does not move the home while the cloud has no profile snapshot', async () => {
    const t = setup({ home: 'laptop', handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') return [];
      return {};
    } });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: false, code: 'FAILED' });
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(t.local.host.createProfile).not.toHaveBeenCalled();
  });

  it('does not move the home for an incomplete profile snapshot', async () => {
    const t = setup({ home: 'laptop', handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') return [{ key: 'companion.profile.v1', value: { name: 'Mia' }, revision: 1 }];
      return {};
    } });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: false, code: 'FAILED' });
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it('returns the current home when another device won', async () => {
    const t = setup({ home: 'laptop', handler: (route, method) => {
      if (method === 'PATCH') throw rejection(409, 'HOME_DEVICE_CONFLICT', { homeDeviceId: 'tablet' });
      return route === '/preferences' ? [{ key: 'companion.profile.v1', value: MIA, revision: 1 }] : [];
    } });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: false, code: 'HOME_CONFLICT', homeDeviceId: 'tablet' });
    expect(t.refresh).toHaveBeenCalled();
    expect(t.local.host.createProfile).not.toHaveBeenCalled();
  });

  it('reports an unreachable server as offline', async () => {
    const t = setup({ home: 'laptop', handler: () => { throw Object.assign(new Error('REQUEST_TIMEOUT')); } });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: false, code: 'OFFLINE' });
  });

  it('still compares with the server when the cached home already says this computer', async () => {
    const t = setup({ home: 'desk' });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
    expect(t.calls.filter(call => call.method === 'PATCH').map(call => call.data)).toEqual([{ homeDeviceId: 'desk', expectedHomeDeviceId: 'desk' }]);
  });
});

describe('reconcile', () => {
  it('demotes a local copy whose home is another computer', () => {
    const t = setup({ home: 'laptop' });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    expect(t.local.host.createProfile).not.toHaveBeenCalled();
  });

  it('materializes a companion handed to this computer once, and not a companion deleted here', async () => {
    const t = setup({ home: 'desk' });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.demoted = true; });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.state.isDemoted('bot_mia')).toBe(false));
    expect(t.local.host.updateProfile).toHaveBeenCalledOnce();
    t.runtime.dispose();

    const deleted = setup({ home: 'desk' });
    deleted.state.update('bot_mia', 'actor-1', entry => { entry.mirror = { sessionId: 's', createdAt: 1, id: 'x' }; });
    deleted.runtime.reconcile([]);
    await Promise.resolve();
    expect(deleted.local.host.createProfile).not.toHaveBeenCalled();
  });

  it('builds a companion this computer never had when it is handed here', async () => {
    const t = setup({ home: 'desk' });
    t.runtime.reconcile([]);
    await vi.waitFor(() => expect(t.local.host.createProfile).toHaveBeenCalledOnce());
  });
});

describe('transfer', () => {
  it('flushes uploads and the mirror before moving the home, then demotes locally', async () => {
    const t = setup({ home: 'desk', devices: [device('laptop')] });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: true });
    const order = t.calls.map(call => `${call.method} ${call.route}`);
    const patch = order.indexOf('PATCH /actors/actor-1');
    const conversation = order.lastIndexOf('POST /conversations');
    const upload = order.lastIndexOf('GET /preferences');
    expect(conversation).toBeGreaterThanOrEqual(0);
    // Values are synced last, so edits made while the backlog drains still reach the server.
    expect(upload).toBeGreaterThan(conversation);
    expect(upload).toBeLessThan(patch);
    expect(t.calls[patch]!.data).toEqual({ homeDeviceId: 'laptop', expectedHomeDeviceId: 'desk' });
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    expect(t.actors[0]!.homeDeviceId).toBe('laptop');
  });

  it.each([
    ['unknown', []],
    ['offline', [device('laptop', { online: false })]],
    ['remote control off', [device('laptop', { remoteControlEnabled: false })]],
    ['a phone', [device('laptop', { platform: 'ios' })]],
  ])('rejects a target that is %s without touching the home', async (_name, devices) => {
    const t = setup({ home: 'desk', devices });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'TARGET_UNAVAILABLE' });
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it('does not move the home when the flush cannot reach the server', async () => {
    const t = setup({ home: 'desk', devices: [device('laptop')], handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') throw rejection(503, 'UNAVAILABLE');
      return {};
    } });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'OFFLINE' });
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(t.state.isDemoted('bot_mia')).toBe(false);
  });

  it('uploads again when the companion changed during the flush, and refuses while it keeps changing', async () => {
    // Changes once while the first pass uploads, then stays put: the move uses the newest value.
    let version = 0;
    const once = setup({ home: 'desk', devices: [device('laptop')], readValues: async () => {
      const current = [{ key: 'companion.profile.v1', value: { name: `Mia ${version}` } }];
      if (version < 1) version += 1;
      return current;
    } });
    expect(await once.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: true });
    const order = once.calls.map(call => `${call.method} ${call.route}`);
    expect(order.filter(entry => entry === 'POST /preferences')).toHaveLength(2);
    expect(order.lastIndexOf('POST /preferences')).toBeLessThan(order.indexOf('PATCH /actors/actor-1'));
    once.runtime.dispose();

    let tick = 0;
    const busy = setup({ home: 'desk', devices: [device('laptop')],
      readValues: async () => [{ key: 'companion.profile.v1', value: { name: `Mia ${tick++}` } }] });
    expect(await busy.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'FAILED' });
    expect(busy.calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it.each(['profile', 'mirror'])('stops an in-flight %s before writing after hand-over', async stage => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const t = setup({ home: 'desk',
      readValues: async () => {
        if (stage === 'profile') await held;
        return [{ key: 'companion.profile.v1', value: MIA }];
      },
      canonicalSession: async () => { if (stage === 'mirror') await held; return 'session-1'; },
    });
    const pass = t.runtime.syncNow();
    await new Promise(done => setImmediate(done));
    t.actors[0]!.homeDeviceId = 'laptop';
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    const before = t.calls.length;
    release();
    await pass;
    expect(t.calls.slice(before)).toEqual([]);
    expect(t.state.isDemoted('bot_mia')).toBe(true);
  });

  it('waits for a background upload already in flight before flushing and moving the home', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    let first = true;
    const t = setup({ home: 'desk', devices: [device('laptop')], readValues: async () => {
      if (first) { first = false; await held; }
      return [{ key: 'companion.profile.v1', value: MIA }];
    } });
    const background = t.runtime.syncNow();
    await new Promise(resolve => setTimeout(resolve, 0));
    const moved = t.runtime.transfer('bot_mia', 'laptop');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    release();
    await background;
    expect(await moved).toEqual({ ok: true });
    const order = t.calls.map(call => `${call.method} ${call.route}`);
    expect(order.lastIndexOf('GET /preferences')).toBeLessThan(order.indexOf('PATCH /actors/actor-1'));
  });

  it('publishes the actor name and avatar before moving the home, and stays put when that fails', async () => {
    const order: string[] = [];
    const t = setup({ home: 'desk', devices: [device('laptop')], syncProfile: async botId => { order.push(`profile:${botId}`); } });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: true });
    const patch = t.calls.findIndex(call => call.method === 'PATCH');
    expect(order).toEqual(['profile:bot_mia']);
    expect(patch).toBeGreaterThanOrEqual(0);
    t.runtime.dispose();

    const failing = setup({ home: 'desk', devices: [device('laptop')], syncProfile: async () => { throw new Error('AVATAR_UPLOAD_FAILED'); } });
    expect(await failing.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'FAILED' });
    expect(failing.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(failing.state.isDemoted('bot_mia')).toBe(false);
  });

  it('uploads an edit made while the name and avatar were being published, before moving the home', async () => {
    let values: Array<{ key: string; value: unknown }> = [{ key: 'companion.profile.v1', value: { name: 'Mia' } }];
    const t = setup({ home: 'desk', devices: [device('laptop')], readValues: async () => values,
      syncProfile: async () => { values = [...values, { key: 'companion.memory.v1:late.md', value: { content: 'saved meanwhile' } }]; } });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: true });
    const late = t.calls.findIndex(call => call.method === 'PUT' && String(call.route).includes('late.md')
      || (call.data as { key?: string } | undefined)?.key === 'companion.memory.v1:late.md');
    const patch = t.calls.findIndex(call => call.method === 'PATCH');
    expect(late).toBeGreaterThanOrEqual(0);
    expect(late).toBeLessThan(patch);
  });

  it('does not move the home while a turn is still running, checked before and after the flush', async () => {
    const busy = setup({ home: 'desk', devices: [device('laptop')], turnActive: () => true });
    expect(await busy.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'BUSY' });
    expect(busy.calls.some(call => call.method === 'PATCH')).toBe(false);
    busy.runtime.dispose();

    // A turn starts while the backlog is flushed.
    let checks = 0;
    const late = setup({ home: 'desk', devices: [device('laptop')], turnActive: () => ++checks > 1 });
    expect(await late.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'BUSY' });
    expect(late.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(late.state.isDemoted('bot_mia')).toBe(false);
  });

  it('does not move the home when a value is too large to upload', async () => {
    const t = setup({ home: 'desk', devices: [device('laptop')], values: [
      { key: 'companion.profile.v1', value: { name: 'Mia' } },
      { key: 'companion.skill.v1:huge', value: { slug: 'huge', content: 'x'.repeat(70 * 1024) } }] });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'FAILED' });
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(t.state.isDemoted('bot_mia')).toBe(false);
  });

  it('only transfers from the home computer', async () => {
    const t = setup({ home: 'laptop', devices: [device('tablet')] });
    expect(await t.runtime.transfer('bot_mia', 'tablet')).toMatchObject({ ok: false, code: 'FAILED', homeDeviceId: 'laptop' });
  });
});

describe('moving a companion that is still working', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('waits for the turn to finish when asked, then moves it', async () => {
    vi.useFakeTimers();
    let busy = true;
    const t = setup({ home: 'desk', devices: [device('laptop')], turnActive: () => busy });
    const moved = t.runtime.transfer('bot_mia', 'laptop', { whenBusy: 'wait' });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    busy = false;
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    expect(await moved).toEqual({ ok: true });
    expect(t.actors[0]!.homeDeviceId).toBe('laptop');
  });

  it('gives up as busy when the turn does not finish in time', async () => {
    vi.useFakeTimers();
    const t = setup({ home: 'desk', devices: [device('laptop')], turnActive: () => true });
    const moved = t.runtime.transfer('bot_mia', 'laptop', { whenBusy: 'wait' });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await moved).toEqual({ ok: false, code: 'BUSY' });
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it('stops the turn first when asked', async () => {
    vi.useFakeTimers();
    let busy = true;
    const stopBotTurns = vi.fn(async () => { busy = false; });
    const t = setup({ home: 'desk', devices: [device('laptop')], turnActive: () => busy, stopBotTurns });
    const moved = t.runtime.transfer('bot_mia', 'laptop', { whenBusy: 'stop' });
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    expect(await moved).toEqual({ ok: true });
    expect(stopBotTurns).toHaveBeenCalledWith('bot_mia');
  });

  it('still refuses by default', async () => {
    const t = setup({ home: 'desk', devices: [device('laptop')], turnActive: () => true });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'BUSY' });
  });

  it('passes the choice to the home when asked from another computer', async () => {
    const handOver = vi.fn(async () => ({ ok: true as const }));
    const t = setup({ home: 'laptop', devices: [device('laptop')], homeLink: {
      version: async () => 2, targets: async () => [{ deviceId: 'tablet', name: 'Tablet', online: true }], handOver } });
    expect(await t.runtime.switchHome('bot_mia', 'tablet', { whenBusy: 'stop' })).toEqual({ ok: true });
    expect(handOver).toHaveBeenCalledWith('laptop', 'bot_mia', 'tablet', { whenBusy: 'stop' });
  });
});

describe('switch home from any computer', () => {
  const link = (version: number, targets = [{ deviceId: 'desk', name: '', online: true }, { deviceId: 'tablet', name: 'Tablet', online: true }]) => ({
    version: vi.fn(async () => version),
    targets: vi.fn(async () => targets),
    handOver: vi.fn(async (): Promise<{ ok: true } | { ok: false; code: 'BUSY' }> => ({ ok: true })),
  });

  it('hands over from here when this computer is the home', async () => {
    const t = setup({ home: 'desk', devices: [device('laptop')] });
    expect(await t.runtime.homeChoices('bot_mia')).toEqual({ homeDeviceId: 'desk', homeName: '', mode: 'local', targets: [{ deviceId: 'laptop', name: 'laptop', online: true }] });
    expect(await t.runtime.switchHome('bot_mia', 'laptop')).toEqual({ ok: true });
    expect(t.state.isDemoted('bot_mia')).toBe(true);
  });

  it('asks the online home to hand the companion over, and re-reads homes when it moved here', async () => {
    const homeLink = link(2);
    const t = setup({ home: 'laptop', devices: [device('laptop'), device('desk', { isSelf: true, name: 'Desk' })], homeLink });
    expect(await t.runtime.homeChoices('bot_mia')).toEqual({ homeDeviceId: 'laptop', homeName: 'laptop', mode: 'remote', targets: [
      { deviceId: 'desk', name: 'Desk', online: true, isSelf: true },
      { deviceId: 'tablet', name: 'Tablet', online: true, isSelf: false },
    ] });
    expect(await t.runtime.switchHome('bot_mia', 'desk')).toEqual({ ok: true });
    expect(homeLink.handOver).toHaveBeenCalledWith('laptop', 'bot_mia', 'desk', undefined);
    expect(t.refresh).toHaveBeenCalled();
    // The home itself moves it: this computer never writes the home directly.
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it('passes the home\'s refusal through unchanged', async () => {
    const homeLink = link(2);
    homeLink.handOver.mockResolvedValue({ ok: false, code: 'BUSY' });
    const t = setup({ home: 'laptop', devices: [device('laptop')], homeLink });
    expect(await t.runtime.switchHome('bot_mia', 'tablet')).toEqual({ ok: false, code: 'BUSY' });
  });

  it('refuses a computer the home did not offer', async () => {
    const homeLink = link(2);
    const t = setup({ home: 'laptop', devices: [device('laptop')], homeLink });
    expect(await t.runtime.switchHome('bot_mia', 'phone')).toEqual({ ok: false, code: 'TARGET_UNAVAILABLE' });
    expect(homeLink.handOver).not.toHaveBeenCalled();
  });

  it('only offers this computer when the home cannot be reached, and takes it over', async () => {
    const homeLink = link(0);
    const t = setup({ home: 'laptop', devices: [device('laptop'), device('desk', { isSelf: true, name: 'Desk' })], homeLink });
    expect(await t.runtime.homeChoices('bot_mia')).toEqual({ homeDeviceId: 'laptop', homeName: 'laptop', mode: 'takeOver',
      targets: [{ deviceId: 'desk', name: 'Desk', online: true, isSelf: true }] });
    const offline = setup({ home: 'laptop', devices: [device('laptop', { online: false })], homeLink });
    expect((await offline.runtime.homeChoices('bot_mia')).mode).toBe('takeOver');
    expect(await offline.runtime.switchHome('bot_mia', 'desk')).toEqual({ ok: true });
    expect(offline.calls.find(call => call.method === 'PATCH')).toMatchObject({ data: { homeDeviceId: 'desk', expectedHomeDeviceId: 'laptop' } });
    expect(homeLink.handOver).not.toHaveBeenCalled();
  });

  it('does not offer a move when the home runs an older Cindy', async () => {
    const homeLink = link(1);
    const t = setup({ home: 'laptop', devices: [device('laptop')], homeLink });
    expect(await t.runtime.homeChoices('bot_mia')).toEqual({ homeDeviceId: 'laptop', homeName: 'laptop', mode: 'unavailable', reason: 'HOME_OUTDATED', targets: [] });
    expect(await t.runtime.switchHome('bot_mia', 'desk')).toEqual({ ok: false, code: 'HOME_OUTDATED' });
    expect(homeLink.targets).not.toHaveBeenCalled();
  });

  it('re-reads homes when the hand-over answer is lost', async () => {
    const homeLink = link(2);
    homeLink.handOver.mockRejectedValue(new Error('[INVOKE_TIMEOUT] no answer'));
    const t = setup({ home: 'laptop', devices: [device('laptop')], homeLink });
    expect((await t.runtime.switchHome('bot_mia', 'tablet')).ok).toBe(false);
    expect(t.refresh).toHaveBeenCalled();
  });
});

describe('transcript', () => {
  it('maps authors to roles and pages oldest-first', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, seq: String(200 - i), authorId: i % 2 ? 'actor-1' : 'human',
      createdAt: new Date(1_700_000_000_000 - i * 1000).toISOString(), content: [{ type: 'text', text: `t${i}` }] }));
    page[1] = { ...page[1]!, content: [{ type: 'media', caption: 'a.png' } as never] };
    const { api } = fakeApi(() => page);
    const result = await readTranscriptPage(api, ROOM, 'actor-1');
    expect(result.nextBefore).toBe('101');
    expect(result.messages.at(-1)).toMatchObject({ id: 'm0', seq: '200', role: 'user', text: 't0' });
    expect(result.messages.at(-2)).toMatchObject({ id: 'm1', role: 'assistant', text: '[附件: a.png]' });
  });
});

describe('retire', () => {
  it('disables the cloud companion when it is deleted on its main computer', async () => {
    const t = setup({ home: 'desk' });
    await t.runtime.retire('bot_mia');
    expect(t.calls.filter(call => call.method === 'PATCH')).toEqual([expect.objectContaining({ route: '/actors/actor-1',
      data: { disabled: true, homeDeviceId: 'desk', expectedHomeDeviceId: 'desk' } })]);
    expect(t.actors[0]!.disabled).toBe(true);
    // A retired companion is never revived or demoted again.
    t.runtime.reconcile([]);
    await Promise.resolve();
    expect(t.local.host.createProfile).not.toHaveBeenCalled();
  });

  it('does not retire the companion when another computer took it over in the meantime', async () => {
    const t = setup({ home: 'desk', handler: (_route, method) => {
      if (method === 'PATCH') throw rejection(409, 'HOME_DEVICE_CONFLICT', { homeDeviceId: 'laptop' });
      return [];
    } });
    await t.runtime.retire('bot_mia');
    expect(t.actors[0]!.disabled).toBeFalsy();
    expect(t.actors[0]!.homeDeviceId).toBe('laptop');
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    expect(t.refresh).toHaveBeenCalled();
  });

  it('hides a copy here once the companion was deleted on its main computer', () => {
    const t = setup({ home: 'laptop' });
    t.actors[0]!.disabled = true;
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    expect(t.runtime.isShadowed('bot_mia')).toBe(true);
    expect(t.local.host.createProfile).not.toHaveBeenCalled();
  });

  it.each([
    ['a demoted local copy', 'desk', true],
    ['a copy whose home is elsewhere', 'laptop', false],
  ])('leaves the cloud companion alone when deleting %s', async (_name, home, demoted) => {
    const t = setup({ home });
    if (demoted) t.state.update('bot_mia', 'actor-1', entry => { entry.demoted = true; });
    await t.runtime.retire('bot_mia');
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
  });
});

describe('review fixes', () => {
  it('confirms the home with a self-to-self compare-and-set before un-demoting', async () => {
    const t = setup({ home: 'desk' });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.demoted = true; });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.state.isDemoted('bot_mia')).toBe(false));
    const patch = t.calls.find(call => call.method === 'PATCH');
    expect(patch).toMatchObject({ route: '/actors/actor-1', data: { homeDeviceId: 'desk', expectedHomeDeviceId: 'desk' } });
    expect(t.calls.indexOf(patch!)).toBeLessThan(t.calls.findIndex(call => call.route === '/preferences' && call.method === 'GET'));
  });

  it('does not resurrect a demoted copy when the cached home is stale', async () => {
    const t = setup({ home: 'desk', handler: (route, method) => {
      if (method === 'PATCH') throw rejection(409, 'HOME_DEVICE_CONFLICT', { homeDeviceId: 'laptop' });
      return [];
    } });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.demoted = true; });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.refresh).toHaveBeenCalled());
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    expect(t.local.host.updateProfile).not.toHaveBeenCalled();
  });

  it('rejects a hand-over target whose Cindy cannot take a companion over', async () => {
    const t = setup({ home: 'desk', devices: [device('laptop')], probe: async () => false });
    expect(await t.runtime.transfer('bot_mia', 'laptop')).toEqual({ ok: false, code: 'TARGET_UNAVAILABLE' });
    expect(await t.runtime.transferTargets()).toEqual([]);
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it('drops a pending retirement once another computer took the companion over', async () => {
    let fail = true;
    const t = setup({ home: 'desk', handler: (_route, method, data) => {
      if (method === 'PATCH' && (data as { disabled?: boolean }).disabled && fail) throw rejection(503, 'UNAVAILABLE');
      return {};
    } });
    await expect(t.runtime.retire('bot_mia')).rejects.toThrow('UNAVAILABLE');
    fail = false;
    t.actors[0]!.homeDeviceId = 'laptop';
    t.runtime.reconcile([]);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    // Handed back later: the companion is not retired by the stale deletion.
    t.actors[0]!.homeDeviceId = 'desk';
    t.runtime.reconcile([]);
    await new Promise(resolve => setTimeout(resolve, 20));
    // Only the first, failed attempt ever asked to disable it.
    expect(t.calls.filter(call => call.method === 'PATCH' && (call.data as { disabled?: boolean }).disabled)).toHaveLength(1);
    expect(t.actors[0]!.disabled).toBeFalsy();
  });

  it('keeps retrying to retire a companion deleted on its home until it succeeds', async () => {
    let fail = true;
    const t = setup({ home: 'desk', handler: (_route, method, data) => {
      if (method === 'PATCH' && (data as { disabled?: boolean }).disabled && fail) throw rejection(503, 'UNAVAILABLE');
      return {};
    } });
    await expect(t.runtime.retire('bot_mia')).rejects.toThrow('UNAVAILABLE');
    expect(t.state.bot('bot_mia')?.retirePending).toBe(true);
    fail = false;
    t.runtime.reconcile([]);
    await vi.waitFor(() => expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined());
    expect(t.actors[0]!.disabled).toBe(true);
    expect(t.local.host.createProfile).not.toHaveBeenCalled();
  });
});

// v192 control.test.ts 的本机停用与持久化恢复。补测同一设备在两次写之间被另一安装接管。
describe('本机停用的安装条件', () => {
  const key = 'companion.install.v1';
  const marker = 'companion.deleted.v2:actor-1';
  const condition = { expectedInstallationId: 'dev-A', expectedInstallRevision: 7 };
  const mine = { key, value: { deviceId: 'desk', installationId: 'dev-A' }, revision: 7 };
  const options = { home: 'desk', installationId: 'dev-A', installRetirement: () => true, deleteDisposition: () => true };
  const disabled = { id: 'actor-1', kind: 'bot', externalId: 'bot_mia', disabled: true, homeDeviceId: null, deleteDisposition: 'keep_project' };

  it.each([true, false])('两步由真人带相同条件，处置能力独立协商 %s，成功后复读身份', async supportsDisposition => {
    const t = setup({ ...options, deleteDisposition: () => supportsDisposition,
      handler: route => route === '/actors' ? [disabled] : [mine] });
    await t.runtime.retire('bot_mia', { keepLocalProject: true });
    expect(t.calls).toEqual([
      { route: '/preferences?key=' + key, method: 'GET', actorId: 'actor-1' },
      { route: '/preferences', method: 'POST', data: { key: marker, operationId: marker, expectedRevision: 0,
        value: { actorId: 'actor-1', disposition: 'keep_project' }, ...condition } },
      { route: '/actors/actor-1', method: 'PATCH', data: { disabled: true, expectedHomeDeviceId: 'desk', homeDeviceId: null,
        ...condition, ...(supportsDisposition ? { deleteDisposition: 'keep_project' } : {}) } },
      { route: '/actors', method: 'GET' },
    ]);
    expect(t.actors[0]).toMatchObject(disabled);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
  });

  it.each(['POST', 'PATCH'])('在 %s 遇到安装冲突，停止重试、清理原意图且不自动认领', async stage => {
    const t = setup({ ...options, handler: (_route, method) => {
      if (method === stage) throw rejection(409, 'INSTALLATION_CONFLICT');
      return [mine];
    } });
    await t.runtime.retire('bot_mia', { keepLocalProject: true });
    const writes = t.calls.filter(call => call.method !== 'GET');
    expect(writes.map(call => call.method)).toEqual(stage === 'POST' ? ['POST'] : ['POST', 'PATCH']);
    expect(t.runtime.installConfirmed('bot_mia')).toBe(false);
    expect(t.refresh).toHaveBeenCalledOnce();
    expect(t.runtime.isShadowed('bot_mia')).toBe(true);
    expect(t.runtime.shadowIds()).toContain('bot_mia');
    expect(t.actors[0]?.disabled).toBeFalsy();
    const saved = t.state.bot('bot_mia');
    expect(saved?.retirePending).toBeUndefined();
    expect(saved?.retireDisposition).toBeUndefined();
    expect(saved?.retireInstall).toBeUndefined();
    const count = t.calls.length;
    t.runtime.reconcile([]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(t.calls).toHaveLength(count);
  });

  it.each([[], [mine, mine], [{ ...mine, revision: 0 }], [{ ...mine, revision: 1.5 }],
    [{ ...mine, value: { installationId: 'dev-A' } }], [{ ...mine, value: { ...mine.value, deviceId: 'old' } }],
    [{ ...mine, value: { ...mine.value, installationId: 'dev-B' } }]].map(rows => ({ rows })))(
    '拒绝无证明或非本机记录 $rows', async ({ rows }) => {
      const t = setup({ ...options, handler: () => rows });
      await t.runtime.retire('bot_mia');
      expect(t.calls.filter(call => call.method !== 'GET')).toEqual([]);
      expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    });

  it.each(['old server', 'same id new revision', 'unchanged'])('失败后冷启动仍受原安装版本限制 %s', async mode => {
    const t = setup({ ...options, handler: (_route, method) => {
      if (method === 'PATCH') throw rejection(503, 'UNAVAILABLE');
      return [mine];
    } });
    await expect(t.runtime.retire('bot_mia', { keepLocalProject: true })).rejects.toThrow('UNAVAILABLE');
    const savedState = t.files.get('state.json');
    expect(t.state.bot('bot_mia')?.retireInstall).toMatchObject(condition);
    t.runtime.dispose();
    const next = setup({ ...options, savedState, installRetirement: () => mode !== 'old server',
      handler: route => route === '/actors' ? [disabled] : [{ ...mine, revision: mode === 'same id new revision' ? 8 : 7 }] });
    next.runtime.reconcile([]);
    await new Promise<void>(resolve => setImmediate(resolve));
    const writes = next.calls.filter(call => call.method !== 'GET');
    if (mode === 'unchanged') {
      expect(writes).toHaveLength(2);
      for (const call of writes) expect(call.data).toMatchObject(condition);
      expect(next.actors[0]).toMatchObject(disabled);
    } else expect(writes).toHaveLength(0);
    expect(next.state.bot('bot_mia')?.retirePending).toBe(mode === 'old server' ? true : undefined);
  });

  it('旧版待重试没有安装条件，协商升级后不能给它补签', async () => {
    const t = setup({ ...options, handler: () => [mine] });
    t.state.update('bot_mia', 'actor-1', entry => { entry.retirePending = true; });
    t.runtime.reconcile([]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(t.calls).toEqual([]);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    expect(t.runtime.isShadowed('bot_mia')).toBe(true);
  });

  it('停用进行中，迟到的空偏好不能触发后台认领，重连也不能重复提交', async () => {
    let completeCheck!: () => void;
    const checking = new Promise<never[]>(resolve => { completeCheck = () => resolve([]); });
    const t = setup({ ...options, handler: async (route, method) => {
      if (route === '/preferences' && method === 'GET') return checking;
      if (method === 'POST') {
        completeCheck();
        t.runtime.reconcile([]);
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      return route === '/actors' ? [disabled] : [mine];
    } });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await t.runtime.retire('bot_mia');
    expect(t.calls.filter(call => call.method === 'POST').map(call => call.data)).toEqual([expect.objectContaining({ key: marker })]);
    expect(t.calls.filter(call => call.method === 'PATCH')).toHaveLength(1);
  });

  it('复读期间本地状态被另一个主体接管，不能覆盖其记录', async () => {
    const t = setup({ ...options, handler: () => {
      t.state.update('bot_mia', 'new', entry => { entry.prefsSeeded = true; });
      return [mine];
    } });
    await t.runtime.retire('bot_mia');
    expect(t.calls.map(call => call.method)).toEqual(['GET']);
    expect(t.state.bot('bot_mia')).toMatchObject({ actorId: 'new', prefsSeeded: true });
  });

  it('停用时主力已更换，刷新归属并停止旧意图', async () => {
    const t = setup({ ...options, handler: (_route, method) => {
      if (method === 'PATCH') throw rejection(409, 'HOME_DEVICE_CONFLICT', { homeDeviceId: 'new-device' });
      return [mine];
    } });
    await t.runtime.retire('bot_mia');
    expect(t.refresh).toHaveBeenCalledOnce();
    expect(t.actors[0]?.homeDeviceId).toBe('new-device');
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    expect(t.state.bot('bot_mia')?.retireConflict).toBeUndefined();
  });

  it('读安装失败只重试决定停用时已确认的版本，同 ID 重签也不能续用', async () => {
    let revision = 7;
    const t = setup({ ...options, handler: route => {
      if (route === '/preferences') return [mine];
      if (revision === 7) throw new Error('ECONNRESET');
      return [{ ...mine, revision }];
    } });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia')).toBe(true));
    await expect(t.runtime.retire('bot_mia')).rejects.toThrow('ECONNRESET');
    expect(t.state.bot('bot_mia')?.retireInstall).toMatchObject(condition);
    revision = 8;
    t.runtime.reconcile([]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    expect(t.calls.filter(call => call.method !== 'GET')).toEqual([]);
  });

  it('认领 POST 的历史回执不能证明仍是当前安装，必须重读确切版本', async () => {
    const t = setup({ ...options, handler: (route, method) => {
      if (method === 'POST') return { ...mine, revision: 1 };
      return route === '/preferences' ? [] : [mine];
    } });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(t.runtime.installConfirmed('bot_mia')).toBe(false);
    expect(t.runtime.isShadowed('bot_mia')).toBe(true);
    expect(t.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  it.each(['replace', 'dispose', 'capability'])('标记完成时 %s 不再投递 PATCH，也不跨主体清理', async change => {
    let enabled = true;
    const t = setup({ ...options, installRetirement: () => enabled, handler: (_route, method) => {
      if (method === 'POST') {
        if (change === 'dispose') t.runtime.dispose();
        if (change === 'replace') {
          t.actors[0] = { ...t.actors[0]!, id: 'new' };
          t.state.update('bot_mia', 'new', entry => { entry.prefsSeeded = true; });
        }
        if (change === 'capability') enabled = false;
      }
      return [mine];
    } });
    const result = t.runtime.retire('bot_mia');
    if (change === 'capability') await expect(result).rejects.toThrow('PERMISSION_DENIED');
    else await result;
    expect(t.calls.map(call => call.method)).toEqual(['GET', 'POST']);
    if (change === 'replace') expect(t.state.bot('bot_mia')).toMatchObject({ actorId: 'new', prefsSeeded: true });
    if (change === 'capability') expect(t.state.bot('bot_mia')?.retireInstall).toMatchObject(condition);
  });

  it.each(['old', 'disabled', 'duplicate', 'wrong disposition'])('没有充分依据时不能在本机确认停用 %s', async mode => {
    const t = setup({ ...options, handler: route => {
      if (route !== '/actors') return [mine];
      if (mode === 'duplicate') return [disabled, disabled];
      if (mode === 'disabled') return [{ ...disabled, homeDeviceId: 'desk' }];
      if (mode === 'wrong disposition') return [{ ...disabled, deleteDisposition: 'purge' }];
      return [];
    } });
    await expect(t.runtime.retire('bot_mia')).rejects.toThrow(/UNCONFIRMED/);
    expect(t.actors[0]?.disabled).toBeFalsy();
    expect(t.state.bot('bot_mia')?.retirePending).toBe(true);
  });

  it('明确重新接管同一安装时重新认领，不让冲突标志跨越新版本', async () => {
    const t = setup({ ...options, handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') return [mine, { key: 'companion.profile.v1', value: MIA, revision: 1 }];
      if (route === '/preferences?key=' + key) return [{ ...mine, revision: 8 }];
      if (route === '/conversations') return { id: ROOM };
      if (route.includes('/messages?')) return [];
      return {};
    } });
    t.state.update('bot_mia', 'actor-1', entry => { entry.retireConflict = true; });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
    expect(t.calls.filter(call => call.route === '/preferences' && call.method === 'POST').map(call => call.data))
      .toContainEqual({ operationId: 'cinstall:actor-1:dev-A:7', key, expectedRevision: 7, value: mine.value });
    expect(t.state.bot('bot_mia')?.retireConflict).toBeUndefined();
  });

  it('PATCH 回执丢失时复读停用与处置，不重复写标记', async () => {
    const t = setup({ ...options, handler: (route, method) => {
      if (method === 'PATCH') throw new Error('ECONNRESET');
      return route === '/actors' ? [disabled] : [mine];
    } });
    await t.runtime.retire('bot_mia', { keepLocalProject: true });
    expect(t.actors[0]).toMatchObject(disabled);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
  });

  it.each(['REVISION_CONFLICT', 'INVALID_INPUT', 'NOT_HOME'])('受保护请求不因 %s 删除条件或绕过标记', async code => {
    const t = setup({ ...options, handler: (_route, method) => {
      if (method === (code === 'REVISION_CONFLICT' ? 'POST' : 'PATCH')) {
        throw rejection(code === 'REVISION_CONFLICT' ? 409 : code === 'NOT_HOME' ? 403 : 400, code);
      }
      return [mine];
    } });
    await expect(t.runtime.retire('bot_mia', { keepLocalProject: true })).rejects.toThrow(code);
    expect(t.calls.filter(call => call.method === 'PATCH')).toHaveLength(code === 'REVISION_CONFLICT' ? 0 : 1);
    expect(t.actors[0]?.disabled).toBeFalsy();
  });
});

describe('retirement proof on reconnect', () => {
  const local = [{ id: 'bot_mia', status: 'active' }];
  const marker = { key: 'companion.deleted.v2:actor-1', value: { actorId: 'actor-1', disposition: 'keep_project' } };
  const inspect = () => vi.fn(async (_botId: string, _disposition: string, assertCurrent: () => void) => assertCurrent());
  function retired(handler: ApiHandler = () => [marker], bound = true) {
    const onRetiredCopy = inspect();
    const t = setup({ home: null, handler, onRetiredCopy });
    t.actors[0]!.disabled = true;
    if (bound) t.state.update('bot_mia', 'actor-1', entry => { entry.demoted = true; });
    return { ...t, onRetiredCopy };
  }
  const tick = () => new Promise<void>(done => setImmediate(done));

  it('reads actor.deleteDisposition directly on reconnect without querying preferences', async () => {
    const t = retired();
    t.actors[0]!.deleteDisposition = 'keep_project';
    t.runtime.reconcile(local);
    t.runtime.reconcile(local);
    await tick();
    t.runtime.reconcile(local);
    expect(t.calls).toEqual([]);
    expect(t.onRetiredCopy).toHaveBeenCalledExactlyOnceWith('bot_mia', 'keep_project', expect.any(Function));
    expect(t.runtime.isShadowed('bot_mia')).toBe(true);
  });

  it('checks the human v2 preference once, retaining an offline copy through retry', async () => {
    let attempts = 0;
    const t = retired(() => {
      if (!attempts++) throw new Error('ECONNRESET');
      return [marker];
    });
    t.runtime.reconcile(local);
    await tick();
    expect(t.onRetiredCopy).not.toHaveBeenCalled();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      t.runtime.reconcile(local);
      t.runtime.reconcile(local);
      await tick();
      expect(t.calls).toHaveLength(2);
      expect(t.calls[1]).toEqual({ route: '/preferences?key=companion.deleted.v2%3Aactor-1', method: 'GET', actorId: undefined, data: undefined });
      expect(t.onRetiredCopy).toHaveBeenCalledExactlyOnceWith('bot_mia', 'keep_project', expect.any(Function));
    } finally { clock.mockRestore(); }
  });

  it.each(['unbound', 'replaced', 'wrong actor', 'legacy', 'other home', 'undefined home', 'not disabled', 'duplicate'])(
    'never infers a disposition from %s', async change => {
      const t = retired(() => [marker], change !== 'unbound');
      const actor = t.actors[0]!;
      actor.deleteDisposition = 'purge';
      if (change === 'wrong actor') actor.id = 'another';
      if (change === 'legacy') actor.homeDeviceId = 'desk';
      if (change === 'other home') actor.homeDeviceId = 'other';
      if (change === 'undefined home') delete actor.homeDeviceId;
      if (change === 'not disabled') actor.disabled = false;
      if (change === 'duplicate' || change === 'replaced') t.actors.push({ ...actor, id: 'other', disabled: change === 'duplicate' });
      t.runtime.reconcile(local);
      await tick();
      t.runtime.reconcile(local);
      await tick();
      expect(t.onRetiredCopy).not.toHaveBeenCalled();
      expect(t.calls).toEqual([]);
    });

  it.each(['cancel', 'switch', 'replacement', 'repair', 'removed profile'])('drops a late proof after %s', async change => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const t = retired(async () => { await held; return [marker]; });
    t.runtime.reconcile(local);
    expect(t.calls).toHaveLength(1);
    if (change === 'cancel') t.runtime.dispose();
    if (change === 'switch') t.actors[0]!.homeDeviceId = 'other';
    if (change === 'replacement') t.actors.push({ ...t.actors[0]!, id: 'new', disabled: false });
    if (change === 'repair') {
      t.actors[0]!.disabled = false;
      t.runtime.reconcile(local);
      t.actors[0]!.disabled = true;
    }
    if (change === 'removed profile') t.runtime.reconcile([]);
    release();
    await tick();
    expect(t.onRetiredCopy).not.toHaveBeenCalled();
  });

  it('keeps content when the guard changes during a review, then rechecks on reconnect', async () => {
    const t = retired();
    let committed = 0;
    t.onRetiredCopy.mockImplementationOnce(async (_id, _choice, assertCurrent) => {
      t.actors[0]!.homeDeviceId = 'desk';
      assertCurrent();
      committed++;
    });
    t.runtime.reconcile(local);
    await tick();
    expect(committed).toBe(0);
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    expect(t.calls.every(call => call.method === 'GET')).toBe(true);
  });
});

describe('installation guard', () => {
  const guarded = (owner: string | { installationId: string; deviceId: string } | null) => {
    const record = typeof owner === 'string' ? { installationId: owner } : owner;
    const prefs = new Map<string, { value: unknown; revision: number }>([['companion.profile.v1', { value: { ...MIA, name: 'Mia (cloud)' }, revision: 1 }],
      ...(record ? [['companion.install.v1', { value: record, revision: 1 }] as const] : [])]);
    return setup({ home: 'desk', installationId: 'install-a', handler: (route, method, data) => {
      if (route === '/preferences' && method === 'GET') return [...prefs].map(([key, row]) => ({ key, ...row }));
      if (route === '/preferences') {
        const body = data as { key: string; value: unknown; expectedRevision: number };
        const current = prefs.get(body.key)?.revision ?? 0;
        if (current !== body.expectedRevision) throw rejection(409, 'REVISION_CONFLICT', { revision: current });
        prefs.set(body.key, { value: body.value, revision: current + 1 });
        return { revision: current + 1 };
      }
      if (route === '/conversations') return { id: ROOM };
      if (route.includes('/messages?')) return [];
      return {};
    } });
  };

  it.each(['install-a', 'install-b'])('旧安装记录 %s 没有设备字段时按安装归属判断，不自动认领', async (owner) => {
    const t = guarded(owner);
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia') || t.runtime.isShadowed('bot_mia')).toBe(true));
    expect(t.runtime.installConfirmed('bot_mia')).toBe(owner === 'install-a');
    expect(t.runtime.isShadowed('bot_mia')).toBe(owner !== 'install-a');
    expect(t.calls.filter(call => call.method === 'POST' && (call.data as { key?: string }).key === 'companion.install.v1')).toHaveLength(0);
  });

  it('shadows a companion another installation on this device runs', async () => {
    const t = guarded({ installationId: 'install-b', deviceId: 'desk' });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    // Not confirmed while the claim is still being read: execution polling stays off.
    expect(t.runtime.installConfirmed('bot_mia')).toBe(false);
    await vi.waitFor(() => expect(t.runtime.isShadowed('bot_mia')).toBe(true));
    expect(t.runtime.installConfirmed('bot_mia')).toBe(false);
    expect(t.runtime.shadowIds()).toEqual(['bot_mia']);
    await t.runtime.syncNow();
    expect(t.calls.some(call => call.method === 'POST' && call.route === '/preferences' && (call.data as { key: string }).key !== 'companion.install.v1')).toBe(false);
    // Taking over from this installation overwrites the claim.
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
    expect(t.runtime.isShadowed('bot_mia')).toBe(false);
    expect(t.calls.some(call => call.method === 'POST' && (call.data as { key?: string; value?: unknown }).key === 'companion.install.v1'
      && (call.data as { value: { installationId: string } }).value.installationId === 'install-a')).toBe(true);
  });

  it('deletes only the local copy when the installation check shows another Cindy here runs it', async () => {
    const t = guarded({ installationId: 'install-b', deviceId: 'desk' });
    // Deleted before the check finished: confirm first, never disable the other installation's companion.
    await t.runtime.retire('bot_mia');
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();

    const mine = guarded(null);
    await mine.runtime.retire('bot_mia');
    expect(mine.calls.filter(call => call.method === 'PATCH')).toEqual([expect.objectContaining({ data: expect.objectContaining({ disabled: true }) })]);
  });

  it('claims a companion just handed here before retiring it, and leaves it to the installation that won', async () => {
    const handed = guarded({ installationId: 'install-x', deviceId: 'laptop' });
    await handed.runtime.retire('bot_mia');
    const order = handed.calls.map(call => call.method === 'POST' ? `POST ${(call.data as { key?: string }).key}` : `${call.method} ${call.route}`);
    expect(order.indexOf('POST companion.install.v1')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('POST companion.install.v1')).toBeLessThan(order.indexOf('PATCH /actors/actor-1'));

    // The other Cindy on this computer claimed it first: deleting here never disables it.
    const lost = setup({ home: 'desk', installationId: 'install-a', handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') return [{ key: 'companion.profile.v1', value: MIA, revision: 1 },
        { key: 'companion.install.v1', value: { installationId: 'install-x', deviceId: 'laptop' }, revision: 1 }];
      if (route === '/preferences') throw rejection(409, 'REVISION_CONFLICT', { revision: 2 });
      return {};
    } });
    await lost.runtime.retire('bot_mia');
    expect(lost.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(lost.state.bot('bot_mia')?.retirePending).toBeUndefined();
  });

  it('hides the copy before this installation claims it during a take-over', async () => {
    let demotedAtClaim: boolean | undefined;
    let state: { isDemoted: (botId: string) => boolean } | undefined;
    const t = setup({ home: 'laptop', installationId: 'install-a', handler: (route, method, data) => {
      if (route === '/preferences' && method === 'GET') return [{ key: 'companion.profile.v1', value: MIA, revision: 1 },
        { key: 'companion.install.v1', value: { installationId: 'install-b', deviceId: 'desk' }, revision: 1 }];
      if (route === '/preferences' && (data as { key?: string }).key === 'companion.install.v1') demotedAtClaim = state?.isDemoted('bot_mia');
      if (route === '/preferences') return { revision: 2 };
      if (route === '/conversations') return { id: ROOM };
      if (route.includes('/messages?')) return [];
      return {};
    } });
    state = t.state;
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
    expect(demotedAtClaim).toBe(true);
    expect(t.state.isDemoted('bot_mia')).toBe(false);
  });

  it('claims an unclaimed companion for this installation and then syncs it', async () => {
    const t = guarded(null);
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.calls.some(call => call.method === 'POST' && (call.data as { key?: string }).key === 'companion.install.v1')).toBe(true));
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia')).toBe(true));
    expect(t.runtime.isShadowed('bot_mia')).toBe(false);
    await t.runtime.syncNow();
    expect(t.calls.some(call => call.method === 'POST' && (call.data as { key?: string }).key === 'companion.profile.v1')).toBe(true);
  });

  it('never takes a companion handed back to this computer from the other installation here automatically', async () => {
    const t = guarded({ installationId: 'install-b', deviceId: 'desk' });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.demoted = true; });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.calls.some(call => call.method === 'PATCH')).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(t.calls.some(call => call.method === 'POST' && (call.data as { key?: string }).key === 'companion.install.v1')).toBe(false);
    expect(t.local.host.updateProfile).not.toHaveBeenCalled();
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    // The user's explicit take-over still moves it to this installation.
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
  });

  it('hides a copy handed here before confirming the home with the server', async () => {
    let demotedAtPatch: boolean | undefined;
    let state: { isDemoted: (botId: string) => boolean } | undefined;
    const t = setup({ home: 'desk', handler: (route, method) => {
      if (method === 'PATCH') { demotedAtPatch = state?.isDemoted('bot_mia'); return {}; }
      if (route === '/preferences') return method === 'GET' ? [{ key: 'companion.profile.v1', value: MIA, revision: 1 }] : { revision: 1 };
      if (route === '/conversations') return { id: ROOM };
      if (route.includes('/messages?')) return [];
      return {};
    } });
    state = t.state;
    t.runtime.reconcile([]);
    await vi.waitFor(() => expect(t.local.host.createProfile).toHaveBeenCalledOnce());
    expect(demotedAtPatch).toBe(true);
    await vi.waitFor(() => expect(t.state.isDemoted('bot_mia')).toBe(false));
  });

  it('takes over an existing, never-synced copy handed here before this computer saw the move', async () => {
    // Another computer's installation ran it; this device's own copy was never demoted.
    const t = guarded({ installationId: 'install-x', deviceId: 'laptop' });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia')).toBe(true));
    await vi.waitFor(() => expect(t.local.host.updateProfile).toHaveBeenCalledOnce());
    expect(t.calls.find(call => call.method === 'PATCH')?.data).toEqual({ homeDeviceId: 'desk', expectedHomeDeviceId: 'desk' });
    expect(t.calls.some(call => call.method === 'POST' && (call.data as { key?: string; value?: unknown }).key === 'companion.install.v1'
      && JSON.stringify((call.data as { value: unknown }).value) === JSON.stringify({ installationId: 'install-a', deviceId: 'desk' }))).toBe(true);
    await vi.waitFor(() => expect(t.state.isDemoted('bot_mia')).toBe(false));
    expect(t.runtime.isShadowed('bot_mia')).toBe(false);
  });

  const here = [{ id: 'bot_mia', status: 'active' }];
  const clone = [{ key: 'companion.install.v1', value: { installationId: 'install-a', deviceId: 'old' }, revision: 4 }];

  it.each(['move', 'replace', 'dispose'])('ignores a late install read after %s', async change => {
    let resolve!: (rows: typeof clone) => void;
    const read = new Promise<typeof clone>(done => { resolve = done; });
    const t = setup({ home: 'desk', installationId: 'install-a', handler: () => read });
    t.runtime.reconcile(here);
    if (change === 'move') t.actors[0]!.homeDeviceId = 'other';
    if (change === 'replace') t.actors[0]!.id = 'replacement';
    if (change === 'dispose') t.runtime.dispose();
    resolve([]);
    await new Promise(done => setImmediate(done));
    expect(t.calls.map(call => call.method)).toEqual(['GET']);
    expect(t.runtime.installConfirmed('bot_mia')).toBe(false);
  });

  it('re-checks an installation on this device after the other installation hands it back', async () => {
    let installationId = 'other';
    const t = setup({ home: 'desk', installationId: 'mine', handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') return [
        { key: 'companion.profile.v1', value: MIA, revision: 1 },
        { key: 'companion.install.v1', value: { installationId, deviceId: 'desk' }, revision: 1 },
      ];
      if (route === '/conversations') return { id: ROOM };
      if (route.includes('/messages?')) return [];
      return {};
    } });
    t.state.update('bot_mia', 'actor-1', row => { row.demoted = true; });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.runtime.reconcile(here);
    await new Promise(done => setImmediate(done));
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    installationId = 'mine';
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121_000);
    try {
      t.runtime.reconcile(here);
      await new Promise(done => setImmediate(done));
      expect(t.state.isDemoted('bot_mia')).toBe(false);
      expect(t.local.host.updateProfile).toHaveBeenCalledOnce();
    } finally { clock.mockRestore(); }
  });

  it.each(['in', 'out'])('accepts authoritative %s move when its notification precedes the matching HTTP response', async direction => {
    const arriving = direction === 'in';
    const target = arriving ? 'desk' : 'laptop';
    let release!: () => void;
    const moved = new Promise<void>(done => { release = done; });
    const t = setup({ home: arriving ? 'laptop' : 'desk', devices: [device('laptop')], handler: (route, method) => {
      if (method === 'PATCH') return moved;
      if (route === '/preferences') return method === 'GET' ? [{ key: 'companion.profile.v1', value: MIA, revision: 1 }] : { revision: 1 };
      if (route === '/conversations') return { id: ROOM };
      return [];
    } });
    const action = arriving ? t.runtime.takeOver('bot_mia') : t.runtime.transfer('bot_mia', target);
    await vi.waitFor(() => expect(t.calls.some(call => call.method === 'PATCH')).toBe(true));
    t.actors[0] = { ...t.actors[0]!, homeDeviceId: target };
    t.runtime.reconcile(here);
    release();
    expect(await action).toEqual({ ok: true });
    expect(t.state.isDemoted('bot_mia')).toBe(!arriving);
    expect(t.local.host.createProfile).toHaveBeenCalledTimes(arriving ? 1 : 0);
  });

  it('does not overlap a manual take-over with an automatic claim', async () => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const t = setup({ home: 'desk', handler: (_route, method) => method === 'PATCH' ? held : [] });
    t.runtime.reconcile([]);
    const result = await t.runtime.takeOver('bot_mia');
    release();
    expect(result).toEqual({ ok: false, code: 'BUSY' });
    expect(t.calls.filter(call => call.method === 'PATCH')).toHaveLength(1);
  });

  it('ignores an old home acknowledgement even if the same actor has since moved back', async () => {
    let release!: () => void;
    const ack = new Promise<void>(done => { release = done; });
    let patches = 0;
    const t = setup({ home: 'desk', installationId: 'install-a', handler: (_route, method) => {
      if (method === 'GET') return clone;
      if (method === 'PATCH' && ++patches === 1) return ack;
      throw new Error('OFFLINE');
    } });
    t.runtime.reconcile(here);
    await vi.waitFor(() => expect(patches).toBe(1));
    t.actors[0]!.homeDeviceId = 'other';
    t.runtime.reconcile(here);
    t.actors[0]!.homeDeviceId = 'desk';
    t.runtime.reconcile(here);
    release();
    await new Promise(done => setImmediate(done));
    expect(t.calls.filter(call => call.method === 'POST')).toEqual([]);
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    expect(patches).toBe(2);
  });

  it('does not lift demotion when a take-over loses the home during materialization', async () => {
    let release!: () => void;
    const update = new Promise<void>(done => { release = done; });
    const t = setup({ home: 'laptop' });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    vi.mocked(t.local.host.updateProfile).mockImplementationOnce(() => update);
    const taking = t.runtime.takeOver('bot_mia');
    await vi.waitFor(() => expect(t.local.host.updateProfile).toHaveBeenCalledOnce());
    t.actors[0]!.homeDeviceId = 'other';
    t.runtime.reconcile(here);
    release();
    expect(await taking).toMatchObject({ ok: false });
    expect(t.state.isDemoted('bot_mia')).toBe(true);
    expect(t.local.host.ensureCanonicalSession).not.toHaveBeenCalled();
    const since = t.state.bot('bot_mia')?.demotedAt;
    expect(since).toEqual(expect.any(Number));
    t.runtime.reconcile(here);
    expect(t.state.bot('bot_mia')?.demotedAt).toBe(since);
  });

  it('迁出前开始、迁出后落盘的回复留在原机，迁回后仍能上传新回复', async () => {
    const started = Date.now() - 1000;
    const pendingReplyClientId = vi.fn((sessionId: string) => sessionId === 'session-1' ? 'streaming' : undefined);
    const t = setup({ home: 'desk', pendingReplyClientId, rowsAfter: async (_sessionId, cursor) =>
      t.local.rows.filter(row => row.createdAt > cursor.createdAt || (row.createdAt === cursor.createdAt && row.id > cursor.id)) });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.state.update('bot_mia', 'actor-1', entry => {
      entry.mirror = { sessionId: 'session-1', createdAt: started - 1, id: 'before' };
    });
    t.actors[0]!.homeDeviceId = 'laptop';
    t.runtime.reconcile(here);
    const reply = { role: 'assistant', agentMeta: null, content: JSON.stringify([{ type: 'text', text: '原机回复' }]) };
    t.local.rows.push({ ...reply, id: 'late', clientId: 'streaming', createdAt: started });
    expect(await t.runtime.takeOver('bot_mia')).toEqual({ ok: true });
    t.local.rows.push({ ...reply, id: 'fresh', clientId: 'new', createdAt: Date.now() });
    await t.runtime.syncNow();
    const imports = t.calls.filter(call => call.route.endsWith('/import')).map(call => call.data);
    expect(imports).toMatchObject([{ messages: [{ sourceId: 'cindy:session-1:fresh' }] }]);
    expect(t.state.bot('bot_mia')?.mirror?.localOnly).toContain('streaming');
    expect(t.local.rows.map(row => row.id)).toEqual(['late', 'fresh']);
  });

  it('binds the installation confirmation to the active actor before the next reconcile', async () => {
    const t = guarded({ installationId: 'install-a', deviceId: 'desk' });
    t.runtime.reconcile(here);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia', 'actor-1')).toBe(true));
    t.actors[0] = { ...t.actors[0]!, id: 'new' };
    expect(t.runtime.installConfirmed('bot_mia', 'actor-1')).toBe(false);
    expect(t.runtime.installConfirmed('bot_mia', 'new')).toBe(false);
    t.runtime.reconcile(here);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia', 'new')).toBe(true));
    expect(t.runtime.installConfirmed('bot_mia', 'actor-1')).toBe(false);
  });

  it('rechecks the installation before retirement even inside the ownership cache window', async () => {
    let installationId = 'mine';
    const t = setup({ home: 'desk', installationId, handler: (route, method) => {
      if (route === '/preferences' && method === 'GET') return [
        { key: 'companion.install.v1', value: { installationId, deviceId: 'desk' }, revision: 2 },
      ];
      return {};
    } });
    t.runtime.reconcile(here);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia', 'actor-1')).toBe(true));
    installationId = 'other';
    await t.runtime.retire('bot_mia');
    expect(t.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    expect(t.runtime.isShadowed('bot_mia')).toBe(true);
  });

  it('does not let old actor evidence authorize retirement of a new namesake', async () => {
    const t = setup({ home: 'desk' });
    t.state.update('bot_mia', 'old', entry => { entry.prefsSeeded = true; });
    await t.runtime.retire('bot_mia');
    expect(t.calls).toEqual([]);
    expect(t.state.bot('bot_mia')?.actorId).toBe('old');
  });

  it('clears a lost retirement response after the original profile has already gone', () => {
    const t = setup({ home: 'desk' });
    t.state.update('bot_mia', 'actor-1', entry => { entry.retirePending = true; });
    t.actors[0]!.disabled = true;
    t.runtime.reconcile([]);
    expect(t.state.bot('bot_mia')?.retirePending).toBeUndefined();
    expect(t.calls).toEqual([]);
  });

  it('does not let a late history room overwrite the replacement actor', async () => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const t = setup({ home: 'other', handler: async route => {
      await held;
      return route === '/conversations' ? { id: ROOM } : [];
    } });
    const history = t.runtime.transcript('bot_mia');
    t.actors[0] = { ...t.actors[0]!, id: 'new' };
    t.state.update('bot_mia', 'new', row => { row.demoted = true; });
    t.runtime.reconcile(here);
    release();
    await expect(history).rejects.toThrow('COMPANION_HOME_CHANGED');
    expect(t.state.bot('bot_mia')).toMatchObject({ actorId: 'new', demoted: true });
  });

  it('does not copy a retirement pending for an old actor to its replacement', async () => {
    const t = setup({ home: 'desk' });
    t.state.update('bot_mia', 'retired', entry => { entry.retirePending = true; });
    t.runtime.reconcile(here);
    await new Promise(done => setImmediate(done));
    expect(t.calls).toEqual([]);
    expect(t.actors[0]!.disabled).toBeFalsy();
  });

  it('treats a disk-cloned installationId whose cloud record belongs to another deviceId as handed and updates deviceId', async () => {
    const t = guarded({ installationId: 'install-a', deviceId: 'old-mac' });
    t.local.setProfile({ status: 'active', displayName: 'Mia', description: '' });
    t.runtime.reconcile([{ id: 'bot_mia', status: 'active' }]);
    await vi.waitFor(() => expect(t.runtime.installConfirmed('bot_mia')).toBe(true));
    await vi.waitFor(() => expect(t.local.host.updateProfile).toHaveBeenCalledOnce());
    expect(t.calls.some(call => call.method === 'POST'
      && (call.data as { key?: string; value?: unknown }).key === 'companion.install.v1'
      && JSON.stringify((call.data as { value: unknown }).value) === JSON.stringify({ installationId: 'install-a', deviceId: 'desk' }))).toBe(true);
    expect(t.runtime.isShadowed('bot_mia')).toBe(false);
  });
});

describe('merging copies of Cindy', () => {
  function mergeSetup(options: { sourceHome: string; flush?: ReturnType<typeof vi.fn>; turnActive?: () => boolean;
    canonicalSession?: CompanionCloudHost['canonicalSession']; paused?: (botId: string) => boolean }) {
    const order: string[] = [];
    const flush = options.flush ?? vi.fn(async () => { order.push('flush'); return { ok: true as const }; });
    const homeLink = { version: vi.fn(async () => 2), targets: vi.fn(async () => []), handOver: vi.fn(async () => ({ ok: true as const })), flush };
    const t = setup({ home: 'desk', homeLink, ...(options.turnActive ? { turnActive: options.turnActive } : {}),
      ...(options.canonicalSession ? { canonicalSession: options.canonicalSession } : {}),
      ...(options.paused ? { paused: options.paused } : {}), handler: (route, method) => {
      if (route === '/preferences') return method === 'GET' ? [{ key: 'companion.profile.v1', value: { ...MIA, templateId: 'cindy' }, revision: 1 }] : { revision: 1 };
      if (route === '/conversations') return { id: ROOM };
      if (route.includes('/messages?')) return [];
      if (route.endsWith('/import')) return {};
      if (method === 'PATCH') { order.push(`patch ${route}`); return {}; }
      throw new Error(`unexpected ${method} ${route}`);
    } });
    t.actors.splice(0, t.actors.length,
      { id: 'actor-keep', kind: 'bot', externalId: 'cindy-default', name: 'Cindy', avatar: null, homeDeviceId: 'desk' },
      { id: 'actor-from', kind: 'bot', externalId: 'bot_lap', name: 'Cindy', avatar: null, homeDeviceId: options.sourceHome });
    return { ...t, order, flush };
  }

  it('has the other copy\'s computer send what it has not sent yet before reading it, and retires it last', async () => {
    const t = mergeSetup({ sourceHome: 'laptop' });
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toMatchObject({ ok: true, merged: 1 });
    expect(t.flush).toHaveBeenCalledWith('laptop', 'bot_lap');
    // Once before reading it, once more right before retiring it.
    expect(t.order).toEqual(['flush', 'flush', 'patch /actors/actor-from']);
  });

  it('does not merge while the other copy is still replying, and leaves it active', async () => {
    const flush = vi.fn(async () => ({ ok: false as const, code: 'BUSY' }));
    const t = mergeSetup({ sourceHome: 'laptop', flush });
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toEqual({ ok: false, code: 'BUSY' });
    expect(t.order).toEqual([]);
  });

  it('sends a copy homed here itself, and waits while it is busy', async () => {
    let busy = true;
    const t = mergeSetup({ sourceHome: 'desk', turnActive: () => busy });
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toEqual({ ok: false, code: 'BUSY' });
    busy = false;
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toMatchObject({ ok: true, merged: 1 });
    expect(t.flush).not.toHaveBeenCalled();
  });

  it('leaves the copies active when the kept Cindy has no task here to take the conversation', async () => {
    const t = mergeSetup({ sourceHome: 'laptop', canonicalSession: async () => null });
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toMatchObject({ ok: false });
    expect(t.order).toEqual(['flush']);
  });

  it('re-checks every copy right before retiring it, and stops when one got busy meanwhile', async () => {
    let calls = 0;
    const flush = vi.fn(async () => (++calls === 1 ? { ok: true as const } : { ok: false as const, code: 'BUSY' }));
    const t = mergeSetup({ sourceHome: 'laptop', flush });
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toEqual({ ok: false, code: 'BUSY' });
    expect(flush).toHaveBeenCalledTimes(2);
    expect(t.order.filter(step => step.startsWith('patch'))).toEqual([]);
  });

  it('does not count a copy as sent when a turn started during its flush', async () => {
    let checks = 0;
    // Idle when asked first, busy once the flush is done.
    const t = mergeSetup({ sourceHome: 'desk', turnActive: () => ++checks > 1 });
    expect(await t.runtime.flushHere('bot_lap')).toEqual({ ok: false, code: 'BUSY' });
  });

  it('stops the merge when a copy\'s main task cannot be told, instead of counting its history as sent', async () => {
    const t = mergeSetup({ sourceHome: 'desk', canonicalSession: async (botId) => {
      if (botId === 'bot_lap') throw new Error('COMPANION_TASK_CONFLICT');
      return 'session-1';
    } });
    expect(await t.runtime.mergeCindy('cindy-default', ['bot_lap'])).toMatchObject({ ok: false });
    expect(t.order.filter(step => step.startsWith('patch'))).toEqual([]);
  });

  it('asks to resume a paused copy, kept or merged, instead of failing part way', async () => {
    const source = mergeSetup({ sourceHome: 'desk', paused: (botId) => botId === 'bot_lap' });
    expect(await source.runtime.mergeCindy('cindy-default', ['bot_lap'])).toEqual({ ok: false, code: 'PAUSED' });
    runtime?.dispose();
    const kept = mergeSetup({ sourceHome: 'laptop', paused: (botId) => botId === 'cindy-default' });
    expect(await kept.runtime.mergeCindy('cindy-default', ['bot_lap'])).toEqual({ ok: false, code: 'PAUSED' });
    expect(kept.flush).not.toHaveBeenCalled();
  });

  it('answers a flush request only as the copy\'s home', async () => {
    const t = mergeSetup({ sourceHome: 'laptop' });
    expect(await t.runtime.flushHere('bot_lap')).toEqual({ ok: false, code: 'HOME_CONFLICT' });
    expect(await t.runtime.flushHere('cindy-default')).toEqual({ ok: true });
  });
});
