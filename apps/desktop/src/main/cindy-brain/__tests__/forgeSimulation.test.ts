import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { validateGhostManifest, type InstalledGhost } from '../../../shared/ghost.js';
import { GhostSubscriptionGateway } from '../subscriptionGateway.js';
import { readForgeSimulationInstall, simulateForgePlugin } from '../forgeSimulation.js';
import type { PluginInstanceRecord } from '../pluginInstanceRegistry.js';

const fixture = new URL('../../../../resources/system-skills/olume-plugin-creator/references/examples/forge-simulation/', import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, fixture), 'utf8'));
const parsed = validateGhostManifest(read('ghost.json'));
if (!parsed.ok) throw new Error(parsed.reason);

const instanceId = '_ns__local__forge-simulation-example';
const revision = '00000000-0000-4000-8000-000000000001';
const approved: InstalledGhost = {
  manifest: parsed.manifest, dir: '/fixture/_ns/local/forge-simulation-example',
  namespace: 'local', namespaceState: 'confirmed', instanceKey: instanceId,
  enabled: true, approval: { state: 'approved', revision },
  approvedControlPoints: ['will-schedule-run'],
};
const event = read('event.json');
const point = read('control-point.json');

afterEach(() => vi.useRealTimers());

it('predicts buffered event delivery and applies an approved control result', async () => {
  const deps = { isCurrent: () => true, readInstall: vi.fn(() => approved) };
  await expect(simulateForgePlugin({ instanceId, scenario: { ...event, runtime: 'asleep' } }, deps))
    .resolves.toMatchObject({ ok: true, wouldDeliver: true, resultType: 'none' });
  expect(deps.readInstall).toHaveBeenCalledTimes(3);
  await expect(simulateForgePlugin({ instanceId, scenario: point }, deps))
    .resolves.toMatchObject({ ok: true, wouldDeliver: true, resultType: 'skip', failure: false });
  await expect(simulateForgePlugin({ instanceId, scenario: point }, {
    ...deps, readInstall: () => ({ ...approved, approvedControlPoints: [] }),
  })).resolves.toMatchObject({ ok: true, wouldDeliver: false, resultType: 'block', failure: true });
});

it('requires the exact Forge registry key and matching approval provenance', () => {
  const packageSha256 = 'a'.repeat(64);
  const record: PluginInstanceRecord = { instanceKey: instanceId, contentRelId: '_ns/local/forge-simulation-example',
    ghostId: approved.manifest.id, namespace: 'local', namespaceState: 'confirmed', pluginId: null,
    source: 'agent-forge', receiptRevision: revision, packageSha256, active: true };
  const receipt = { id: approved.manifest.id, namespace: 'local', revision, packageSha256, installOrigin: 'agent-forge' as const };
  const manager = {
    findInstalledInstance: vi.fn(() => approved),
    readInstanceForContent: vi.fn(() => record),
    readApprovedInstallReceipt: vi.fn<Parameters<typeof readForgeSimulationInstall>[0]['readApprovedInstallReceipt']>(() => receipt),
  };
  expect(readForgeSimulationInstall(manager, instanceId)).toEqual(approved);
  expect(readForgeSimulationInstall(manager, approved.manifest.id)).toBeNull();
  manager.readInstanceForContent.mockReturnValueOnce({ ...record, source: 'market' });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
  manager.readApprovedInstallReceipt.mockReturnValueOnce({ ...receipt, revision: 'stale' });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
  manager.readApprovedInstallReceipt.mockReturnValueOnce({ ...receipt, installOrigin: 'manual' });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
  manager.readInstanceForContent.mockReturnValueOnce({ ...record, active: false });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
  manager.readApprovedInstallReceipt.mockReturnValueOnce({ ...receipt, packageSha256: 'b'.repeat(64) });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
  manager.findInstalledInstance.mockReturnValueOnce({ ...approved, builtin: true });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
  manager.findInstalledInstance.mockReturnValueOnce({ ...approved, namespaceState: 'pending' });
  expect(readForgeSimulationInstall(manager, instanceId)).toBeNull();
});

it.each(['did-session-archived', 'did-session-updated', 'did-approval-start', 'did-thinking-end', 'did-user-input-start'] as const)(
  'uses the actual subscription for %s and drops the simulation queue', async name => {
    const release = vi.spyOn(GhostSubscriptionGateway.prototype, 'dropGhost');
    const simulate = (ghost: InstalledGhost) => simulateForgePlugin({
      instanceId,
      scenario: name === 'did-session-updated'
        ? { kind: 'event', name, data: { changes: { title: 'Renamed' } } }
        : { kind: 'event', name, data: {} },
    }, { isCurrent: () => true, readInstall: () => ghost });
    try {
      await expect(simulate(approved)).resolves.toMatchObject({ ok: true, wouldDeliver: false });
      const subscribed: InstalledGhost = {
        ...approved, manifest: { ...approved.manifest, subscribe: { topics: ['activity', 'session'] } },
      };
      await expect(simulate(subscribed)).resolves.toMatchObject({ ok: true, wouldDeliver: true });
      await expect(simulate({ ...subscribed, enabled: false })).resolves.toMatchObject({ ok: true, wouldDeliver: false });
      expect(release).toHaveBeenCalledTimes(3);
      expect(release).toHaveBeenCalledWith(instanceId);
    } finally {
      release.mockRestore();
    }
  },
);

it.each([
  { name: 'did-message-created', data: { role: 'user', content: 'example' } },
  { name: 'did-tool-execution', data: { eventType: 'start', payload: {} } },
] as const)('simulates $name only for the exact permission', async event => {
  const topic = event.name === 'did-message-created' ? 'message' : 'tool-execution';
  const ghost: InstalledGhost = {
    ...approved, manifest: { ...approved.manifest, subscribe: { topics: [topic, 'task-state'] } },
  };
  const simulate = (install: InstalledGhost) => simulateForgePlugin({ instanceId, scenario: { kind: 'event', ...event } }, {
    isCurrent: () => true, readInstall: () => install,
  });
  await expect(simulate(ghost)).resolves.toMatchObject({ ok: true, wouldDeliver: false });
  await expect(simulate({ ...ghost, approvedEventTopics: ['task-state'] })).resolves.toMatchObject({ ok: true, wouldDeliver: false });
  await expect(simulate({ ...ghost, approvedEventTopics: [topic] })).resolves.toMatchObject({ ok: true, wouldDeliver: true });
});

it('delivers simulated native recovery only while the approved instance is running', async () => {
  const ghost: InstalledGhost = { ...approved, manifest: { ...approved.manifest, subscribe: { topics: ['native-recovery'] } } };
  const simulate = (install: InstalledGhost, runtime?: 'asleep') => simulateForgePlugin({
    instanceId, scenario: { kind: 'event', name: 'did-native-recovery', runtime,
      data: { engine: 'pi', nativeEvent: 'auto_retry_end', metadata: { success: true } } },
  }, { isCurrent: () => true, readInstall: () => install });
  const reader: InstalledGhost = { ...ghost, approvedEventTopics: ['native-recovery'] };
  await expect(simulate(ghost)).resolves.toMatchObject({ ok: true, wouldDeliver: false });
  await expect(simulate(reader, 'asleep')).resolves.toMatchObject({ ok: true, wouldDeliver: false });
  await expect(simulate(reader)).resolves.toMatchObject({ ok: true, wouldDeliver: true });
});

it('simulates state notifications only with the corresponding receipt', async () => {
  const ghost: InstalledGhost = {
    ...approved, manifest: { ...approved.manifest, subscribe: { topics: ['task-state'] } },
  };
  const simulate = (install: InstalledGhost) => simulateForgePlugin({
    instanceId, scenario: { kind: 'event', name: 'did-task-state-changed', data: { state: { status: 'archived' } } },
  }, { isCurrent: () => true, readInstall: () => install });
  await expect(simulate(ghost)).resolves.toMatchObject({ ok: true, wouldDeliver: false });
  await expect(simulate({ ...ghost, approvedEventTopics: ['task-state'] })).resolves.toMatchObject({ ok: true, wouldDeliver: true });
  await expect(simulate({ ...ghost, enabled: false, approvedEventTopics: ['task-state'] })).resolves.toMatchObject({ ok: true, wouldDeliver: false });
});

it('projects independent child receipts only for turn subscribers', async () => {
  const scenario = {
    kind: 'event', name: 'did-subagent-usage',
    data: { agent: 'pi', requests: [{
      agentRole: 'subagent' as const, usageId: 'row', subagentId: 'child', includedInTurnTotal: false as const, inputTokens: 17,
    }] },
  } as const;
  const simulate = (ghost: InstalledGhost) => simulateForgePlugin({
    instanceId, scenario: { ...scenario, data: { ...scenario.data, requests: [...scenario.data.requests] } },
  }, { isCurrent: () => true, readInstall: () => ghost });
  await expect(simulate(approved)).resolves.toMatchObject({ ok: true, wouldDeliver: true });
  await expect(simulate({
    ...approved, manifest: { ...approved.manifest, subscribe: { topics: ['session'] } },
  })).resolves.toMatchObject({ ok: true, wouldDeliver: false });
});

it.each(['abort', 'account', 'approval'] as const)('rejects %s changes while buffered events are in flight', async change => {
  const stop = new AbortController();
  let current = true;
  let live = approved;
  const pending = simulateForgePlugin({ instanceId, scenario: { ...event, runtime: 'asleep' } }, {
    isCurrent: () => current, readInstall: () => live,
  }, stop.signal);
  if (change === 'abort') stop.abort();
  if (change === 'account') current = false;
  if (change === 'approval') live = { ...approved, approval: { state: 'approved', revision: revision.slice(0, -1) + '2' } };
  await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'SIMULATION_AUTHORITY_CHANGED' });
});

it.each(['timeout', 'account', 'approval'] as const)('handles %s during the control-point wait', async change => {
  vi.useFakeTimers();
  let current = true;
  let ghost = approved;
  const result = simulateForgePlugin({ instanceId, scenario: { ...point, reply: 'timeout' } }, {
    isCurrent: () => current, readInstall: () => ghost,
  });
  if (change === 'account') current = false;
  if (change === 'approval') ghost = { ...approved, approval: { state: 'approved', revision: 'new' } };
  await vi.runAllTimersAsync();
  await expect(result).resolves.toMatchObject(change === 'timeout'
    ? { ok: true, wouldDeliver: true, resultType: 'block', failure: true, timedOut: true }
    : { ok: false, errorCode: 'SIMULATION_AUTHORITY_CHANGED' });
});

it('keeps an unselected schedule check idle and rejects invalid schedule choices', async () => {
  const simulate = (extra: Record<string, unknown>) => simulateForgePlugin(
    { instanceId, scenario: { ...point, ...extra } }, { isCurrent: () => true, readInstall: () => approved },
  );
  await expect(simulate({ selection: 'none' })).resolves.toMatchObject({
    ok: true, wouldDeliver: false, resultType: 'none', failure: false, timedOut: false,
  });
  for (const extra of [{ selection: 'default' }, { onFailure: 'skip-optimization' }, { reply: { action: 'context', blocks: [] } }]) {
    await expect(simulate(extra)).resolves.toMatchObject({ ok: false, errorCode: 'INVALID_SIMULATION' });
  }
  await expect(simulate({ name: 'will-start-task' })).resolves.toMatchObject({ ok: false, errorCode: 'UNSUPPORTED_SIMULATION' });
});

it('uses the failure policy for an inactive control point without waiting for a reply', async () => {
  const deps = { isCurrent: () => true, readInstall: () => ({ ...approved, enabled: false }) };
  await expect(simulateForgePlugin({ instanceId, scenario: { ...point, onFailure: 'allow', reply: 'timeout' } }, deps))
    .resolves.toMatchObject({ ok: true, wouldDeliver: false, resultType: 'allow', failure: true, timedOut: false });
});

it('cancels an in-flight control point and releases its pending verdict timer', async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  const pending = simulateForgePlugin({ instanceId, scenario: { ...point, reply: 'timeout' } }, {
    isCurrent: () => true, readInstall: () => approved,
  }, stop.signal);
  stop.abort();
  await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'SIMULATION_AUTHORITY_CHANGED' });
  expect(vi.getTimerCount()).toBe(0);
});
