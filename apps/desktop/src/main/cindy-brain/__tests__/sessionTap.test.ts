import { MODEL_SUBAGENT_USAGE } from '@cindy/maker-core/tool-lifecycle';
import { expect, it, vi } from 'vitest';
import { createGhostProductionCallbacks } from './ghostProductionCallbacksFixture.js';
import {
  GhostActivityTracker, GhostTapPendingQueue, GhostTurnOriginTracker, GhostTurnTranslator,
  isIndependentChildUsageReceipt,
} from '../subscriptionGateway.js';

import { GhostTaskEventIndex } from '../taskEventIndex.js';
import type { InstalledGhost } from '../../../shared/ghost.js';

const owner = { dataOwnerId: 'test', ownerGeneration: 2 };
const taskEventIndex = new GhostTaskEventIndex();
const current = vi.fn(() => true);
const publishIndexed = vi.fn();
const publish = vi.fn();
const { createGhostSessionTap } = createGhostProductionCallbacks<Pick<typeof import('../index.js'), 'createGhostSessionTap'>>({
  functions: ['createGhostSessionTap'],
})({
  GhostActivityTracker, GhostTapPendingQueue, GhostTurnOriginTracker, GhostTurnTranslator,
  isIndependentChildUsageReceipt,
  getGhostSubscriptionGateway: () => ({ publish, publishIndexed }),
  getGhostOwnerPushStamp: () => owner, isGhostOwnerStampCurrent: current,
  isAppSessionBoundaryPending: () => false, isProvisionalSession: () => false, taskEventIndex,
  isGhostEligibleSession: async (agentKind: string) => ({ outcome: 'eligible', agentKind }),
  log: { debug: vi.fn(), warn: vi.fn() },
});

it.each(['pi', 'codex'] as const)('reports late %s child receipts exactly once outside the parent total', async agent => {
  publish.mockClear();
  const tap = createGhostSessionTap(agent);
  const segment = { id: 'private-1', inputTokens: 21, cacheCreateTokens: 3, [MODEL_SUBAGENT_USAGE]: { childId: 'private-child', includedInTurnTotal: false } };
  const rows = [segment, { ...segment, id: 'private-2' }, { ...segment, [MODEL_SUBAGENT_USAGE]: { childId: 'private-sibling', includedInTurnTotal: false } }];
  const event = { type: 'account_usage', source: agent, data: {
    type: agent === 'pi' ? 'pi/request_usage' : 'codex/usage_receipt', isSubagent: true,
    usage: { settlementId: 'pi-subagent:run', segments: [...rows, { inputTokens: 999, id: 'fake', agentRole: 'subagent', subagentId: 'fake' }] },
  } };
  try {
    tap.handleEvent({ type: 'status', source: agent, data: { isRunning: true } });
    await Promise.resolve();
    tap.handleEvent({ ...event, data: { ...event.data, isSubagent: false, usage: { segments: [segment] } } });
    expect(publish.mock.calls.map(call => call[1])).toEqual(['did-turn-start']);
    tap.handleEvent({ type: 'done', source: agent, data: { usage: { inputTokens: 7 } } });
    tap.handleEvent(event);
    tap.handleEvent(event);
    expect(publish.mock.calls.map(call => call[1])).toEqual(['did-turn-start', 'did-turn-end', 'did-subagent-usage']);
    expect(publish.mock.calls[1]![2].usage).toEqual({ inputTokens: 7 });
    const [, , { requests }] = publish.mock.calls[2]!;
    expect(requests).toHaveLength(3);
    expect(requests[0].subagentId).toBe(requests[1].subagentId);
    expect(requests[0].subagentId).not.toBe(requests[2].subagentId);
    expect(new Set(requests.map((row: { usageId: string }) => row.usageId)).size).toBe(3);
    for (const row of requests) expect(row).toEqual({
      agentRole: 'subagent', includedInTurnTotal: false, inputTokens: 21, cacheCreationTokens: 3,
      usageId: expect.any(String), subagentId: expect.any(String),
    });
    expect(JSON.stringify(requests)).not.toContain('private');
  } finally {
    tap.dispose();
  }
});

it.each(['pi', 'codex'] as const)('delivers a late %s child receipt stamped with another turn origin', async agent => {
  publish.mockClear();
  const tap = createGhostSessionTap(agent);
  const segment = { id: 'late-goal', inputTokens: 9, [MODEL_SUBAGENT_USAGE]: { childId: 'child', includedInTurnTotal: false } };
  const event = {
    type: 'account_usage', source: agent, turnOrigin: { kind: 'goal' },
    data: {
      type: agent === 'pi' ? 'pi/request_usage' : 'codex/usage_receipt', isSubagent: true,
      usage: { settlementId: 'pi-subagent:run', segments: [segment] },
    },
  };
  try {
    tap.handleEvent({ type: 'status', source: agent, data: { isRunning: true } });
    await Promise.resolve();
    tap.handleEvent(event);
    expect(publish.mock.calls.map(call => call[1])).toEqual(['did-turn-start', 'did-subagent-usage']);
    expect(publish.mock.calls[1]![2].requests).toMatchObject([{ agentRole: 'subagent', includedInTurnTotal: false, inputTokens: 9 }]);
  } finally {
    tap.dispose();
  }
});

it('forwards tool events through the live tap only while the captured owner is current', () => {
  const reader = { enabled: true, manifest: { subscribe: { topics: ['tool-execution'] } },
    approval: { state: 'approved', revision: 'r1' }, approvedEventTopics: ['tool-execution'] } as InstalledGhost;
  const event = { type: 'tool_use', source: 'pi', data: { toolName: 'Read' } };
  const tap = createGhostSessionTap('task');
  try {
    tap.handleEvent(event);
    taskEventIndex.replace([reader], owner);
    tap.handleEvent(event);
    current.mockReturnValue(false);
    tap.handleEvent(event);
    tap.dispose();
    current.mockReturnValue(true);
    tap.handleEvent(event);
    expect(publishIndexed).toHaveBeenCalledExactlyOnceWith([reader], 'tool-execution', 'did-tool-execution',
      expect.objectContaining({ sessionId: 'task', payload: { toolName: 'Read' } }));
  } finally {
    current.mockReturnValue(true);
    taskEventIndex.replace([]);
    tap.dispose();
  }
});
