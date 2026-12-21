import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledGhost } from '../../../shared/ghost.js';
import { handlePluginTaskRequest, validPluginTaskRequest } from '../taskSlot.js';

const bridge = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: bridge.expose },
  ipcRenderer: { on: vi.fn(), invoke: bridge.invoke },
}));
import '../../../preload/ghostPreload.js';

const tasks = bridge.expose.mock.calls[0][1].tasks;
const handler = vi.fn(async () => [] as unknown[]);
let ghost: InstalledGhost;
beforeEach(() => {
  ghost = {
    enabled: true, taskCapabilityApproved: true, targetCapabilityApproved: true,
    approval: { state: 'approved', revision: 'r' },
    manifest: { imEntrance: true, agent: { tasks: true, targets: true } },
  } as InstalledGhost;
  handler.mockClear();
  bridge.invoke.mockImplementation((channel, payload) => {
    expect(channel).toBe('ghost-pipe:send');
    return handlePluginTaskRequest('p', payload, { getGhost: () => ghost, handler, isCurrent: () => true });
  });
});

describe('IM plugin task bridge', () => {
  it('routes discovery and candidates by caller identity and rejects injected grants', async () => {
    await expect(tasks.capabilities()).resolves.toMatchObject({
      runPreview: true, runProgress: true, followUps: true,
      companionImLanes: true, companionImGroupPluginTools: false,
      operations: expect.arrayContaining(['listBindings', 'setPairingCandidates', 'reportStatus', 'ensureLane', 'listLanes', 'archiveLane', 'resetLane']),
    });
    await expect(tasks.listBindings()).resolves.toEqual([]);
    expect(handler).toHaveBeenLastCalledWith('p', { type: 'tasks-request', kind: 'listBindings' });
    const candidate = { senderId: 'account', routeKey: 'chat', label: 'Contact' };
    await tasks.setPairingCandidates({ candidates: Array(10).fill(candidate) });
    for (const request of [{ pluginId: 'neighbor' }, { botId: 'bot' }, { allowGroupPluginTools: true }]) {
      await expect(tasks.listBindings(request)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    for (const candidates of [null, {}, Array(11).fill(candidate), [{ ...candidate, senderId: ' ' }],
      [{ ...candidate, routeKey: '' }], [{ ...candidate, label: 'x'.repeat(81) }], [{ ...candidate, ownerPaired: true }]]) {
      await expect(tasks.setPairingCandidates({ candidates })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    await tasks.reportStatus({ botId: 'bot', status: 'connected' });
    await expect(tasks.reportStatus({ botId: 'bot', status: 'invalid' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('accepts a bounded tasks.send relay, advertises it, and rejects every other shape', async () => {
    const send = { type: 'tasks-request', kind: 'send', taskId: 'task', requestKey: 'send', expectedRevision: 1, text: '发布时间定了吗？' };
    const relay = { platform: 'wechat', chatType: 'group', chatName: '产品群', sender: { id: 'wxid_a', name: 'Chris', isOwner: false } };
    const handler = vi.fn(async () => ({ runId: 'r' }));
    const deps = { getGhost: () => ghost, handler, isCurrent: () => true };
    expect(await handlePluginTaskRequest('p', { ...send, relay }, deps)).toEqual({ ok: true, data: { runId: 'r' } });
    expect(handler).toHaveBeenLastCalledWith('p', { ...send, relay });
    expect(await handlePluginTaskRequest('p', { type: 'tasks-request', kind: 'capabilities' }, deps))
      .toMatchObject({ ok: true, data: { messageRelay: true } });
    expect(validPluginTaskRequest({ ...send, relay, followUps: true })).toBe(true);
    for (const invalid of [false, null, 1, 'true', {}])
      expect(validPluginTaskRequest({ ...send, relay, followUps: invalid })).toBe(false);
    const withoutChatName = { platform: relay.platform, sender: relay.sender };
    expect(validPluginTaskRequest({ ...send, relay: { ...withoutChatName, chatType: 'direct' } })).toBe(true);
    expect(validPluginTaskRequest({ ...send, relay: { ...relay, platform: ` ${'w'.repeat(32)} ` } })).toBe(true);
    for (const invalid of [
      null, 'wechat', { ...relay, extra: 1 }, { ...relay, sender: { ...relay.sender, extra: 1 } },
      { ...relay, platform: '' }, { ...relay, platform: '  ' }, { ...relay, platform: 'w'.repeat(33) }, { ...relay, platform: 'we\nchat' },
      { ...relay, chatType: 'channel' }, { ...relay, chatName: 'x'.repeat(101) }, { ...relay, chatName: 1 },
      { ...relay, sender: { ...relay.sender, id: '' } }, { ...relay, sender: { ...relay.sender, id: 'x'.repeat(129) } },
      { ...relay, sender: { ...relay.sender, name: ' ' } }, { ...relay, sender: { ...relay.sender, name: 'x'.repeat(65) } },
      { ...relay, sender: { id: 'wxid_a', name: 'Chris' } }, { ...relay, sender: { ...relay.sender, isOwner: 'true' } },
    ]) {
      expect(validPluginTaskRequest({ ...send, relay: invalid })).toBe(false);
    }
    expect(await handlePluginTaskRequest('p', { ...send, relay: { ...relay, extra: 1 } }, deps))
      .toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(handler).toHaveBeenCalledOnce();
    expect(validPluginTaskRequest({ type: 'tasks-request', kind: 'create', requestKey: 'new', title: 'T', relay })).toBe(false);
  });

  it('validates IM lane requests and refuses lane access without current task and target approval', async () => {
    const ref = { botId: 'bot', routeKey: 'chat' };
    await tasks.ensureLane({ ...ref, senderId: 'alice', chatType: 'direct', target: 'canonical' });
    await tasks.listLanes({ botId: 'bot' });
    await tasks.archiveLane({ ...ref, expectedRevision: 1 });
    await tasks.resetLane({ ...ref, expectedRevision: 1 });
    for (const bad of [{ chatType: 'direct', senderId: ' ' }, { chatType: 'group', target: 'canonical' },
      { chatType: 'group', permissionMode: 'auto' }, { chatType: 'group', isOwnerLane: true }]) {
      await expect(tasks.ensureLane({ ...ref, ...bad })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    await expect(tasks.getRun({ runId: 'run', lane: { ...ref, owner: true } })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    delete ghost.targetCapabilityApproved;
    await expect(tasks.readMessages({ lane: ref, taskId: 'task', progressForRun: 'run' }))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it('allows only a local model choice or restoration of the BOT default', async () => {
    const lane = { botId: 'bot', routeKey: 'group' };
    const route = { agentKind: 'pi', providerId: 'local', model: 'text', effort: 'low', fastMode: false };
    await tasks.ensureLane({ ...lane, chatType: 'group', routeOverride: { route } });
    await tasks.setLaneModel({ ...lane, expectedRevision: 1, route });
    await tasks.setLaneModel({ ...lane, expectedRevision: 2, route: 'plugin-default' });
    for (const bad of [{ ...route, agentDeviceId: 'remote' }, { ...route, permissionMode: 'auto' }, {}]) {
      await expect(tasks.setLaneModel({ ...lane, expectedRevision: 1, route: bad })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    await expect(tasks.ensureLane({ ...lane, chatType: 'group', routeOverride: { route, permissionMode: 'auto' } }))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    delete ghost.targetCapabilityApproved;
    await expect(tasks.setLaneModel({ ...lane, expectedRevision: 2, route: 'plugin-default' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('denies target revocation before and after dispatch', async () => {
    handler.mockImplementationOnce(async () => {
      delete ghost.targetCapabilityApproved;
      return ['secret'];
    });
    await expect(tasks.listBindings()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(tasks.setPairingCandidates({ candidates: [] })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
