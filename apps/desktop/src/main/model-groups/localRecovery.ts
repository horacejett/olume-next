import { dbToMakerAgentKind } from '../../shared/agentKindConversion.js';
import type { AgentInputProjection } from '../../shared/agentInputQueue.js';
import type { ModelGroupSwitchOffer } from '../../shared/modelGroups.js';
import { isSameModelGroupSwitchOffer } from './switchApplyCore.js';
import { modelGroupRouteFor } from '../../shared/modelGroupRouteFor.js';
import { modelGroupAutoSwitchFor, modelGroupCandidateKey } from '../../shared/modelGroups.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import type { SessionRuntimeProfile } from '../maker-ipc/sessionRuntimeControl.js';
import { modelGroupAlignmentFitsContext } from './alignmentCore.js';
import { localRoute, type ReadLocalGroupSession, type SessionPorts } from './localSession.js';
import type { ModelGroupCandidateFacts } from './pick.js';
import { pickRecoveryCandidate, recoveryContext } from './recoveryPick.js';
import {
  bindModelGroupSession, peekModelGroupSessionBinding, targetMatchesPickedKey, type ModelGroupSessionBinding,
} from './sessionBindings.js';
import { readStoredModelGroupsConfig } from './store.js';

// 复用上游 interruptedTurnAutoResumeHooks 的瞬时错误策略，实际尝试仍由既有自动继续守卫授权。
const MODEL_GROUP_SAME_SOURCE_RETRIES = 2;
interface GroupInput {
  sessionId: string;
  owner: string;
  binding: ModelGroupSessionBinding;
  generation: number;
  enabled: boolean;
}

export interface LocalGroupRecovery extends GroupInput {
  manual?: true;
  manualOffer?: ModelGroupSwitchOffer;
  retrySameSource: boolean;
  hasImages: boolean;
}

export function createLocalGroupInputs() {
  // 对应已派发的输入。队列重建、切换账号或手动改选之后不能借旧输入重新发起任务。
  const modelGroupInputs = new WeakMap<object, GroupInput>();
  return {
    dispatched(sessionId: string, createOpts: object, generation: number) {
      const binding = peekModelGroupSessionBinding(sessionId);
      if (!binding) return;
      modelGroupInputs.set(createOpts, {
        sessionId, binding, generation, owner: activeOwnerScopeKey(),
        enabled: modelGroupAutoSwitchFor(readStoredModelGroupsConfig(), binding.selection),
      });
    },
    clear(createOpts: object) {
      modelGroupInputs.delete(createOpts);
    },
    recovery(sessionId: string, createOpts: object, attempt: number, hasImages: boolean): LocalGroupRecovery | undefined {
      const input = modelGroupInputs.get(createOpts);
      if (!input || input.sessionId !== sessionId) return;
      return {
        ...input, hasImages,
        retrySameSource: !input.enabled || attempt <= MODEL_GROUP_SAME_SOURCE_RETRIES,
      };
    },
  };
}

export function matchesGroupInput(input: LocalGroupRecovery, generation?: number, selected?: SessionRuntimeProfile): boolean {
  if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== input.owner
    || (generation !== undefined && generation !== input.generation)) return false;
  const current = peekModelGroupSessionBinding(input.sessionId);
  const { binding } = input;
  if (!current || current.at !== binding.at || current.pickedKey !== binding.pickedKey
    || current.selection.id !== binding.selection.id || current.selection.type !== binding.selection.type) return false;
  if (input.retrySameSource) return true;
  // 选择候选和拿到发送锁之间，用户仍可在设置中删除来源或关闭自动切换。
  const config = readStoredModelGroupsConfig();
  if (!input.manual && !modelGroupAutoSwitchFor(config, binding.selection)) return false;
  if (!selected) return true;
  const group = modelGroupRouteFor(config, binding.selection, Date.now());
  return group.outcome !== 'missing' && group.route.candidates.some(candidate =>
    !candidate.off && !candidate.accountId && !candidate.agentDeviceId && !candidate.merged && !candidate.via
    && targetMatchesPickedKey(modelGroupCandidateKey(candidate), selected));
}

/** 上游 switchOffer 的本机场景。来源、图像和窗口都能接续，才交给现有运行时切换事务。 */
export async function readLocalGroupRecoveryOffer(
  input: LocalGroupRecovery, current: SessionRuntimeProfile, visitedRoutes: readonly string[],
  read: ReadLocalGroupSession, available: SessionPorts['available'],
): Promise<ModelGroupSwitchOffer | null> {
  const { sessionId, binding, owner } = input;
  const row = localRoute(await read(sessionId));
  if (!row || current.agentDeviceId || current.providerId !== row.providerId || current.model !== row.model
    || (current.agentKind === 'claude-code' ? 'cc' : current.agentKind) !== row.agentKind
    || !targetMatchesPickedKey(binding.pickedKey, row) || !matchesGroupInput(input)) return null;

  const facts = new Map<string, ModelGroupCandidateFacts>();
  const config = await available(owner, facts);
  if (!input.manual && !modelGroupAutoSwitchFor(config, binding.selection)) return null;
  const now = Date.now();
  const target = modelGroupRouteFor(config, binding.selection, now);
  if (target.outcome === 'missing') return null;
  const { route } = target;
  const visited = new Set(visitedRoutes.map(key => key.replace(/^claude-code\u0000/, 'cc\u0000')));
  const eligible = {
    ...route,
    candidates: route.candidates.map(candidate => {
      const key = modelGroupCandidateKey(candidate);
      const fact = facts.get(key);
      return key === binding.pickedKey || (input.manual && candidate.providerId === current.providerId)
        || (!input.manual && visited.has(key)) || candidate.agentDeviceId || candidate.accountId
        || candidate.merged || candidate.via || candidate.agentKind === 'acp' || !fact?.available
        || (input.hasImages && fact.acceptsImage !== true)
        || !modelGroupAlignmentFitsContext(row.contextTokens, row.contextWindow ?? 0, fact.contextWindow)
        ? { ...candidate, off: true } : candidate;
    }),
  };
  const picked = pickRecoveryCandidate(eligible, route.candidates.map(candidate =>
    facts.get(modelGroupCandidateKey(candidate)) ?? {
      available: false, modelName: candidate.model, sourceName: candidate.providerId, windows: null,
    }), {
    now, lastPickedKey: binding.pickedKey, current: row, contextTokens: row.contextTokens, manual: input.manual,
    context: recoveryContext(binding, current, { hasImages: input.hasImages }),
  });
  if (!picked || picked.index === null) return null;
  const candidate = eligible.candidates[picked.index];
  const entry = picked.trace[picked.index];
  return {
    groupName: target.groupName, selection: binding.selection,
    agentKind: candidate.agentKind, providerId: candidate.providerId, model: candidate.model,
    modelName: entry.modelName, sourceName: entry.sourceName,
    ...(candidate.effort ? { effort: candidate.effort } : {}),
    crossEngine: candidate.agentKind !== row.agentKind,
  };
}

export async function readLocalGroupFallbackCandidate(
  input: LocalGroupRecovery, current: SessionRuntimeProfile, visitedRoutes: readonly string[],
  read: ReadLocalGroupSession, available: SessionPorts['available'],
): Promise<SessionRuntimeProfile | null> {
  const offer = await readLocalGroupRecoveryOffer(input, current, visitedRoutes, read, available);
  if (!offer || (input.manualOffer && !isSameModelGroupSwitchOffer(offer, input.manualOffer))) return null;
  return {
    agentKind: dbToMakerAgentKind(offer.agentKind), providerId: offer.providerId, model: offer.model,
    effort: (offer.effort as SessionRuntimeProfile['effort']) || null, fastMode: false,
  };
}

/** 手动切换只认可仍可重试的本机输入。新任务、远控和协作不能借用已失效的确认。 */
export function localRecoveryItem(projection?: AgentInputProjection) {
  if (!projection?.error || !projection.errorRetryText || projection.autoResumePending) return;
  const recovery = projection.recovery;
  if (!recovery) return;
  const item = recovery.kind === 'active-turn' ? recovery.item : projection.pendingQueue[0];
  if (!item || (recovery.kind === 'queue-head' && item.clientId !== recovery.clientId)
    || item.fromMobileClient || item.fromDeviceLinkClient || item.sourcePlugin
    || item.sharedTaskAuthor || item.origin || item.peerInbox) return;
  return item;
}

export function manualGroupInput(
  sessionId: string, generation: number, projection?: AgentInputProjection,
): LocalGroupRecovery | undefined {
  const item = localRecoveryItem(projection);
  const binding = peekModelGroupSessionBinding(sessionId);
  if (!item || !binding) return;
  return {
    sessionId, owner: activeOwnerScopeKey(), binding, generation, enabled: false,
    manual: true, retrySameSource: false,
    hasImages: !!item.chatMessage?.images?.length || item.files?.some(file => file.category === 'image') === true,
  };
}

export async function bindCommittedGroupRoute(
  input: LocalGroupRecovery, selected: SessionRuntimeProfile, read: ReadLocalGroupSession,
): Promise<boolean> {
  if (!selected.providerId) return false;
  const row = localRoute(await read(input.sessionId));
  const key = modelGroupCandidateKey({
    agentKind: selected.agentKind === 'claude-code' ? 'cc' : selected.agentKind,
    model: selected.model, providerId: selected.providerId,
  });
  return !!row && targetMatchesPickedKey(key, row) && matchesGroupInput(input, undefined, selected)
    && bindModelGroupSession(input.sessionId, input.binding.selection, key);
}
