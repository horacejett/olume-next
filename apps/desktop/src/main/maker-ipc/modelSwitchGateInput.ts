import { modelSwitchPreservesContextWindow } from '../../shared/modelSwitchAssessment.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { hasModelWindowContextToProtect } from './contextOverflowRollover.js';

export function resolveModelSwitchContextTokens(
  runtimeStatus: { contextTokens?: number | null },
  liveContextTokens: number | undefined,
): { contextTokensKnown: boolean; contextTokens: number } {
  const persistedContextTokens =
    typeof runtimeStatus.contextTokens === 'number' &&
    Number.isFinite(runtimeStatus.contextTokens) &&
    runtimeStatus.contextTokens >= 0
      ? runtimeStatus.contextTokens
      : null;
  const verifiedLiveContextTokens =
    typeof liveContextTokens === 'number' && Number.isFinite(liveContextTokens)
      ? liveContextTokens
      : null;
  const liveUsageIsAuthoritative =
    verifiedLiveContextTokens !== null &&
    (verifiedLiveContextTokens > 0 || persistedContextTokens === 0);
  const contextTokensKnown = liveUsageIsAuthoritative || persistedContextTokens !== null;
  const contextTokens = liveUsageIsAuthoritative
    ? verifiedLiveContextTokens
    : (persistedContextTokens ?? 0);
  return { contextTokensKnown, contextTokens };
}

/** 同一路由调整推理档位时，Pi 也可能因配置变动而要求重建原生会话。 */
export function assertPiReloadPreservesContext(input: {
  persisted: { contextTokens?: number | null };
  usage?: { contextTokens?: number; contextWindow?: number | null };
  localWindowRebuild: boolean;
  piTargetWindow?: number | null;
  resolveVerifiedWindow: () => number | null;
}): void {
  const { usage, piTargetWindow } = input;
  const { contextTokensKnown, contextTokens } = resolveModelSwitchContextTokens(input.persisted, usage?.contextTokens);
  if (!hasModelWindowContextToProtect(contextTokensKnown, contextTokens)) return;
  if (!input.localWindowRebuild) {
    throwIpcError('PRECONDITION_FAILED', 'Pi cannot reload this task outside the model-window transaction');
  }
  const verifiedWindow = input.resolveVerifiedWindow();
  if (!modelSwitchPreservesContextWindow(usage?.contextWindow, piTargetWindow) ||
      !modelSwitchPreservesContextWindow(usage?.contextWindow, verifiedWindow)) {
    throwIpcError('MODEL_WINDOW_TARGET_CONTEXT_UNKNOWN',
      'Pi cannot reload this task without preserving its current context window');
  }
}
