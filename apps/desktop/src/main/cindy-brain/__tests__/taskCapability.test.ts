import { describe, expect, it, vi } from 'vitest';
import { ensurePluginTaskApproval, pluginCapabilityApproval, pluginEventTopic, hasPluginTaskApproval, hasPluginTargetApproval, PluginTaskApprovalGate } from '../taskCapability.js';
import { createGhostProductionCallbacks } from './ghostProductionCallbacksFixture.js';
import { ghostInstallApprovalToken } from '../../../shared/ghost.js';
import { handlePluginTaskRequest } from '../taskSlot.js';
import type { InstalledGhost } from '../../../shared/ghost.js';

const legacy = () =>
  ({
    dir: '/unused-test-plugin',
    enabled: true,
    approval: { state: 'approved', revision: 'old' },
    manifest: {
      schemaVersion: 2,
      kind: 'chip',
      entry: 'main.js',
      id: 'p',
      name: 'Plugin',
      version: '1.0.0',
      agent: { tasks: true },
      slots: ['agent'],
    },
  }) as InstalledGhost;

describe('explicit task capability approval', () => {
  it.each(['denied', 'timeout', 'error'] as const)('suppresses serial automatic prompts after %s until Host retry', async outcome => {
    const gate = new PluginTaskApprovalGate();
    const attempt = vi.fn(async () => { if (outcome === 'error') throw new Error('no UI'); return false; });
    await gate.request('p', 'owner:revision', false, attempt).catch(() => false);
    for (let i = 0; i < 20; i++) expect(await gate.request('p', 'owner:revision', false, attempt)).toBe(false);
    expect(attempt).toHaveBeenCalledOnce();
    const retry = vi.fn(async () => true);
    expect(await gate.request('p', 'owner:revision', true, retry)).toBe(true);
    expect(retry).toHaveBeenCalledOnce();
  });
  it('does not bypass pending confirmation, and isolates owner/revision and plugin identities', async () => {
    const gate = new PluginTaskApprovalGate();
    let finish!: (value: boolean) => void;
    const first = gate.request('p', 'owner:r1', false, () => new Promise(resolve => { finish = resolve; }));
    const other = vi.fn(async () => false);
    expect(await gate.request('p', 'owner:r1', true, other)).toBe(false);
    expect(other).not.toHaveBeenCalled();
    finish(false); await first;
    await gate.request('q', 'owner:r1', false, other);
    await gate.request('p', 'owner:r2', false, other);
    await gate.request('p', 'new-owner:r2', false, other);
    expect(other).toHaveBeenCalledTimes(3);
  });
  it('runs the desktop retry callback with a trusted sender, exact physical key and unchanged owner/revision', async () => {
    const g = legacy();
    g.instanceKey = '_ns__team__p';
    g.manifest.subscribe = { topics: ['task-state'] };
    let ownerGeneration = 1;
    let trusted = true;
    const confirm = vi.fn(async () => true)
      .mockImplementationOnce(async () => { ownerGeneration++; return true; })
      .mockImplementationOnce(async () => { g.approval = { state: 'approved', revision: 'new' }; return true; })
      .mockImplementationOnce(async () => { trusted = false; return true; })
      .mockResolvedValueOnce(false);
    const broadcast = vi.fn();
    const approveTaskCapability = vi.fn(async () => true);
    const { request } = createGhostProductionCallbacks<{
      request(event: unknown, id: string, capability: string): Promise<{ granted: boolean }>;
    }>({
      functions: ['requestPluginTaskApproval'],
      callbacks: { request: ['ipcMain.handle', 'ghosts:request-task-approval'] },
    })({
      taskApprovalGate: new PluginTaskApprovalGate(), pluginEventTopic, pluginCapabilityApproval,
      ensurePluginTaskApproval, ghostInstallApprovalToken,
      getActiveDataOwnerPushStamp: () => ({ dataOwnerId: 'current', ownerGeneration }),
      getGhostManager: () => ({ list: () => [g], approveTaskCapability }),
      findGhostForInstanceId: () => g, requireGhostAvailableForActiveSession: vi.fn(),
      broadcastGhostsChanged: broadcast, createWindowGhostInstallConsentPrompt: () => confirm,
      throwIpcError: (code: string) => { throw new Error(code); },
      assertTrustedAppRendererEvent: () => { if (!trusted) throw new Error('untrusted'); },
    });
    const event = { sender: { isDestroyed: () => false } };
    const ask = () => request(event, '_ns__team__p', 'event:task-state');
    await expect(request(event, 'p', 'event:unknown')).rejects.toThrow('INVALID_PARAMS');
    expect(await request(event, 'p', 'event:task-state')).toEqual({ granted: false });
    expect(confirm).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect(await ask()).toEqual({ granted: false });
    await expect(ask()).rejects.toThrow('untrusted');
    trusted = true;
    expect(await ask()).toEqual({ granted: false });
    expect(approveTaskCapability).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ask()).toEqual({ granted: true });
    expect(approveTaskCapability).toHaveBeenCalledExactlyOnceWith('_ns__team__p', 'new', expect.any(Function), 'event:task-state');
    expect(broadcast).toHaveBeenCalledExactlyOnceWith([g]);
  });

  it('requires a current first-use approval for state independent of task control and content', async () => {
    const ghost = legacy();
    ghost.manifest.slots = ['subscribe'];
    delete ghost.manifest.agent;
    ghost.manifest.subscribe = { topics: ['task-state', 'message'] };
    expect(pluginEventTopic('event:message')).toBe('message');
    expect(pluginEventTopic('event:tool-execution')).toBe('tool-execution');
    let active = true;
    const approve = vi.fn(async () => { ghost.approvedEventTopics = ['task-state']; return true; });
    const confirm = vi.fn(async () => false).mockImplementationOnce(async () => { active = false; return true; })
      .mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const request = () => ensurePluginTaskApproval('p', {
      getGhost: () => ghost, isCurrent: () => active, confirm, approve,
    }, 'event:task-state');
    expect(await request()).toBe(false);
    active = true;
    expect(await request()).toBe(false);
    expect(approve).not.toHaveBeenCalled();
    expect(await request()).toBe(true);
    expect(await request()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      added: [expect.objectContaining({ key: 'subscribe:topics:task-state' })],
    }));
    expect(approve).toHaveBeenCalledOnce();
    expect(hasPluginTaskApproval(ghost)).toBe(false);
  });

  it('does not treat a preserved unknown declaration as consent', async () => {
    const ghost = legacy();
    const handler = vi.fn();
    expect(hasPluginTaskApproval(ghost)).toBe(false);
    expect(
      await handlePluginTaskRequest(
        'p',
        { type: 'tasks-request', kind: 'list' },
        {
          getGhost: () => ghost,
          isCurrent: () => true,
          handler,
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(handler).not.toHaveBeenCalled();
    expect(ghost.enabled).toBe(true);
  });
  it.each(['deny', 'account-change', 'approve'] as const)(
    'handles %s without granting on stale or rejected consent',
    async (scenario) => {
      let active = true;
      const ghost = legacy();
      const approve = vi.fn(async (_id, revision, isCurrent) => {
        expect(revision).toBe('old');
        if (!isCurrent()) return false;
        ghost.taskCapabilityApproved = true;
        return true;
      });
      const confirm = vi.fn(async (facts) => {
        expect(facts.added.map((item: { key: string }) => item.key)).toEqual(['agent:tasks']);
        if (scenario === 'account-change') active = false;
        return scenario !== 'deny';
      });
      const deps = { getGhost: () => ghost, isCurrent: () => active, confirm, approve };
      expect(await ensurePluginTaskApproval('p', deps)).toBe(scenario === 'approve');
      expect(approve).toHaveBeenCalledTimes(scenario === 'approve' ? 1 : 0);
      if (scenario === 'approve') {
        await ensurePluginTaskApproval('p', deps);
        expect(confirm).toHaveBeenCalledTimes(1);
      }
    },
  );
  it('does not execute on unavailable UI or a failed receipt write', async () => {
    const handler = vi.fn();
    const ghost = legacy();
    for (const confirm of [
      async () => {
        throw new Error('no UI');
      },
      async () => true,
    ]) {
      const result = await handlePluginTaskRequest(
        'p',
        { type: 'tasks-request', kind: 'list' },
        {
          getGhost: () => ghost,
          isCurrent: () => true,
          handler,
          ensureAuthorized: () =>
            ensurePluginTaskApproval('p', {
              getGhost: () => ghost,
              isCurrent: () => true,
              confirm,
              approve: async () => {
                throw new Error('disk failure');
              },
            }),
        },
      );
      expect(result).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    }
    expect(handler).not.toHaveBeenCalled();
  });
});

// Missing independent consent is the minimal failing input; no provider or Desktop UI needed.
it.each(['missing-declaration', 'old-receipt', 'deny', 'account-change', 'write-failure', 'approve'] as const)(
  'keeps target access separate from old tasks approval: %s', async scenario => {
    const ghost = legacy();
    ghost.taskCapabilityApproved = true;
    if (scenario !== 'missing-declaration') ghost.manifest.agent!.targets = true;
    let current = true;
    const confirm = vi.fn(async facts => {
      expect(facts.added.map((item: { key: string }) => item.key)).toEqual(['agent:targets']);
      if (scenario === 'account-change') current = false;
      return scenario !== 'deny';
    });
    const approve = vi.fn(async (_id, _revision, isCurrent) => {
      if (scenario === 'write-failure') throw new Error('disk failure');
      if (!isCurrent()) return false;
      ghost.targetCapabilityApproved = true;
      return true;
    });
    expect(hasPluginTargetApproval(ghost)).toBe(false);
    expect(hasPluginTaskApproval(ghost)).toBe(true);
    if (scenario !== 'old-receipt') {
      const result = ensurePluginTaskApproval('p', { getGhost: () => ghost, isCurrent: () => current, confirm, approve }, 'targets');
      if (scenario === 'write-failure') await expect(result).rejects.toThrow('disk failure');
      else expect(await result).toBe(scenario === 'approve');
    }
    expect(hasPluginTargetApproval(ghost)).toBe(scenario === 'approve');
    expect(hasPluginTaskApproval(ghost)).toBe(true);
    if (scenario === 'missing-declaration' || scenario === 'old-receipt') expect(confirm).not.toHaveBeenCalled();
    if (scenario === 'approve') {
      await ensurePluginTaskApproval('p', { getGhost: () => ghost, isCurrent: () => current, confirm, approve }, 'targets');
      expect(confirm).toHaveBeenCalledOnce();
    }
  },
);
