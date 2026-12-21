import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Session, type AgentEvent } from '@cindy/maker-core';
import { describe, expect, it, vi } from 'vitest';
import { createRemoteAgentHandle, scopeRemoteCodexUsageEvent, type RemoteAgentHandleController } from '../controller/proxyHandle';
import { RemoteAgentRunClient } from '../controller/runClient';
import type { RemoteAgentPoller } from '../controller/poller';
import { ExecutorWorkspace } from '../executor/workspace';

function fixture(agentKind: 'codex' | 'claude-code' = 'codex') {
  const deliver = (item: unknown) => client.onData(Buffer.from(JSON.stringify(item) + '\n'), false);
  const invoke = vi.fn(async (args: unknown[], options?: { beforeDispatch?: () => void }) => {
    options?.beforeDispatch?.();
    const request = args[0] as { op: string; callId: string };
    if (request.op === 'call') deliver({ t: 'result', callId: request.callId, ok: true });
    if (request.op === 'close') deliver({ t: 'closed', reason: 'closed' });
    return {};
  });
  const client = new RemoteAgentRunClient(randomUUID(), {
    invoke, unregister: vi.fn(),
  } as unknown as RemoteAgentPoller, {
    onEvent: event => controller.onEvent(event), onState: state => controller.onState(state),
    onClosed: (reason, error) => controller.onClosed(reason, error?.message),
    onRequest: async () => ({ type: 'callback' }), onWs() {},
  }, randomUUID);
  const dispose = vi.fn(async () => undefined);
  const controller: RemoteAgentHandleController = createRemoteAgentHandle({ client,
    started: { id: 'sdk-fixture', agentKind, model: 'fixture', shadowDir: '', methods: ['setExtraDirs'], state: {} },
    workspace: new ExecutorWorkspace({ workingDir: os.tmpdir() }),
    recordApproval() {}, newId: randomUUID, dispose,
  });
  const logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return logger; } };
  const session = new Session({ id: randomUUID(), agentKind, workDir: os.tmpdir(),
    handle: controller.handle, capabilities: {} as never, logger, turnStallMs: 0 });
  const seen: AgentEvent[] = [];
  session.onEvent(event => seen.push(event));
  return { controller, client, session, seen };
}

describe('remote codex usage segment run scoping', () => {
  it('qualifies Codex segment IDs per run without mutating input or altering non-Codex events', () => {
    const rawDone: AgentEvent = {
      type: 'done',
      source: 'codex',
      data: {
        usage: {
          promptTokens: 100,
          completionTokens: 20,
          segments: [
            { id: 'codex:0:1', inputTokens: 60, outputTokens: 10 },
            { id: 'codex-child:0:1', inputTokens: 40, outputTokens: 10 },
            { id: 'custom-seg', inputTokens: 1, outputTokens: 0 },
          ],
        },
      },
    };
    const scopedDone = scopeRemoteCodexUsageEvent(rawDone, 'run-1');
    expect((scopedDone.data as { usage: { segments: Array<{ id: string }> } }).usage.segments.map((s) => s.id)).toEqual([
      'codex:remote-run:run-1:0:1',
      'codex-child:remote-run:run-1:0:1',
      'remote-run:run-1:custom-seg',
    ]);
    expect((rawDone.data as { usage: { segments: Array<{ id: string }> } }).usage.segments.map((s) => s.id)).toEqual([
      'codex:0:1',
      'codex-child:0:1',
      'custom-seg',
    ]);

    const receipt: AgentEvent = {
      type: 'account_usage',
      source: 'codex',
      data: {
        type: 'codex/usage_receipt',
        isSubagent: true,
        usage: { segments: [{ id: 'codex-child:0:2', inputTokens: 10, outputTokens: 2 }] },
      },
    };
    const scopedReceipt = scopeRemoteCodexUsageEvent(receipt, 'run-2');
    expect((scopedReceipt.data as { usage: { segments: Array<{ id: string }> } }).usage.segments[0]?.id).toBe(
      'codex-child:remote-run:run-2:0:2',
    );

    const terminalErr: AgentEvent = {
      type: 'error',
      source: 'codex',
      data: {
        isTerminal: true,
        message: 'failed',
        usage: { segments: [{ id: 'codex:0:3', inputTokens: 10, outputTokens: 1 }] },
      },
    };
    const scopedErr = scopeRemoteCodexUsageEvent(terminalErr, 'run-3');
    expect((scopedErr.data as { usage: { segments: Array<{ id: string }> } }).usage.segments[0]?.id).toBe(
      'codex:remote-run:run-3:0:3',
    );

    const nonTerminalErr: AgentEvent = {
      type: 'error',
      source: 'codex',
      data: {
        isTerminal: false,
        message: 'transient',
        usage: { segments: [{ id: 'codex:0:4', inputTokens: 10, outputTokens: 1 }] },
      },
    };
    expect(scopeRemoteCodexUsageEvent(nonTerminalErr, 'run-3')).toBe(nonTerminalErr);

    const claudeDone: AgentEvent = {
      type: 'done',
      source: 'claude-code',
      data: { usage: { segments: [{ id: 'claude:0:1', inputTokens: 10, outputTokens: 1 }] } },
    };
    expect(scopeRemoteCodexUsageEvent(claudeDone, 'run-3')).toBe(claudeDone);
    expect(scopeRemoteCodexUsageEvent(rawDone, '   ')).toBe(rawDone);
    expect(
      (scopeRemoteCodexUsageEvent(rawDone, '  run-trimmed  ').data as { usage: { segments: Array<{ id: string }> } })
        .usage.segments[0]?.id,
    ).toBe('codex:remote-run:run-trimmed:0:1');
  });

  it('keeps intra-run Codex IDs equal and isolates IDs after onReconnected with or without explicit runId', async () => {
    const f = fixture('codex');
    try {
      const started = { id: 'sdk-fixture', agentKind: 'codex' as const, model: 'fixture', shadowDir: '', methods: [], state: {} };
      f.controller.onEvent({
        type: 'account_usage',
        source: 'codex',
        data: {
          type: 'codex/usage_receipt',
          usage: { segments: [{ id: 'codex:0:1', inputTokens: 10, outputTokens: 2 }] },
        },
      }, '   ');
      f.controller.onEvent({
        type: 'done',
        source: 'codex',
        data: {
          usage: {
            promptTokens: 10,
            completionTokens: 2,
            segments: [{ id: 'codex:0:1', inputTokens: 10, outputTokens: 2 }],
          },
        },
      });
      f.controller.onReconnected(started, '   ');
      f.controller.onEvent({
        type: 'done',
        source: 'codex',
        data: {
          usage: {
            promptTokens: 10,
            completionTokens: 2,
            segments: [
              { id: 'codex:0:1', inputTokens: 5, outputTokens: 1 },
              { id: 'codex-child:0:1', inputTokens: 5, outputTokens: 1 },
            ],
          },
        },
      });
      f.controller.onReconnected(started, 'explicit-run-3');
      f.controller.onEvent({
        type: 'done',
        source: 'codex',
        data: {
          usage: {
            promptTokens: 10,
            completionTokens: 2,
            segments: [{ id: 'codex:0:1', inputTokens: 10, outputTokens: 2 }],
          },
        },
      });
      await vi.waitFor(() => expect(f.seen).toHaveLength(4));
      const ids = f.seen.map(
        (event) => (event.data as { usage: { segments: Array<{ id: string }> } }).usage.segments.map((s) => s.id),
      );
      expect(ids[0]).toEqual(ids[1]);
      expect(ids[0]![0]).toBe(`codex:remote-run:${f.client.runId}:0:1`);
      expect(ids[2]).toEqual(['codex:remote-run:epoch-1:0:1', 'codex-child:remote-run:epoch-1:0:1']);
      expect(ids[3]).toEqual(['codex:remote-run:explicit-run-3:0:1']);
      expect(new Set([ids[0]![0], ids[2]![0], ids[3]![0]]).size).toBe(3);
    } finally {
      await f.session.close();
    }
  });
});
