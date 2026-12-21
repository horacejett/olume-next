import type { AgentInputQueuedMessage } from '../../shared/agentInputQueue.js';
import { parseOrcaRemoteLead } from '../../shared/orcaRemoteWorker.js';

export function isQuotaScheduleCurrent(schedule: { status: string; targetSessionId?: string | null } | undefined,
  sessionId: string): boolean {
  return schedule?.status === 'active' && (!schedule.targetSessionId || schedule.targetSessionId === sessionId);
}

export function createScheduledQuotaDispatchGuard(deps: {
  origin(sessionId: string, clientId: string): AgentInputQueuedMessage['origin'];
  isScheduleActive(scheduleId: string, sessionId: string): Promise<boolean>;
  reject(): never;
}) {
  return async (sessionId: string, sendOpts: unknown): Promise<void> => {
    const clientId = (sendOpts as { persistUserMessage?: { clientId?: string } } | undefined)?.persistUserMessage?.clientId;
    if (!clientId) return;
    const origin = deps.origin(sessionId, clientId);
    if (origin?.kind !== 'scheduler') return;
    if (!await deps.isScheduleActive(origin.scheduleId, sessionId) || deps.origin(sessionId, clientId) !== origin) deps.reject();
  };
}

interface SessionSnapshot {
  source?: string | null;
  status?: string;
  orcaRole?: string | null;
  orcaRemoteLead?: string | null;
  agentDeviceId?: string | null;
  remoteHostId?: string | null;
}

export function createAutomaticContinueEligibility(deps: {
  ownerEpoch(): string;
  isPaused(sessionId: string): boolean;
  readSession(sessionId: string): Promise<SessionSnapshot | null>;
  isShared(sessionId: string): boolean;
  goalOwnsRecovery(sessionId: string): Promise<boolean>;
}) {
  // 本机供应商组还没有上游的 BOT 派发归属校验，继续由 BOT 专属恢复链处理。
  async function eligible(sessionId: string, allowOrcaWorker: boolean): Promise<boolean> {
    const owner = deps.ownerEpoch();
    const current = () => owner === deps.ownerEpoch() && !deps.isPaused(sessionId) && !deps.isShared(sessionId);
    if (!current()) return false;
    const row = await deps.readSession(sessionId);
    if (!row || row.source === 'bot' || (row.status && row.status !== 'active') || !current()) return false;
    if (!allowOrcaWorker && (row.orcaRole === 'worker' || !!parseOrcaRemoteLead(row.orcaRemoteLead))) return false;
    if (await deps.goalOwnsRecovery(sessionId)) return false;
    return current();
  }
  return {
    usageLimit: (sessionId: string) => eligible(sessionId, false),
    providerGroup: (sessionId: string) => eligible(sessionId, true),
  };
}
