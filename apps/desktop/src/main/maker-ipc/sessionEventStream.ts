import type { NativeToolMedia } from '@cindy/maker-shared/tool-process-media';
import type { AgentEvent, EngineSession } from '@cindy/maker-core';
import { persistSubagentTaskUpdate } from '../localDb/subagentRuns.js';
import { broadcastSubagentRunsChanged } from '../localDb/ipc/subagentRuns.js';
import {
  captureSubagentObservationGeneration,
  enqueueSubagentObservationWrite,
} from '../subagentObservationRewindFence.js';

import { createLogger } from '../logger.js';
import {
  enqueueDurableWrite,
  flushAssistantBlock,
  getSessionTextSnapshot,
  promotePluginProgress,
  onAssistantTextEvent,
  onAssistantAttemptFailure,
  onAgentTaskUpdateEvent,
  onThinkingEvent,
  onToolResultEvent,
  onToolResultFullEvent,
  persistToolProcessMedia,
  onToolUseEvent,
} from '../messagePersistBroadcaster.js';
import { type OrcaTeamService } from './orcaTeamService.js';
import type { PreparedSessionEvent } from './sessionEventPreparation.js';
export interface PersistSessionStreamEventDeps {
  readonly orcaTeamServiceForEvents: Pick<OrcaTeamService, 'captureWorkerText'> | null;
  readonly log: Pick<ReturnType<typeof createLogger>, 'warn'>;
}

export function isFullAssistantTextBoundary(
  agentKind: EngineSession['agentKind'],
  event: Pick<AgentEvent, 'source' | 'data'>,
): boolean {
  const text = event.data as { isFinal?: unknown; isFullText?: unknown } | null;
  return text?.isFinal === true && text.isFullText === true
    && (event.source === 'pi' || agentKind === 'acp');
}

export function persistSessionStreamEvent(
  deps: PersistSessionStreamEventDeps,
  session: EngineSession,
  prepared: Pick<PreparedSessionEvent, 'event' | 'eventAgentMeta'> & Partial<Pick<PreparedSessionEvent, 'groupLaneInputClientId'>>,
) {
  const { event, eventAgentMeta } = prepared;
  const progressInput = prepared.groupLaneInputClientId ?? '';
  const progressEligible = progressInput.startsWith('plugin-task:')
    && event.turnScope !== 'background' && !event.runtimeRecovery && !eventAgentMeta?.parentUuid
    && !eventAgentMeta?.botPrivateReply && !eventAgentMeta?.botTaskCoordination;
  const deferredProgressEngine = event.source === 'claude-code' || session.agentKind === 'acp';
  let persistId: string | undefined;
  let resolvedContent: string | undefined;
  if (event.source === 'codex' && event.turnScope !== 'background' &&
    (event.type === 'error' || event.type === 'done')) {
    onAssistantAttemptFailure(session.id, event.data);
  }
  if (event.type === 'text') {
    const td = event.data as { text?: unknown; isFinal?: unknown; isFullText?: unknown } | null;
    // A Host runtime-recovery notice (#4349) is not the worker's reply: it is
    // persisted and broadcast like any assistant text below, but must never be
    // captured as an Orca worker result. Otherwise an error terminal that lacks
    // finalText could fall back to the localized recovery prompt as the "result".
    if (typeof td?.text === 'string' && event.runtimeRecovery !== true) {
      deps.orcaTeamServiceForEvents?.captureWorkerText(session.id, td.text, {
        isFinal: td.isFinal === true,
      });
    }
    const textPhase = (event.data as { phase?: unknown } | null)?.phase;
    const pluginProgress = progressEligible && td?.isFinal === true
      && ((event.source === 'codex' && textPhase === 'commentary' && td.isFullText === true)
        || (event.source === 'claude-code' && eventAgentMeta?.stopReason === 'tool_use')
        || (event.source === 'pi' && eventAgentMeta?.stopReason === 'toolUse'));
    const claudeExplicitNonToolStop = event.source === 'claude-code'
      && typeof eventAgentMeta?.stopReason === 'string'
      && eventAgentMeta.stopReason !== 'tool_use';
    const deferredProgressInputId = progressEligible && !pluginProgress && deferredProgressEngine && !claudeExplicitNonToolStop
      ? progressInput : undefined;
    persistId = onAssistantTextEvent(
      session.id,
      event.data as {
        text?: unknown;
        isFinal?: unknown;
        isFullText?: unknown;
        agentMessageId?: unknown;
      },
      pluginProgress ? { ...eventAgentMeta, pluginProgressInputId: progressInput } : eventAgentMeta,
      event.turnScope,
      ...(deferredProgressInputId ? [deferredProgressInputId] as const : [] as const),
    );
    if (pluginProgress && event.source === 'codex' && persistId &&
        getSessionTextSnapshot(session.id)?.persistId === persistId) {
      flushAssistantBlock(session.id, eventAgentMeta);
    }
    if (isFullAssistantTextBoundary(session.agentKind, event)
      && (event.source === 'pi' || (persistId && getSessionTextSnapshot(session.id)?.persistId === persistId))) {
      flushAssistantBlock(session.id, eventAgentMeta);
    }
  } else if (event.type === 'tool_use') {
    // tool_use 边界:先 flush 在飞 assistant(保证 assistant 行先于其 tool_use 入队
    // 落库),再落 tool_use 本身,拿回 persistId 盖进 payload。两者都只入队、不阻塞。
    const patch = session.agentKind === 'acp' && (event.data as { acpInputPatch?: unknown })?.acpInputPatch === true;
    if (!patch && event.turnScope !== 'background') {
      if (progressEligible && deferredProgressEngine) {
        promotePluginProgress(session.id, progressInput);
      }
      flushAssistantBlock(session.id, eventAgentMeta);
    }
    persistId = onToolUseEvent(
      session.id,
      event.data as { toolUseId?: unknown; toolName?: unknown; input?: unknown },
      eventAgentMeta,
      event.turnScope === 'background' ? 'background' : 'turn',
      event.backgroundTurnStartedAt,
      event.turnAttemptToken,
    );
  } else if (event.type === 'tool_result') {
    const r = onToolResultEvent(
      session.id,
      event.data as { summary?: unknown; toolUseIds?: unknown },
      eventAgentMeta,
      event.turnScope === 'background' ? 'background' : 'turn',
    );
    persistId = r?.persistId;
    resolvedContent = r?.content;
  } else if (event.type === 'tool_result_full') {
    const r = onToolResultFullEvent(
      session.id,
      event.data as { toolUseId?: unknown; fullText?: unknown; isError?: unknown },
      eventAgentMeta,
      event.turnScope === 'background' ? 'background' : 'turn',
    );
    persistId = r?.persistId;
    resolvedContent = r?.content;
    const processMedia = (event.data as { processMedia?: NativeToolMedia[] }).processMedia;
    if (r && Array.isArray(processMedia) && processMedia.length) {
      persistToolProcessMedia(session.id, r.persistId, r.content, processMedia, {
        workdir: session.workDir, remoteHostId: session.remoteHostId,
      }, event.turnScope === 'background' ? 'background' : 'turn');
    }
  } else if (event.type === 'thinking') {
    // thinking final/redacted 落库收口 main;clientId=blockId(renderer 同源),无需
    // persistId 回传。start/delta 不落库。
    if (session.agentKind === 'acp' && progressEligible &&
      (event.data as { stage?: unknown } | null)?.stage === 'start') {
      promotePluginProgress(session.id, progressInput);
    }
    onThinkingEvent(
      session.id,
      event.data as {
        stage?: unknown;
        blockId?: unknown;
        text?: unknown;
        durationMs?: unknown;
      },
      eventAgentMeta,
    );
  }
  if (event.type === 'agent_task_update') {
    onAgentTaskUpdateEvent(session.id, event.data);
    // Subagent workspace is an observer only: normalize the existing
    // harness event into Cindy's durable record on the same FIFO as chat
    // messages. No launch/control path or provider payload is modified.
    const source =
      event.source === 'claude-code' || event.source === 'codex' || event.source === 'pi'
        ? event.source
        : undefined;
    const observedAt = Date.now();
    const generationStamp = captureSubagentObservationGeneration({
      sessionId: session.id,
      data: event.data,
      source,
    });
    if (generationStamp)
      void enqueueSubagentObservationWrite({
        sessionId: session.id,
        stamp: generationStamp,
        enqueue: () =>
          enqueueDurableWrite(`subagent_update:${session.id}`, async (ownerScope) => {
            const persisted = await persistSubagentTaskUpdate(
              session.id,
              event.data,
              source,
              observedAt,
            );
            if (persisted) {
              broadcastSubagentRunsChanged({ sessionId: session.id, ...persisted }, ownerScope);
            }
            return persisted;
          }),
      }).catch((error) => {
        deps.log.warn('Subagent workspace persistence failed', {
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
  return { persistId, resolvedContent };
}

export type SessionStreamResult = ReturnType<typeof persistSessionStreamEvent>;
