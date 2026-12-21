import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledGhost } from '../../../shared/ghost.js';
import { handlePluginTaskRequest } from '../taskSlot.js';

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
      operations: expect.arrayContaining(['listBindings', 'setPairingCandidates', 'reportStatus']),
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
