import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearOrcaMcpHydrated, isOrcaMcpHydrated, knownNonOrcaSessionIds } from '../orcaMcpHydrationCache';
import type { EngineKind } from '@cindy/maker-core';
import { beginAppSessionBoundary } from '../../appSessionState.js';
import { applyLeadVendorOptions, createAcpLeadBriefingHandoff, preparePersistedOrcaSessionStart } from '../orcaSessionStartOptions';
import type { MakerSessionCreateOpts } from '../sessionRequest';

function baseOpts(id: string): MakerSessionCreateOpts {
  return {
    id,
    agentKind: 'codex',
    workingDir: '/repo',
    model: 'gpt-5',
  };
}

describe('persisted Orca session start options', () => {
  beforeEach(() => {
    knownNonOrcaSessionIds.clear();
  });

  it.each(['device', 'ssh', 'unmounted', 'unknown', 'setter failed'] as const)(
    'does not claim live ACP tools for %s', async kind => {
      const handoff = createAcpLeadBriefingHandoff({
        currentOwner: () => 'owner', readActiveTeamId: async () => 'team', readRole: async () => 'lead',
      });
      const leadSessionId = 'lead-' + kind;
      const setVendorOptions = vi.fn(async () => {
        if (kind === 'setter failed') throw Error('closed');
      });
      const result = applyLeadVendorOptions(handoff, { leadSessionId, teamId: 'team', newTeam: true }, {
        agentKind: 'acp', workDir: '/repo',
        ...(kind === 'device' ? { agentDeviceId: 'pc' } : {}),
        ...(kind === 'ssh' ? { remoteHostId: 'ssh' } : {}),
        hasAcceptedMcpServer: () => kind === 'unknown' ? undefined : kind !== 'unmounted',
        setVendorOptions,
      }, clearOrcaMcpHydrated);
      if (kind === 'setter failed') await expect(result).rejects.toThrow('closed');
      else await result;
      if (kind === 'device' || kind === 'ssh') expect(setVendorOptions).not.toHaveBeenCalled();
      expect(isOrcaMcpHydrated(leadSessionId)).toBe(false);
      clearOrcaMcpHydrated(leadSessionId);
    },
  );

  it.each(['undelivered', 'already sent', 'revoked', 'team replaced', 'owner changed'] as const)(
    'only gives the replacement runtime the current undelivered promotion (%s)', async state => {
      let owner = 'owner-1';
      let teamId = 'team-1';
      const handoff = createAcpLeadBriefingHandoff({
        currentOwner: () => owner,
        readActiveTeamId: async () => teamId,
        readRole: async () => 'lead',
      });
      const old = handoff.stage('lead', teamId, 'old runtime instructions')!;
      const oldRead = old()!;
      expect(oldRead.text).toBe('old runtime instructions');
      if (state === 'already sent') oldRead.onSent();
      if (state === 'revoked') handoff.revoke('lead');
      if (state === 'team replaced') teamId = 'team-2';
      if (state === 'owner changed') owner = 'owner-2';
      const next = await handoff.forStart('lead', 'instructions for the current Worker');
      const nextRead = next?.();
      expect(nextRead?.text).toBe(state === 'undelivered' ? 'instructions for the current Worker' : undefined);
      nextRead?.onSent();
      expect(old()).toBeUndefined();
      expect(await handoff.forStart('lead', 'must not repeat')).toBeUndefined();
    },
  );

  it.each(['claude-code', 'codex', 'pi', 'acp live', 'acp cold'] as const)(
    'preserves built-in updates but blocks ACP promotion during an account switch (%s)', async (engine) => {
      const acp = engine.startsWith('acp');
      const handoff = createAcpLeadBriefingHandoff({
        currentOwner: () => 'owner', readActiveTeamId: async () => 'team', readRole: async () => 'lead',
      });
      const setVendorOptions = vi.fn(async () => {});
      const clearHydrated = vi.fn();
      const agentKind: EngineKind = engine === 'acp live' || engine === 'acp cold' ? 'acp' : engine;
      const live = engine === 'acp cold' ? undefined : { agentKind, workDir: '/repo', setVendorOptions };
      const input = { leadSessionId: 'lead', teamId: 'team', newTeam: true as const, admittedLeadAgentKind: agentKind };
      const endBoundary = beginAppSessionBoundary();
      try {
        await applyLeadVendorOptions(handoff, input, live, clearHydrated);
      } finally {
        endBoundary();
      }
      expect(handoff.hasPending('lead')).toBe(false);
      expect(clearHydrated).not.toHaveBeenCalled();
      if (acp) {
        expect(setVendorOptions).not.toHaveBeenCalled();
        await applyLeadVendorOptions(handoff, input, live, clearHydrated);
        expect(handoff.hasPending('lead')).toBe(true);
        expect(clearHydrated).toHaveBeenCalledExactlyOnceWith('lead');
      } else {
        expect(setVendorOptions).toHaveBeenCalledExactlyOnceWith({
          orcaRole: 'lead', orcaWorkflowId: 'team', orcaLeadSessionId: 'lead',
        });
      }
    },
  );

  // The execution device has no local team/role row. Its persisted origin must enable
  // the bridge across fresh/resumed starts without turning it into a nested local Worker.
  it.each(['codex', 'claude-code', 'pi'] as const)('enables the remote bridge for %s without a local role', async agentKind => {
    const lead = { leadDeviceId: 'pc', leadDeviceName: 'PC', leadSessionId: 'lead-1', leadTitle: 'Lead', workerLabel: 'tester' };
    const opts = { ...baseOpts('remote-session'), agentKind };
    await preparePersistedOrcaSessionStart('remote-session', opts, {
      getSessionRole: async () => null, getWorkerLink: vi.fn(),
      getRemoteLead: async () => lead, warn: vi.fn(),
    });
    expect(opts.vendorOptions).toMatchObject({ orcaRemoteWorker: true, orcaRemoteLead: lead });
    expect(opts.orcaRole).toBeUndefined();
    expect(opts.userPrompt).toBeUndefined();
    expect(knownNonOrcaSessionIds.has('remote-session')).toBe(false);
  });

  it('reconstructs persisted Lead vendor options and instructions', async () => {
    const opts = baseOpts('lead-session');
    const getWorkerLink = vi.fn();

    await expect(preparePersistedOrcaSessionStart('lead-session', opts, {
      getSessionRole: vi.fn().mockResolvedValue('lead'),
      getWorkerLink,
      warn: vi.fn(),
    })).resolves.toBe(true);

    expect(opts.orcaRole).toBe('lead');
    expect(opts.vendorOptions).toMatchObject({
      orcaRole: 'lead',
      orcaLeadSessionId: 'lead-session',
    });
    expect(opts.userPrompt).toEqual(expect.any(String));
    expect(opts.userPrompt).not.toHaveLength(0);
    expect(getWorkerLink).not.toHaveBeenCalled();
  });

  it('reconstructs persisted Worker link, vendor options, and instructions', async () => {
    const opts = baseOpts('worker-session');

    await expect(preparePersistedOrcaSessionStart('worker-session', opts, {
      getSessionRole: vi.fn().mockResolvedValue('worker'),
      getWorkerLink: vi.fn().mockResolvedValue({
        workerId: 'worker-1',
        teamId: 'team-1',
        leadSessionId: 'lead-session',
      }),
      warn: vi.fn(),
    })).resolves.toBe(true);

    expect(opts.orcaRole).toBe('worker');
    expect(opts.vendorOptions).toMatchObject({
      orcaRole: 'worker',
      orcaWorkflowId: 'team-1',
      orcaLeadSessionId: 'lead-session',
      orcaWorkerId: 'worker-1',
      orcaWorkerSessionId: 'worker-session',
    });
    expect(opts.userPrompt).toEqual(expect.any(String));
    expect(opts.userPrompt).not.toHaveLength(0);
  });

  it('does not cache an explicit Orca role as non-Orca before its row is persisted', async () => {
    const opts = {
      ...baseOpts('worker-session'),
      orcaRole: 'worker' as const,
    };
    knownNonOrcaSessionIds.add('worker-session');
    const getSessionRole = vi.fn().mockResolvedValue(null);

    await expect(preparePersistedOrcaSessionStart('worker-session', opts, {
      getSessionRole,
      getWorkerLink: vi.fn(),
      warn: vi.fn(),
    })).resolves.toBe(false);

    expect(getSessionRole).toHaveBeenCalledWith('worker-session');
    expect(knownNonOrcaSessionIds.has('worker-session')).toBe(false);
  });

  it('does not duplicate instructions when project context follows the Orca prompt', async () => {
    const opts = baseOpts('lead-session');
    const deps = {
      getSessionRole: vi.fn().mockResolvedValue('lead' as const),
      getWorkerLink: vi.fn(),
      warn: vi.fn(),
    };

    await preparePersistedOrcaSessionStart('lead-session', opts, deps);
    opts.userPrompt = `${opts.userPrompt}\n\n<project-context-toc>project context</project-context-toc>`;
    const promptWithProjectContext = opts.userPrompt;
    await preparePersistedOrcaSessionStart('lead-session', opts, deps);

    expect(opts.userPrompt).toBe(promptWithProjectContext);
    expect(deps.getSessionRole).toHaveBeenCalledTimes(1);
  });
});
