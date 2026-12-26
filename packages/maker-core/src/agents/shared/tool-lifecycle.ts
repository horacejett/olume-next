import { randomUUID } from 'node:crypto';

export const MODEL_REQUEST_USAGE = Symbol('olume.model-request-usage');
export const MODEL_REQUEST_SOURCE = Symbol('olume.model-request-source');
export const MODEL_SUBAGENT_USAGE = Symbol('olume.model-subagent-usage');
export interface SubagentUsageOrigin {
  childId: string;
  includedInTurnTotal?: boolean;
}
export type ModelRequestSource =
  | { agent: 'codex'; threadId: string; turnId: string }
  | { agent: 'claude-code'; messageId: string };

export function createModelRequestIdentity() {
  return { requestId: randomUUID(), requestStartedAt: Date.now() };
}

export type ModelRequestIdentity = ReturnType<typeof createModelRequestIdentity>;
