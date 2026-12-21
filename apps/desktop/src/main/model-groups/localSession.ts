import { dbToMakerAgentKind } from '../../shared/agentKindConversion.js';
import {
  modelGroupCandidateKey, sanitizeLocalCustomModelGroupSelection,
  type ModelGroupBindSessionResult, type ModelGroupsConfig,
} from '../../shared/modelGroups.js';
import { modelGroupRouteFor } from '../../shared/modelGroupRouteFor.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import type { sessions } from '../localDb/schema.js';
import type { SessionRouteSelection } from '../maker-ipc/register.js';
import { requireObject, throwIpcError } from '../utils/ipcValidate.js';
import type { ModelGroupCandidateFacts } from './pick.js';
import {
  bindModelGroupSession, clearModelGroupSessionState, peekModelGroupSessionBinding, targetMatchesPickedKey,
} from './sessionBindings.js';
import { readStoredModelGroupsConfig } from './store.js';
import { evaluateModelGroupBeforeSend } from './turnRouting.js';

type Row = Pick<typeof sessions.$inferSelect, 'agentKind' | 'providerId' | 'model' | 'agentDeviceId'
  | 'remoteHostId' | 'status' | 'source' | 'effort' | 'fastMode' | 'contextWindow' | 'contextTokens'
  | 'lastTurnEndedAt' | 'sdkSessionId' | 'scheduledModelBaseline' | 'orcaRole' | 'orcaRemoteLead'>;
export type ReadLocalGroupSession = (sessionId: string) => Promise<Row | undefined>;

export function localRoute(row?: Row) {
  if (!row || row.status !== 'active' || row.source !== 'desktop' || row.remoteHostId || row.agentDeviceId
    || row.orcaRole || row.orcaRemoteLead || row.scheduledModelBaseline || !row.model || !row.providerId) return;
  const { agentKind, providerId } = row;
  if (agentKind !== 'cc' && agentKind !== 'codex' && agentKind !== 'pi') return;
  return { ...row, agentKind, providerId } as const;
}

/** 只确认已按选中来源落库的本地任务。渲染端不能借绑定来修改当前模型或授权新的设备。 */
export function confirmLocalGroupSession(sessionId: string, input: Record<string, unknown>, row?: Row): ModelGroupBindSessionResult {
  const selection = sanitizeLocalCustomModelGroupSelection(input.selection);
  const route = requireObject(input.route);
  const current = localRoute(row);
  if (!selection || !current || input.confirmBinding !== true || input.deferSelection
    || input.taskEffort !== undefined || input.taskEffortLevel !== undefined || route.agentDeviceId || route.accountId
    || current.model !== route.model || current.providerId !== route.providerId || current.agentKind !== route.agentKind) {
    throwIpcError('INVALID_PARAMS', '请选择当前任务使用的本机模型组。');
  }
  const group = modelGroupRouteFor(readStoredModelGroupsConfig(), selection, Date.now());
  const pickedKey = modelGroupCandidateKey({ agentKind: current.agentKind, providerId: current.providerId, model: current.model });
  if (group.outcome === 'missing' || !group.route.candidates.some(c => !c.off && !c.merged && !c.via
    && !c.agentDeviceId && !c.accountId && modelGroupCandidateKey(c) === pickedKey)) {
    throwIpcError('PRECONDITION_FAILED', '模型组已更改，请重新选择。');
  }
  if (!bindModelGroupSession(sessionId, selection, pickedKey)) {
    throwIpcError('PRECONDITION_FAILED', '未能保存任务的模型组。');
  }
  return { deferred: false, sessionId, selection, pickedKey };
}

interface SessionPorts {
  read: ReadLocalGroupSession;
  ready: () => boolean;
  available: (owner: string, facts: Map<string, ModelGroupCandidateFacts>) => Promise<ModelGroupsConfig>;
  apply: (target: SessionRouteSelection, from: SessionRouteSelection['agentKind']) => Promise<'applied' | 'staged'>;
}

/** 调用方持有会话发送锁。自动化、远端任务和已有手动选择不参与本地模型组换源。 */
export async function runLocalGroupBeforeSend(
  sessionId: string, ports: SessionPorts, options: { signal?: AbortSignal; hasImages?: boolean } = {},
) {
  const owner = activeOwnerScopeKey();
  const assertOwner = () => {
    if (owner !== activeOwnerScopeKey() || isAppSessionBoundaryPending()) {
      throwIpcError('PRECONDITION_FAILED', '账号已切换，请重新发送。');
    }
  };
  const binding = peekModelGroupSessionBinding(sessionId);
  if (!binding || options.signal?.aborted || !ports.ready()) return;
  assertOwner();
  const current = localRoute(await ports.read(sessionId));
  assertOwner();
  if (!current) return;
  if (!targetMatchesPickedKey(binding.pickedKey, current)) {
    clearModelGroupSessionState(sessionId);
    return;
  }
  const facts = new Map<string, ModelGroupCandidateFacts>();
  const config = await ports.available(owner, facts);
  assertOwner();
  const decision = await evaluateModelGroupBeforeSend({
    now: Date.now,
    readBinding: () => binding,
    config: () => config,
    candidateFacts: async route => route.candidates.map(candidate => {
      const fact = facts.get(modelGroupCandidateKey(candidate));
      return fact ? { ...fact, effort: candidate.effort } : {
        available: false, modelName: candidate.model, sourceName: candidate.providerId, windows: null,
      };
    }),
  }, sessionId, current, { hasImages: options.hasImages });
  assertOwner();
  if (decision.action !== 'switch' || decision.requiresHandoffForWindow || decision.crossLocation
    || decision.crossAccount || options.signal?.aborted || !ports.ready()) return;
  const target = decision.target;
  if (target.agentKind === 'acp' || target.agentDeviceId || target.accountId) return;
  const result = await ports.apply({
    agentKind: dbToMakerAgentKind(target.agentKind), model: target.model, providerId: target.providerId,
    effort: target.effort ?? null, fastMode: target.fastMode ?? false, agentDeviceId: null,
  }, dbToMakerAgentKind(current.agentKind));
  assertOwner();
  if (result !== 'applied') return;
  const persisted = localRoute(await ports.read(sessionId));
  assertOwner();
  const key = modelGroupCandidateKey({ agentKind: target.agentKind, model: target.model, providerId: target.providerId });
  if (targetMatchesPickedKey(key, persisted) && !bindModelGroupSession(sessionId, binding.selection, key)) {
    throwIpcError('PRECONDITION_FAILED', '未能保存任务的模型组。');
  }
}
