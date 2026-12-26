import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AcpAgent, createConsoleLogger, Session, type AcpLineTransport } from '@cindy/maker-core';
import { formatAgentMessage } from '@cindy/orca-workflow';
import { createOrcaInterAgentDispatcher } from '../orcaInterAgentDispatcher.js';
import { applyLeadVendorOptions, createAcpLeadBriefingHandoff, renderOrcaRoleInstructions } from '../orcaSessionStartOptions.js';
import { clearOrcaMcpHydrated, isOrcaMcpHydrated } from '../orcaMcpHydrationCache.js';
import { captureMountedAcpLead } from '../orcaMountedAcpLead.js';

function ordinaryUserMessage(content: string): { type: 'user'; content: string } {
  return { type: 'user', content };
}

describe('Orca Worker report delivery to a mounted local ACP Lead', () => {
  it.each(['approval', 'team', 'owner', 'publication', 'after acceptance', 'final dispatch'] as const)(
    'rechecks %s and keeps a live ACP Lead across Worker report auto-bridge', async change => {
    const id = 'acp-mounted-lead';
    const workDir = path.join(os.tmpdir(), 'acp-mounted-lead-fixture');
    const nativeId = 'native-history-id';
    const history: unknown[] = [];
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const handoff = createAcpLeadBriefingHandoff({
      currentOwner: () => 'owner', readActiveTeamId: async () => 'team', readRole: async () => 'lead',
    });
    let onLine: ((line: string) => void) | undefined;
    const transport: AcpLineTransport = {
      write(line) {
        const request = JSON.parse(line) as { id?: number; method: string; params: Record<string, unknown> };
        calls.push(request);
        const reply = (result: object) => queueMicrotask(() => onLine?.(JSON.stringify({ jsonrpc: '2.0', id: request.id, result })));
        const { method, params } = request;
        if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } } });
        if (method === 'session/new') reply({ sessionId: nativeId });
        if (method === 'session/resume') reply({});
        if (method === 'session/prompt') {
          history.push(params.prompt);
          reply({ stopReason: 'end_turn' });
        }
      },
      onLine(listener) { onLine = listener; return () => { onLine = undefined; }; },
      onClose: () => () => {},
      close: async () => {},
    };
    const engine = new AcpAgent({
      auth: { getState: async () => ({ authenticated: true }), triggerLogin: async () => ({ authenticated: true }), logout: async () => {}, getAuthEnv: async () => ({}) },
      runtimeConfig: {}, binaryPath: '', logger: createConsoleLogger('acp-test'), clientInfo: { name: 'test', version: '1' },
      endpoints: { connect: async () => transport },
      preparePiExtraSpawnConfig: async () => ({
        mcpBridge: { token: 'fixture', servers: [{ name: 'cindy_orca', url: 'http://127.0.0.1:1/mcp/cindy_orca' }] },
      }),
    });
    const opts = { id, agentKind: 'acp' as const, workDir, workingDir: workDir, model: '', providerId: 'acp-plugin:example:example' };
    const handle = await engine.startSession(opts);
    const live = new Session({
      id, workDir, agentKind: 'acp', providerId: opts.providerId, turnStallMs: 0,
      capabilities: handle.negotiatedCapabilities ?? engine.capabilities,
      logger: createConsoleLogger('acp-test'), handle,
    });
    try {
      await live.send(ordinaryUserMessage('original native transcript'));
      await vi.waitFor(() => expect(live.isTurnRunning()).toBe(false));
      expect(handle.hasAcceptedMcpServer?.('cindy_orca')).toBe(true);
      const vendorOptions = { orcaRole: 'lead', orcaWorkflowId: 'team', orcaLeadSessionId: id };
      const briefing = renderOrcaRoleInstructions({ id, vendorOptions })!;
      const clearHydrated = vi.fn(() => clearOrcaMcpHydrated(id));
      const input = { leadSessionId: id, teamId: 'team', newTeam: true as const };
      await applyLeadVendorOptions(handoff, input, live, clearHydrated);
      expect(live.hasAcceptedMcpServer('cindy_orca')).toBe(true);
      expect(isOrcaMcpHydrated(id)).toBe(true);
      const report = { source: 'worker' as const, rawContent: 'finished', workerId: 'worker-1', autoBridge: true as const };
      let activeTeam = 'team';
      let interrupt = false;
      const rows = new Set<string>();
      const createDbMessage = vi.fn(async (_sessionId: string, body: { clientId: string }, opts?: { beforePublish?: () => Promise<void> }) => {
        if (rows.has(body.clientId)) return;
        await opts?.beforePublish?.();
        rows.add(body.clientId);
        if (interrupt && change === 'publication') activeTeam = 'other';
        try {
          await opts?.beforePublish?.();
        } catch (error) {
          rows.delete(body.clientId);
          throw error;
        }
      });
      const readApproval = vi.fn(() => 'approval');
      let dbOwner = {};
      const gate = {
        owner: () => dbOwner,
        live: () => live,
        readTask: async () => ({ agentKind: 'acp', source: 'desktop', status: 'active',
          orcaRole: 'lead' as const, providerId: opts.providerId, workingDir: workDir }),
        readMeta: async () => ({ agentKind: 'acp', providerId: opts.providerId, workDir, approvedPluginEnginePackage: 'approval' }),
        readApproval,
        assertCollabEnabled: async () => {},
        readWorkerLink: async () => ({ teamId: 'team', workerId: 'worker-1', leadSessionId: id }),
        readActiveTeamId: async () => activeTeam,
      };
      const buildCreateOptsForQueuedSession = vi.fn(async () => { throw new Error('unexpected queue'); });
      const cold = vi.fn(async () => { throw new Error('unexpected cold send'); });
      let busy = false;
      let revokeWhenBusy = false;
      let revokeUnderLock = false;
      const abortDirectTurnChangeSet = vi.fn();
      let sequence = 0;
      const dispatcher = createOrcaInterAgentDispatcher({
        createId: () => 'generated-' + ++sequence,
        getSessionMeta: async () => null,
        getSessionRowSnapshot: async () => ({ title: null, status: 'active', userSendAt: null }),
        getLiveSession: () => undefined,
        captureMountedAcpLead: (targetId, workerId) => captureMountedAcpLead(targetId, workerId, gate),
        shouldQueueNewTurn: () => {
          if (revokeWhenBusy) readApproval.mockReturnValue('revoked');
          return busy;
        },
        hasSendToSessionLock: () => false,
        withSendToSessionLock: async (_id, run) => {
          if (revokeUnderLock) readApproval.mockReturnValue('revoked');
          return run();
        },
        buildCreateOptsForQueuedSession,
        enqueueQueuedMessage: () => { throw new Error('unexpected queue'); },
        reserveNextQueuedMessage: async () => false,
        sendToSessionInternal: cold,
        createDbMessage,
        beginDirectTurnChangeSet: async () => {
          await Promise.resolve();
          if (!interrupt) return;
          if (change === 'approval') readApproval.mockReturnValue('revoked');
          if (change === 'team') activeTeam = 'other';
          if (change === 'owner') dbOwner = {};
        },
        abortDirectTurnChangeSet,
        resolveWorkerSenderLabel: async (_workerId, fallback) => fallback,
        isSessionRunningError: () => false,
      });
      const dispatch = (bridge = true) => dispatcher.dispatchOrEnqueueOrcaInterAgentMessage({
        ...report, autoBridge: bridge ? true : undefined, reportClientId: 'report-1',
        onAccepted: async () => {
          if (interrupt && change === 'after acceptance') activeTeam = 'other';
        },
        targetSessionId: id, senderLabel: 'Worker', meta: { source: 'orca', context: 'report' },
      });
      await expect(dispatch(false)).resolves.toMatchObject({ ok: false });
      busy = true;
      await expect(dispatch()).resolves.toMatchObject({ ok: false, mountedLeadBusy: true, dispatchOutcome: { code: 'SESSION_RUNNING' } });
      revokeWhenBusy = true;
      const noRetry = await dispatch();
      expect(noRetry).toMatchObject({ ok: false, dispatchOutcome: { code: 'SEND_FAILED' } });
      expect(noRetry).not.toHaveProperty('mountedLeadBusy');
      busy = revokeWhenBusy = false;
      readApproval.mockReturnValue('approval');
      await expect(captureMountedAcpLead(id, 'other', gate)).resolves.toBeNull();
      await expect(captureMountedAcpLead(id, report.workerId, { ...gate, readActiveTeamId: async () => 'other' })).resolves.toBeNull();
      for (const denied of [
        { remoteHostId: 'ssh-host' }, { agentDeviceId: 'pc' }, { orcaRemoteLead: 'other' }, { hiddenAt: 1 },
        { providerId: 'acp-plugin:other:other' }, { workingDir: '/elsewhere' }, { orcaRole: 'worker' as const },
      ]) {
        await expect(captureMountedAcpLead(id, report.workerId, {
          ...gate, readTask: async () => ({ ...await gate.readTask(), ...denied }),
        })).resolves.toBeNull();
      }
      const previous = await captureMountedAcpLead(id, report.workerId, gate);
      dbOwner = {};
      await expect(previous!.assertCurrent()).rejects.toThrow();
      const pending = await captureMountedAcpLead(id, report.workerId, gate);
      readApproval.mockReturnValue('revoked');
      await expect(pending!.assertCurrent()).rejects.toThrow();
      await expect(dispatch()).resolves.toMatchObject({ ok: false });
      readApproval.mockReturnValue('approval');
      revokeUnderLock = true;
      await expect(dispatch()).resolves.toMatchObject({ ok: false });
      revokeUnderLock = false;
      expect(createDbMessage).not.toHaveBeenCalled();
      expect(history).toHaveLength(1);
      readApproval.mockReturnValue('approval');
      // Race the real Session.send reservation with an owner, approval or team change.
      interrupt = true;
      const send = live.send.bind(live);
      const wrapper = vi.spyOn(live, 'send').mockImplementation((msg, options) => send(msg, {
        ...options,
        onDispatching: () => {
          if (change === 'final dispatch') readApproval.mockReturnValue('revoked');
          options?.onDispatching?.();
        },
      }));
      const denied = await dispatch();
      wrapper.mockRestore();
      expect(denied).toMatchObject({ ok: false });
      expect(denied).not.toHaveProperty('mountedLeadBusy');
      expect(history).toHaveLength(1);
      expect(abortDirectTurnChangeSet).toHaveBeenCalledExactlyOnceWith(id);
      if (change !== 'after acceptance' && change !== 'final dispatch') expect(rows.size).toBe(0);
      interrupt = false;
      activeTeam = 'team';
      readApproval.mockReturnValue('approval');
      await expect(dispatch()).resolves.toMatchObject({ ok: true, mode: 'dispatched', agentKind: 'acp' });
      expect(clearHydrated).not.toHaveBeenCalled();
      expect(buildCreateOptsForQueuedSession).not.toHaveBeenCalled();
      expect(cold).not.toHaveBeenCalled();
      expect([...rows]).toEqual(['report-1']);
      await vi.waitFor(() => expect(live.isTurnRunning()).toBe(false));
      expect(calls.filter(call => call.method === 'session/new')).toHaveLength(1);
      expect(calls.filter(call => call.method === 'session/resume')).toEqual([]);
      expect(history).toHaveLength(2);
      expect(history[0]).toEqual([{ type: 'text', text: 'original native transcript' }]);
      expect(history[1]).toEqual([
        { type: 'text', text: briefing },
        { type: 'text', text: formatAgentMessage('worker', report.rawContent, report.workerId, undefined) },
      ]);
      await live.send(ordinaryUserMessage('next'));
      await vi.waitFor(() => expect(live.isTurnRunning()).toBe(false));
      expect(history[2]).toEqual([{ type: 'text', text: 'next' }]);
    } finally {
      await live.close();
      clearOrcaMcpHydrated(id);
    }
  });
});
