import type { SessionActivitySnapshot } from '@cindy/maker-shared/session-activity';

import { getAgentIslandService } from '../agent-island/service.js';
import { readPersistedSessionActivityFacts, type PersistedSessionActivityFacts } from '../localDb/sessionActivityFacts.js';
import { readLatestSessionTerminal } from '../localDb/sessionTerminal.js';
import { createSessionActivityReader, type SessionActivityReaderDeps } from './sessionActivityReader.js';

export type { PersistedSessionActivityFacts } from '../localDb/sessionActivityFacts.js';
export { createSessionActivityReader } from './sessionActivityReader.js';
export type { SessionActivityReaderDeps } from './sessionActivityReader.js';

const readDefaultSessionActivity = createSessionActivityReader({
  getLiveSnapshot: (sessionId) =>
    getAgentIslandService()?.getSessionActivitySnapshot(sessionId) ?? null,
  getPersistedFacts: readPersistedSessionActivityFacts,
  getLatestTerminal: readLatestSessionTerminal,
});

/** Main-owned canonical activity read shared by UI-backed state and MCP probes. */
export function readCanonicalSessionActivity(
  sessionId: string,
): Promise<SessionActivitySnapshot> {
  return readDefaultSessionActivity(sessionId);
}

// 每次查询只取得一次主进程的活动快照。只读列表传入已筛选行和尾部时间，避免逐行查库。
export function createCanonicalSessionActivityBatchReader(
  persisted: ReadonlyMap<string, PersistedSessionActivityFacts>,
  getLatestTerminal: typeof readLatestSessionTerminal = readLatestSessionTerminal,
  isTurnRunning?: SessionActivityReaderDeps['isTurnRunning'],
) {
  const live = new Map(
    (getAgentIslandService()?.getSessionActivitySnapshots() ?? []).map((item) => [item.sessionId, item]),
  );
  return createSessionActivityReader({
    getLiveSnapshot: (sessionId) => persisted.has(sessionId) ? live.get(sessionId) ?? null : null,
    getPersistedFacts: async (sessionId) => persisted.get(sessionId) ?? null,
    getLatestTerminal,
    isTurnRunning,
  });
}
