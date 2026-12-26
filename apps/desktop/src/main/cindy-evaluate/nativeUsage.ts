import type { AuxiliaryAttribution, AuxiliaryTokens } from '../../shared/auxiliaryUsage.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { incrementDailyModelUsage, type DailyModelUsageDelta } from '../localDb/dailyModelUsage.js';

// This client maintains daily model counters, without a separate auxiliary
// ledger. These are returned token counts only, never an estimate of charges.
export async function withAuxiliaryUsage<T>(
  agentKind: DailyModelUsageDelta['agentKind'],
  attribution: AuxiliaryAttribution & { model: string },
  run: (record: (tokens: AuxiliaryTokens) => Promise<void>) => Promise<T>,
): Promise<T> {
  const owner = activeOwnerScopeKey();
  return run(async tokens => {
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== owner) return;
    await incrementDailyModelUsage({
      agentKind, model: attribution.model,
      inputTokensDelta: tokens.inputTokens ?? 0, outputTokensDelta: tokens.outputTokens ?? 0,
      cacheReadTokensDelta: tokens.cacheReadTokens ?? 0, cacheCreateTokensDelta: tokens.cacheCreateTokens ?? 0,
    });
  });
}
