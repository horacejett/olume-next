import type { ModelGroupTraceQuota } from '../../shared/modelGroups.js';

export const AUTO_USAGE_WINDOW_DAYS = 14;

export interface AutoUsageSourceStats {
  weight: number;
  sessions: number;
  tokens: number;
  lastActiveAt: number;
}

interface AutoUsageTrend {
  recentTokens: number;
  previousTokens: number;
  meteredDays: Set<string>;
}

export interface AutoUsageProfileSnapshot {
  computedAtMs: number;
  activeDays: number;
  weekdayActiveDays: number;
  weekendActiveDays: number;
  bySource: ReadonlyMap<string, AutoUsageSourceStats>;
  byCandidate: ReadonlyMap<string, AutoUsageSourceStats>;
  byModel: ReadonlyMap<string, AutoUsageSourceStats>;
  demandBySource: ReadonlyMap<string, AutoUsageTrend>;
  modelPriorities: Record<string, number>;
  sessionRoutes: ReadonlyMap<string, { providerId: string; agentDeviceId: string | null }>;
}

export function canonicalUsageModelId(model: string): string {
  const trimmed = model.trim().toLowerCase();
  if (!trimmed) return '';
  const slash = trimmed.lastIndexOf('/');
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

export function autoUsageSourceKey(agentDeviceId: string | null | undefined, providerId: string): string {
  return `${agentDeviceId ?? ''}\u0000${providerId}`;
}

export function autoUsageCandidateKey(
  agentDeviceId: string | null | undefined,
  providerId: string,
  model: string,
): string {
  return `${agentDeviceId ?? ''}\u0000${providerId}\u0000${canonicalUsageModelId(model)}`;
}

export function autoUsageCandidateWeight(
  profile: AutoUsageProfileSnapshot | null | undefined,
  candidate: { providerId: string; agentDeviceId?: string | null; model: string },
): number {
  if (!profile) return 0;
  const exact = profile.byCandidate.get(autoUsageCandidateKey(candidate.agentDeviceId, candidate.providerId, candidate.model))?.weight ?? 0;
  const source = profile.bySource.get(autoUsageSourceKey(candidate.agentDeviceId, candidate.providerId))?.weight ?? 0;
  if (exact <= 0 && source <= 0) return 0;
  return exact * 0.7 + source * 0.3;
}

export function effectiveRemainingTimeFactor(
  profile: AutoUsageProfileSnapshot | null | undefined,
  nowMs: number,
  resetAtMs: number | null,
): number {
  if (!profile || profile.activeDays < 4 || resetAtMs === null || resetAtMs <= nowMs) return 1;
  const remainingDays = (resetAtMs - nowMs) / 86_400_000;
  if (remainingDays < 0.25 || remainingDays > 7.5) return 1;
  const weekdayRate = profile.weekdayActiveDays / 10;
  const weekendRate = profile.weekendActiveDays / 4;
  const avgRate = (weekdayRate * 5 + weekendRate * 2) / 7;
  if (avgRate <= 0.05) return 1;

  const steps = Math.max(1, Math.min(28, Math.ceil(remainingDays * 4)));
  const stepMs = (resetAtMs - nowMs) / steps;
  let expectedRateSum = 0;
  for (let i = 0; i < steps; i += 1) {
    const mid = nowMs + stepMs * (i + 0.5);
    const dow = new Date(mid).getDay();
    expectedRateSum += dow === 0 || dow === 6 ? weekendRate : weekdayRate;
  }
  const remainingAvgRate = expectedRateSum / steps;
  const ratio = remainingAvgRate / avgRate;
  return Math.max(0.75, Math.min(1.25, ratio));
}

export function projectedQuotaWastePercent(
  profile: AutoUsageProfileSnapshot | null | undefined,
  candidate: { providerId: string; agentDeviceId?: string | null },
  quota: ModelGroupTraceQuota | null,
  nowMs: number,
): number | null {
  if (!profile || !quota || quota.resetAtMs === null || !Number.isFinite(quota.resetAtMs)
    || !Number.isFinite(quota.windowMs) || quota.windowMs <= 86_400_000
    || !Number.isFinite(quota.usedPercent) || quota.usedPercent < 0 || quota.usedPercent > 100) return null;
  const remainingMs = quota.resetAtMs - nowMs;
  const elapsedMs = quota.windowMs - remainingMs;
  if (!(remainingMs > 0 && elapsedMs >= 86_400_000)) return null;
  const trend = profile.demandBySource.get(autoUsageSourceKey(candidate.agentDeviceId, candidate.providerId));
  if (!trend || trend.meteredDays.size < 4 || trend.previousTokens <= 0) return null;
  const recentRate = trend.recentTokens / 3;
  const baselineRate = (trend.previousTokens + trend.recentTokens) / AUTO_USAGE_WINDOW_DAYS;
  const paceChange = Math.max(0.75, Math.min(1.25, recentRate / baselineRate));
  const timeFactor = effectiveRemainingTimeFactor(profile, nowMs, quota.resetAtMs);
  const expectedUse = quota.usedPercent * (remainingMs / elapsedMs) * paceChange * timeFactor;
  return Math.max(0, 100 - quota.usedPercent - expectedUse);
}
