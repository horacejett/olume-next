import type { IpcMainInvokeEvent } from 'electron';

import {
  KNOWLEDGE_RESOURCE_READ_TOOL,
  KNOWLEDGE_RESOURCE_SEARCH_TOOL,
  knowledgeMentionQuery,
  type KnowledgeResourceCandidate,
} from '../../shared/knowledgeReferences.js';
import { getDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';

type KnowledgeTool = typeof KNOWLEDGE_RESOURCE_SEARCH_TOOL | typeof KNOWLEDGE_RESOURCE_READ_TOOL;
export type CallKnowledgeTool = (
  tool: KnowledgeTool,
  args: Record<string, unknown>,
  workdir: string | undefined,
  signal: AbortSignal,
  sessionId?: string,
) => Promise<unknown>;

const ownRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function createKnowledgeReferenceSearchHandler(call: CallKnowledgeTool) {
  const inFlight = new WeakMap<IpcMainInvokeEvent['sender'], AbortController>();
  return async (event: IpcMainInvokeEvent, value: unknown): Promise<KnowledgeResourceCandidate[]> => {
    if (getDeviceLinkInvokeContext()) return [];
    assertTrustedAppRendererEvent(event);
    const request = ownRecord(value);
    const workdir = request?.workingDir;
    if (workdir !== undefined && (typeof workdir !== 'string' || workdir.length > 32_768 || workdir.includes('\0'))) return [];
    const query = knowledgeMentionQuery(typeof request?.query === 'string' ? request.query : undefined);
    if (!query) return [];
    inFlight.get(event.sender)?.abort();
    const active = new AbortController();
    inFlight.set(event.sender, active);
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(7000)]);
    let result: unknown;
    try {
      result = await call(KNOWLEDGE_RESOURCE_SEARCH_TOOL, { query }, workdir, signal);
    } finally {
      if (inFlight.get(event.sender) === active) inFlight.delete(event.sender);
    }
    if (signal.aborted) return [];
    if (!Array.isArray(result)) return [];
    return result.slice(0, 8).flatMap((value) => {
      const item = ownRecord(value);
      if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 256 ||
        /[\u0000-\u001f\u007f\u2028\u2029]/u.test(item.id) ||
        typeof item.title !== 'string' || typeof item.sourceLabel !== 'string') return [];
      const title = item.title.replace(/\s+/gu, ' ').trim().slice(0, 128);
      const sourceLabel = item.sourceLabel.replace(/\s+/gu, ' ').trim().slice(0, 120);
      return title ? [{ id: item.id, title, sourceLabel }] : [];
    });
  };
}
