import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_AGENT_CHANNEL, providerShareGuestPeer, type InvokeResultPayload, type ProviderShareReceived } from '@cindy/device-link';
import { remoteProviderDisableKey } from '@cindy/model-providers';
import { createRemoteAgentHost } from '../../remote-agent/host/runHost.js';
import { OPENAI_DECISION_EXECUTION, SIMULATED_DECISION_EXECUTION } from '../decisionModelExecution.js';
import type { OwnDecisionModel } from '../ownModels.js';

const transport = vi.hoisted(() => ({ generation: 1, capture: vi.fn(), invoke: vi.fn() }));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseDeviceLink: true }) }));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ generation: transport.generation, mode: 'cloud', dataOwnerId: 'fixture' }),
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../maker-host/model-disable-store.js', () => ({ readModelDisableOverrides: () => ({}) }));
vi.mock('../../device-link/ipc.js', () => ({
  defaultDeps: () => ({}),
  handleListDevices: () => ({ devices: [
    { deviceId: 'peer', platform: 'darwin', controlEnabled: true, remoteControlEnabled: true, online: true },
    { deviceId: 'mobile', platform: 'ios', controlEnabled: true, remoteControlEnabled: true, online: true },
  ] }),
}));
vi.mock('../../device-link/index.js', () => ({
  captureRemoteControlTargetAccess: transport.capture, remoteBackgroundInvoke: transport.invoke,
}));
import { desktopRemoteDecisionAccess } from '../remoteDecisionAccess.js';

const mocks = vi.hoisted(() => ({
  own: [] as Array<Omit<OwnDecisionModel, 'execution_mode' | 'capabilities'> & Partial<Pick<OwnDecisionModel, 'execution_mode' | 'capabilities'>>>,
  utility: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('../ownModels.js', () => ({
  readOwnDecisionRouteHeaders: () => undefined,
  listOwnDecisionModels: (filters: { providerId?: string; isAllowed?(provider: string, model: string): boolean } = {}) => mocks.own
    .filter(item => (!filters.providerId || item.provider_id === filters.providerId) && (filters.isAllowed?.(item.provider_id, item.id) ?? true))
    .map(item => ({ ...SIMULATED_DECISION_EXECUTION, ...item })),
  resolveOwnDecisionModel: (model: string, providerId: string) => {
    const item = mocks.own.find(candidate => candidate.provider_id === providerId && candidate.id === model);
    return item && { ...SIMULATED_DECISION_EXECUTION, ...item };
  },
}));
vi.mock('../../utility-model/oneShotCandidates.js', () => ({ requestUtilityText: mocks.utility }));
vi.mock('../../maker-host/index.js', () => ({ getMaker: () => ({}) }));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: mocks.fetch }));
vi.mock('../../maker-host/anthropic-responses-bridge-host.js', () => ({ getChatgptBridgeAuthForDispatch: vi.fn() }));
vi.mock('../../subscription-accounts/localAgent.js', () => ({ localLease: vi.fn() }));
vi.mock('../../secrets/providerSecretStore.js', () => ({ readCustomProviderKey: () => 'fixture-api-key' }));

import { createRemoteDecisionJobs } from '../remoteDecisionJobs.js';
import { listHostedDecisionModels, runHostedDecision } from '../remoteDecisionHost.js';
import { callRemoteDecisions, configureRemoteDecisionsAccess, listRemoteDecisionModels } from '../remoteDecisions.js';

const share: ProviderShareReceived = {
  shareId: 'share-alpha',
  memberId: 'member-1',
  providerId: 'openai-host',
  providerLabel: 'Team OpenAI',
  hostDeviceId: 'host-dev',
  deviceName: 'Alice Mac',
  hostOnline: true,
  hostCapable: true,
  status: 'active',
  owner: { displayName: 'Alice', avatarUrl: null, region: 'cn' },
};

const questions = {
  kind: { type: 'choice', instructions: 'Pick category', criteria: { task: 'Task', chat: 'Chat' } },
};

const capsBase = { version: 1, maxRuns: 8, uploadChunkBytes: 1024, maxPayloadBytes: 8192 };

beforeEach(() => {
  mocks.own = [];
  mocks.utility.mockReset();
  mocks.fetch.mockReset();
  configureRemoteDecisionsAccess(undefined);
});

afterEach(() => {
  configureRemoteDecisionsAccess(undefined);
});

describe('remoteDecisions listing and dispatch', () => {
  it('lists same-account and shared remote decision models, skipping legacy peers and disabled remote providers', async () => {
    const invoke = vi.fn(async (deviceId: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      const req = args[0] as { op: string; action?: string };
      if (deviceId === 'dev-legacy') return { ok: true, result: capsBase };
      if (req.op === 'caps') return { ok: true, result: { ...capsBase, decisions: true } };
      if (deviceId === 'dev-mac') {
        return {
          ok: true,
          result: {
            models: [
              { id: 'gpt-6-luna', providerId: 'openai', name: 'GPT-6 Luna · OpenAI', modelName: 'GPT-6 Luna', subscription: true },
              { id: 'disabled-m', providerId: 'byok-off', name: 'Off · Disabled', modelName: 'Off', subscription: false },
            ],
          },
        };
      }
      if (deviceId === 'share:share-alpha') {
        return {
          ok: true,
          result: {
            models: [
              { id: 'gpt-6-sol', providerId: 'openai-host', name: 'Secret Host Label', modelName: 'GPT-6 Sol', subscription: true },
            ],
          },
        };
      }
      return { ok: false, error: { code: 'DEVICE_OFFLINE', message: 'offline' } };
    });
    configureRemoteDecisionsAccess({
      captureOwner: () => () => true,
      listLocations: async () => [
        { agentDeviceId: 'dev-mac', name: 'XDMacS' },
        { agentDeviceId: 'dev-legacy', name: 'OldLaptop' },
        { agentDeviceId: 'share:share-alpha', name: 'Team OpenAI · Alice' },
      ],
      findReceivedShare: id => (id === 'share-alpha' ? share : null),
      readDisableOverrides: () => ({
        disabledModels: {},
        disabledProviders: { [remoteProviderDisableKey('dev-mac', 'byok-off')]: true },
      }),
      invoke,
    });

    const models = await listRemoteDecisionModels();
    expect(models).toEqual([
      {
        id: 'gpt-6-luna',
        provider_id: 'openai',
        agent_device_id: 'dev-mac',
        device_name: 'XDMacS',
        name: 'GPT-6 Luna · OpenAI',
        source: 'remote',
        subscription: true,
        shared: false,
        ...SIMULATED_DECISION_EXECUTION,
      },
      {
        id: 'gpt-6-sol',
        provider_id: 'openai-host',
        agent_device_id: 'share:share-alpha',
        device_name: 'Team OpenAI · Alice',
        name: 'GPT-6 Sol · Team OpenAI',
        source: 'remote',
        subscription: true,
        shared: true,
        ...SIMULATED_DECISION_EXECUTION,
      },
    ]);
  });

  it('rejects unsupported peers, disabled remote providers, and invalid payloads before sending start', async () => {
    const invoke = vi.fn(async (deviceId: string): Promise<InvokeResultPayload> => ({
      ok: true,
      result: deviceId === 'dev-old' ? capsBase : { ...capsBase, decisions: true },
    }));
    configureRemoteDecisionsAccess({
      captureOwner: () => () => true,
      listLocations: async () => [],
      findReceivedShare: () => null,
      readDisableOverrides: () => ({
        disabledModels: {},
        disabledProviders: { [remoteProviderDisableKey('dev-disabled', 'openai')]: true },
      }),
      invoke,
    });

    await expect(callRemoteDecisions({
      agentDeviceId: 'dev-old', providerId: 'openai', modelId: 'gpt-6-luna',
      questions: { b: { type: 'box', instructions: 'Find' } }, state: 'text', assertCurrent: () => {},
    })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(invoke).not.toHaveBeenCalled();

    expect(await callRemoteDecisions({
      agentDeviceId: 'dev-disabled', providerId: 'openai', modelId: 'gpt-6-luna',
      questions, state: 'text', assertCurrent: () => {},
    })).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED', outcomeKnown: true });
    expect(invoke).not.toHaveBeenCalled();

    expect(await callRemoteDecisions({
      agentDeviceId: 'share:share-missing', providerId: 'openai', modelId: 'gpt-6-luna',
      questions, state: 'text', assertCurrent: () => {},
    })).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED', outcomeKnown: true });
    expect(invoke).not.toHaveBeenCalled();

    expect(await callRemoteDecisions({
      agentDeviceId: 'dev-old', providerId: 'openai', modelId: 'gpt-6-luna',
      questions, state: 'text', assertCurrent: () => {},
    })).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED', outcomeKnown: true });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('dev-old', REMOTE_AGENT_CHANNEL, [{ op: 'caps' }], expect.anything());
  });

  it('reports SUBMISSION_OUTCOME_UNKNOWN when read fails after start was accepted', async () => {
    let calls = 0;
    const invoke = vi.fn(async (_deviceId: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      const req = args[0] as { op: string; action?: string };
      if (req.op === 'caps') return { ok: true, result: { ...capsBase, decisions: true } };
      if (req.action === 'list') return { ok: true, result: { models: [
        { id: 'gpt-6-luna', providerId: 'openai', name: 'GPT-6 Luna', modelName: 'GPT-6 Luna', subscription: true },
      ] } };
      if (req.action === 'start') return { ok: true, result: { accepted: true } };
      if (req.action === 'read') {
        calls++;
        return { ok: false, error: { code: 'INVOKE_TIMEOUT', message: 'timed out' } };
      }
      return { ok: true, result: {} };
    });
    configureRemoteDecisionsAccess({
      captureOwner: () => () => true,
      listLocations: async () => [],
      findReceivedShare: () => null,
      readDisableOverrides: () => ({ disabledModels: {}, disabledProviders: {} }),
      invoke,
    });

    const result = await callRemoteDecisions({
      agentDeviceId: 'dev-mac', providerId: 'openai', modelId: 'gpt-6-luna',
      questions, state: 'Please review PR #1', assertCurrent: () => {},
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'SUBMISSION_OUTCOME_UNKNOWN', retryable: false, outcomeKnown: false });
    expect(calls).toBe(1);
  });
});

describe('remoteDecisionJobs lifecycle', () => {
  it('enforces idempotency, concurrency limits, authorization on read, and release cancellation', async () => {
    const jobs = createRemoteDecisionJobs();
    let allowed = true;
    const assertAllowed = () => { if (!allowed) throw new Error('[REMOTE_AGENT_PROVIDER_NOT_ALLOWED] denied'); };
    let resolveRun!: (v: { ok: true; model: string; providerId: string; answers: Record<string, unknown> }) => void;
    let aborted = false;
    const run = vi.fn((signal: AbortSignal) => new Promise<{ ok: true; model: string; providerId: string; answers: Record<string, unknown> }>(resolve => {
      signal.addEventListener('abort', () => { aborted = true; });
      resolveRun = resolve;
    }));
    let secondAborted = false;
    const secondRun = vi.fn((signal: AbortSignal) => new Promise<{ ok: true; model: string; providerId: string; answers: Record<string, unknown> }>(() => {
      signal.addEventListener('abort', () => { secondAborted = true; });
    }));
    try {
      jobs.start('peer-1', '0f9c4a2e-6d1b-4c3a-9e8f-1a2b3c4d5e6f', assertAllowed, run);
      jobs.start('peer-1', '0f9c4a2e-6d1b-4c3a-9e8f-1a2b3c4d5e6f', assertAllowed, run);
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      expect(jobs.read('peer-1', '0f9c4a2e-6d1b-4c3a-9e8f-1a2b3c4d5e6f')).toEqual({ state: 'pending' });
      jobs.start('peer-1', '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', assertAllowed, secondRun);
      await vi.waitFor(() => expect(secondRun).toHaveBeenCalledTimes(1));
      expect(() => jobs.start('peer-1', '2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e', assertAllowed, () => new Promise(() => {})))
        .toThrow('REMOTE_AGENT_BUSY');
      resolveRun({ ok: true, model: 'gpt-6-luna', providerId: 'openai', answers: { kind: { type: 'choice', choice: 'task', confidence: 0.9, probabilities: { task: 0.9, chat: 0.1 } } } });
      await vi.waitFor(() => expect(jobs.read('peer-1', '0f9c4a2e-6d1b-4c3a-9e8f-1a2b3c4d5e6f')).toMatchObject({ state: 'complete' }));
      allowed = false;
      expect(() => jobs.read('peer-1', '0f9c4a2e-6d1b-4c3a-9e8f-1a2b3c4d5e6f')).toThrow('REMOTE_AGENT_PROVIDER_NOT_ALLOWED');
      jobs.release('peer-1', '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d');
      expect(secondAborted).toBe(true);
      expect(aborted).toBe(false);
    } finally {
      jobs.dispose();
    }
  });

  it('isolates jobs with the same controller and requestId across different relays and scopes usage receipts to relayed jobs', async () => {
    const jobs = createRemoteDecisionJobs();
    const sharedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const relayA = 'a'.repeat(32);
    const relayB = 'b'.repeat(32);
    let resolveA!: (v: { ok: true; model: string; providerId: string; answers: Record<string, unknown> }) => void;
    let resolveB!: (v: { ok: true; model: string; providerId: string; answers: Record<string, unknown> }) => void;
    let abortedA = false;
    let abortedB = false;
    try {
      jobs.start('group-host', sharedId, () => {}, (signal, reportUsage) => new Promise(resolve => {
        signal.addEventListener('abort', () => { abortedA = true; });
        reportUsage({
          kind: 'codex',
          samples: [{ model: 'gpt-6-luna', turns: 1, inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheCreateTokens: 0, sdkCostUsd: 0 }],
        });
        resolveA = resolve;
      }), relayA);
      jobs.start('group-host', sharedId, () => {}, (signal, reportUsage) => new Promise(resolve => {
        signal.addEventListener('abort', () => { abortedB = true; });
        reportUsage({
          kind: 'codex',
          samples: [{ model: 'gpt-6-luna', turns: 1, inputTokens: 80, outputTokens: 20, cacheReadTokens: 0, cacheCreateTokens: 0, sdkCostUsd: 0 }],
        });
        resolveB = resolve;
      }), relayB);
      jobs.start('group-host', sharedId, () => {}, async (_signal, reportUsage) => {
        reportUsage({
          kind: 'codex',
          samples: [{ model: 'gpt-6-luna', turns: 1, inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheCreateTokens: 0, sdkCostUsd: 0 }],
        });
        return { ok: true, model: 'gpt-6-luna', providerId: 'openai', answers: { kind: { choice: 'direct' } } };
      });
      await vi.waitFor(() => {
        expect(resolveA).toBeTypeOf('function');
        expect(resolveB).toBeTypeOf('function');
        expect(jobs.read('group-host', sharedId)).toMatchObject({ state: 'complete' });
      });

      expect(jobs.read('group-host', sharedId)).not.toHaveProperty('usage');
      expect(jobs.release('group-host', sharedId, relayB)).toEqual({
        kind: 'codex',
        samples: [{ model: 'gpt-6-luna', turns: 1, inputTokens: 80, outputTokens: 20, cacheReadTokens: 0, cacheCreateTokens: 0, sdkCostUsd: 0 }],
      });
      expect(abortedB).toBe(true);
      expect(abortedA).toBe(false);
      expect(jobs.read('group-host', sharedId, relayA)).toEqual({ state: 'pending' });

      resolveA({ ok: true, model: 'gpt-6-luna', providerId: 'openai', answers: { kind: { choice: 'guest-a' } } });
      await vi.waitFor(() => expect(jobs.read('group-host', sharedId, relayA)).toEqual({
        state: 'complete',
        model: 'gpt-6-luna',
        providerId: 'openai',
        answers: { kind: { choice: 'guest-a' } },
        usage: {
          kind: 'codex',
          samples: [{ model: 'gpt-6-luna', turns: 1, inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheCreateTokens: 0, sdkCostUsd: 0 }],
        },
      }));
    } finally {
      jobs.dispose();
    }
  });
});

describe('end-to-end client to remote agent host decisions', () => {
  let runsRoot = '';

  beforeEach(async () => {
    runsRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'olume-remote-decisions-'));
  });

  afterEach(async () => {
    if (runsRoot) await fsp.rm(runsRoot, { recursive: true, force: true });
  });

  it('gates a remote dispatch on the active account, device capability, model and link generation', async () => {
    const request = { agentDeviceId: 'peer', providerId: 'provider', modelId: 'chosen',
      state: '合成材料', questions, assertCurrent() {} };
    const command = { modelName: 'chosen', name: 'chosen', id: 'chosen', providerId: 'provider', subscription: false };
    let mode = 'unlisted';
    const sent: string[] = [];
    const link = vi.fn();
    transport.capture.mockReturnValue(() => link());
    transport.invoke.mockImplementation(async (_peer, _channel, args, options) => {
      const [commandInput] = args;
      if (commandInput.action === 'start') {
        if (mode === 'switched') transport.generation++;
        if (mode === 'revoked') link.mockImplementation(() => { throw new Error('revoked'); });
      }
      options.preSend();
      sent.push(commandInput.action ?? commandInput.op);
      if (commandInput.op === 'caps') return { ok: true, result: { ...capsBase, decisions: true } };
      if (commandInput.action === 'list') return { ok: true, result: { models: mode === 'unlisted' ? [] : [command] } };
      if (commandInput.action === 'start') return { ok: true, result: { accepted: true } };
      if (commandInput.action === 'read') return { ok: true, result: { state: 'complete', model: 'chosen', providerId: 'provider', answers: {} } };
      return { ok: true, result: {} };
    });
    configureRemoteDecisionsAccess(desktopRemoteDecisionAccess);
    expect(await callRemoteDecisions({ ...request, agentDeviceId: 'mobile' })).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED' });
    expect(await callRemoteDecisions({ ...request, agentDeviceId: 'unknown' })).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED' });
    expect(await callRemoteDecisions({ ...request, agentDeviceId: 'share:share-alpha' })).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED' });
    expect(sent).toHaveLength(0);
    expect(await callRemoteDecisions(request)).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED' });
    expect(sent).toEqual(['caps', 'list']);
    mode = 'switched';
    expect(await callRemoteDecisions(request)).toMatchObject({ ok: false });
    mode = 'revoked';
    expect(await callRemoteDecisions(request)).toMatchObject({ ok: false });
    expect(sent).not.toContain('start');
    mode = 'authorized';
    link.mockReset();
    expect(await callRemoteDecisions(request)).toMatchObject({ ok: true, source: 'remote' });
    expect(sent.slice(-5)).toEqual(['caps', 'list', 'start', 'read', 'release']);
  });

  it.each(['owner', 'model', 'controller', 'all'])('stops pending decisions after %s revocation and discards results', async revoked => {
    let owner = 'one';
    let allowed = true;
    let cancelled = false;
    const run = vi.fn(async (_request, _assert, signal: AbortSignal) => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => { cancelled = true; resolve(); }, { once: true }));
      return { ok: true as const, model: 'chosen', providerId: 'provider', answers: {} };
    });
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true, startHosted: async () => { throw new Error('unused'); },
      isControllerAuthorized: () => true,
      controllerTrust: id => id === 'guest' ? 'guest' : 'owner',
      providerAccess: { resolve: async () => 'provider', isAllowed: () => allowed },
      decisions: { list: () => [], run },
      captureOwner: () => owner, isOwnerCurrent: captured => captured === owner, runsRoot,
    });
    const requestId = '0f9c4a2e-6d1b-4c3a-9e8f-1a2b3c4d5e6f';
    const start = { op: 'decisions', action: 'start', requestId, providerId: 'provider', model: 'chosen', questions, state: '示例' };
    const read = { op: 'decisions', action: 'read', requestId };
    try {
      expect(await host.handle('guest', { op: 'caps' })).not.toHaveProperty('decisions');
      await expect(host.handle('guest', start)).rejects.toThrow('REMOTE_AGENT_PROVIDER_NOT_ALLOWED');
      await expect(host.handle('owner', { ...start, relay: 'a'.repeat(32) })).rejects.toThrow('REMOTE_AGENT_PROVIDER_NOT_ALLOWED');
      expect(run).not.toHaveBeenCalled();
      await host.handle('owner', start);
      expect(host.runCount()).toBe(1);
      expect(await host.handle('owner', read)).toEqual({ state: 'pending' });
      await expect(host.handle('other', read)).rejects.toThrow('REMOTE_AGENT_NOT_FOUND');
      if (revoked === 'owner') { owner = 'two'; host.revalidateDecisions(); }
      if (revoked === 'model') { allowed = false; await host.revalidateModelAccess(); }
      if (revoked === 'controller') await host.abortControllers(controller => controller === 'owner');
      if (revoked === 'all') await host.abortAll();
      expect(cancelled).toBe(true);
      expect(host.runCount()).toBe(0);
      owner = 'one';
      allowed = true;
      await expect(host.handle('owner', read)).rejects.toThrow('REMOTE_AGENT_NOT_FOUND');
      await host.handle('owner', start);
      expect(run).toHaveBeenCalledOnce();
    } finally { host.dispose(); }
  });

  it('executes decisions end-to-end for a same-account peer while refusing guest access', async () => {
    mocks.own = [
      { id: 'gpt-6-luna', provider_id: 'openai-host', name: 'GPT-6 Luna · Secret Internal Name', modelName: 'GPT-6 Luna', source: 'own', subscription: true, agentKind: 'codex' },
      { id: 'private-only', provider_id: 'private-local', name: 'Private · Local', modelName: 'Private', source: 'own', subscription: false, agentKind: 'pi' },
    ];
    mocks.utility.mockImplementation(async (_maker: unknown, _prompt: string, opts: { validateResponse(text: string): boolean }) => {
      const reply = '{"kind":{"task":9,"chat":1}}';
      expect(opts.validateResponse(reply)).toBe(true);
      return { ok: true, text: reply, providerId: 'openai-host', model: 'gpt-6-luna', transport: 'codex-responses' };
    });

    const guestPeer = providerShareGuestPeer('share-alpha', 'member-1', 'guest-dev');
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async () => { throw new Error('unused'); },
      isControllerAuthorized: () => true,
      controllerTrust: controller => (controller === guestPeer ? 'guest' : 'owner'),
      providerAccess: {
        resolve: async () => 'openai-host',
        isAllowed: (providerId) => providerId === 'openai-host',
      },
      decisions: {
        list: (_controller, isGuest, isAllowed) => listHostedDecisionModels({
          isGuest,
          guestProviderId: isGuest ? 'openai-host' : undefined,
          isAllowed,
        }),
        run: (request, assertAllowed, signal) => runHostedDecision({ ...request, assertAllowed, signal }),
      },
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });

    try {
      configureRemoteDecisionsAccess({
        captureOwner: () => () => true,
        listLocations: async () => [
          { agentDeviceId: 'dev-mac', name: 'XDMacS' },
          { agentDeviceId: 'share:share-alpha', name: 'Team OpenAI · Alice' },
        ],
        findReceivedShare: id => (id === 'share-alpha' ? share : null),
        readDisableOverrides: () => ({ disabledModels: {}, disabledProviders: {} }),
        invoke: async (deviceId, _channel, args) => {
          const controller = deviceId === 'share:share-alpha' ? guestPeer : 'dev-controller';
          try {
            const result = await host.handle(controller, args[0]);
            return { ok: true, result };
          } catch (error) {
            return { ok: false, error: { code: 'IPC_ERROR', message: error instanceof Error ? error.message : String(error) } };
          }
        },
      });

      const listed = await listRemoteDecisionModels();
      expect(listed).toEqual([
        {
          id: 'gpt-6-luna',
          provider_id: 'openai-host',
          agent_device_id: 'dev-mac',
          device_name: 'XDMacS',
          name: 'GPT-6 Luna · Secret Internal Name',
          source: 'remote',
          subscription: true,
          shared: false,
          ...SIMULATED_DECISION_EXECUTION,
        },
      ]);

      const ownerReply = await callRemoteDecisions({
        agentDeviceId: 'dev-mac',
        providerId: 'openai-host',
        modelId: 'gpt-6-luna',
        questions,
        state: 'Please review PR #42',
        assertCurrent: () => {},
      });
      expect(ownerReply).toEqual({
        ok: true,
        model: 'gpt-6-luna',
        provider_id: 'openai-host',
        agent_device_id: 'dev-mac',
        source: 'remote',
        answers: {
          kind: { type: 'choice', choice: 'task', confidence: 0.9, probabilities: { task: 0.9, chat: 0.1 } },
        },
        usage: null,
        estimated_cost: null,
      });

      const sharedReply = await callRemoteDecisions({
        agentDeviceId: 'share:share-alpha',
        providerId: 'openai-host',
        modelId: 'gpt-6-luna',
        questions,
        state: 'Please review PR #42',
        assertCurrent: () => {},
      });
      expect(sharedReply).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED' });
      expect(mocks.utility).toHaveBeenCalledOnce();
    } finally {
      await host.dispose();
    }
  });

  it('runs an image and more than 40 native questions through a same-account host and reports native usage', async () => {
    const model = { id: 'gpt-6-luna', provider_id: 'openai-host', name: 'GPT-6 Luna', source: 'own', subscription: false,
      agentKind: 'codex', nativeAuth: 'api_key', ...OPENAI_DECISION_EXECUTION } satisfies OwnDecisionModel;
    const controller = 'owner-controller';
    const recordOwnerUsage = vi.fn();
    mocks.own = [model];
    mocks.fetch.mockImplementation(async (_url, init, beforeDispatch) => {
      beforeDispatch();
      const body = JSON.parse(init.body);
      return Response.json({
        answers: body.questions.map(({ name }: { name: string }) => ({ type: 'predicate', name, probability: 0.88 })),
        usage: { input_tokens: 200, output_tokens: 0, input_tokens_details: { cached_tokens: 20 } },
      });
    });
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true, startHosted: async () => { throw new Error('unused'); },
      isControllerAuthorized: () => true, controllerTrust: () => 'owner',
      providerAccess: { resolve: async () => model.provider_id, isAllowed: id => id === model.provider_id },
      decisions: {
        list: (_controller, isGuest, isAllowed) => listHostedDecisionModels({ isGuest, guestProviderId: model.provider_id, isAllowed }),
        run: (request, assertAllowed, signal, onUsage) => runHostedDecision({ ...request, assertAllowed, signal, onUsage }),
      },
      recordOwnerUsage,
      captureOwner: () => 'owner', isOwnerCurrent: () => true, runsRoot,
    });
    try {
      configureRemoteDecisionsAccess({
        captureOwner: () => () => true, listLocations: async () => [], findReceivedShare: () => share,
        readDisableOverrides: () => ({}),
        invoke: async (_device, _channel, args) => ({ ok: true, result: await host.handle(controller, args[0]) }),
      });
      const readImage = vi.fn(() => sharp({ create: { width: 300, height: 300, channels: 3, background: 'red' } }).png().toBuffer());
      const result = await callRemoteDecisions({
        agentDeviceId: 'dev-mac', providerId: model.provider_id, modelId: model.id,
        questions: Object.fromEntries(Array.from({ length: 41 }, (_, index) => [`item-${index}`, { type: 'noul', instructions: 'Mostly red?' }])),
        state: [{ type: 'image_url', image_url: { url: '/client/image.png' } }], readImage, assertCurrent: () => {},
      });
      expect(result).toMatchObject({
        ok: true, usage: { input_tokens: 200, output_tokens: 0, cached_tokens: 20 },
        answers: { 'item-40': { type: 'noul', noul: 0.88 } },
      });
      expect(readImage).toHaveBeenCalledExactlyOnceWith('/client/image.png');
      expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).input).toEqual([{ role: 'user', content: [
        { type: 'input_image', image_url: expect.stringMatching(/^data:image\/png;base64,/) },
      ] }]);
      expect(recordOwnerUsage).toHaveBeenCalledExactlyOnceWith(controller, expect.objectContaining({
        kind: 'codex', providerId: model.provider_id, samples: [
          { model: model.id, turns: 1, inputTokens: 180, outputTokens: 0, cacheReadTokens: 20, cacheCreateTokens: 0, sdkCostUsd: 0 },
        ],
      }));
      expect(mocks.utility).not.toHaveBeenCalled();
      const rejected = await runHostedDecision({
        providerId: model.provider_id, model: model.id, questions: { q: { type: 'noul', instructions: 'Red?' } },
        state: [{ type: 'image_url', image_url: { url: '/host/private.png' } }],
        assertAllowed: () => {}, signal: new AbortController().signal,
      });
      expect(rejected).toMatchObject({ ok: false, errorCode: 'INVALID_INPUT', outcomeKnown: true });
      expect(mocks.fetch).toHaveBeenCalledOnce();
    } finally {
      await host.dispose();
    }
  });

});

it('does not expose or run a desktop-only System One model for remote devices', async () => {
  const model = { id: 'system-one-local', provider_id: 'local-system-one', name: 'System One · Local System One',
    modelName: 'System One', source: 'own', subscription: false, agentKind: 'codex', nativeAuth: 'systemone',
    nativeAuthMode: 'api_key', nativeEndpoint: 'http://127.0.0.1/v1/systemone', ...OPENAI_DECISION_EXECUTION } satisfies OwnDecisionModel;
  mocks.own = [model];
  expect(listHostedDecisionModels({ isGuest: false, isAllowed: () => true })).toEqual([]);
  const result = await runHostedDecision({
    providerId: model.provider_id, model: model.id, questions, state: 'x',
    assertAllowed: () => {}, signal: new AbortController().signal,
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'MODEL_NOT_AUTHORIZED', outcomeKnown: true });
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.utility).not.toHaveBeenCalled();
});
