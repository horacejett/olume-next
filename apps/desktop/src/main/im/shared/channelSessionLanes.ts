// 来自 makecindy/cindy v0.1.192（Apache-2.0），按 OLUME 账号和登录代次隔离。
import type { TurnPermissionPolicy } from '@cindy/maker-core';

import type { ImMessageOrigin } from '../../../shared/imMessageSource';
import { desktopMakerLogger } from '../../maker-host/logger-adapter.js';
import { createOverrideSettingsFile } from '../../maker-host/override-settings-file.js';
import { activeOwnerScopeKey, ownerScopedUserDataPath } from '../../appSessionState.js';
import type { ImChannelNoteSource } from './channelNote';
import { isGuestTurnAuthority } from './channelToolPolicy';

const log = desktopMakerLogger.child('channel-shared-sessions');

export { SHARED_MEMORY_SCRUB_BLOCKED_MESSAGE, SharedMemoryScrubBlockedError } from './sharedMemoryError.js';

const MAX_ENTRIES = 16_384;

interface SharedSessionsFile {
  sessions: string[];
  cleanNativeSessions?: string[];
}

function normalizeIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(-MAX_ENTRIES);
}

function normalize(raw: unknown): SharedSessionsFile {
  const obj = raw && typeof raw === 'object' ? (raw as { sessions?: unknown; cleanNativeSessions?: unknown }) : undefined;
  if (!Array.isArray(obj?.sessions) || (obj.cleanNativeSessions !== undefined && !Array.isArray(obj.cleanNativeSessions))) {
    throw new Error('共享任务记录格式异常');
  }
  const sessions = normalizeIds(obj.sessions);
  const sessionSet = new Set(sessions);
  return {
    sessions,
    cleanNativeSessions: normalizeIds(obj?.cleanNativeSessions).filter((id) => sessionSet.has(id)),
  };
}

function appendBounded(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? [...ids] : [...ids, id].slice(-MAX_ENTRIES);
}

const store = createOverrideSettingsFile<SharedSessionsFile>({
  filePath: () => ownerScopedUserDataPath('channel-shared-sessions.json'),
  scopeKey: activeOwnerScopeKey,
  logLoadedValue: false,
  logReadErrorDetails: false,
  defaults: { sessions: [], cleanNativeSessions: [] },
  normalize,
  log,
  label: 'channel-shared-sessions',
  maxBytes: 1_048_576,
  preserveUnreadableFile: true,
});

export function isSharedChannelTurn(turn: {
  channelNoteSource?: Pick<ImChannelNoteSource, 'chatKind'>;
  messageOrigin?: Pick<ImMessageOrigin, 'chat'>;
  turnPermissionPolicy?: Pick<TurnPermissionPolicy, 'autoReviewContext'>;
}): boolean {
  const authority = turn.turnPermissionPolicy?.autoReviewContext;
  return turn.channelNoteSource?.chatKind === 'group'
    || turn.messageOrigin?.chat?.kind === 'group'
    || authority?.source === 'group'
    || isGuestTurnAuthority(authority);
}

// 账号更换后相同任务 ID 不能沿用旧实例的干净标记，排队中的写入也不能改写新账号。
function ownerKey(sessionId: string): string {
  return JSON.stringify([activeOwnerScopeKey(), sessionId]);
}

const notedThisProcess = new Set<string>();
const persistedSharedThisProcess = new Set<string>();
const persistedCleanThisProcess = new Set<string>();
let ledgerWriteTail: Promise<void> = Promise.resolve();

function enqueueLedgerWrite(task: () => Promise<void>): Promise<void> {
  const scope = activeOwnerScopeKey();
  const run = ledgerWriteTail.then(() => {
    if (scope !== activeOwnerScopeKey()) throw new Error('OWNER_CHANGED');
    return task();
  });
  ledgerWriteTail = run.then(() => undefined, () => undefined);
  return run;
}

function readState(): SharedSessionsFile {
  store.invalidateIfChanged();
  const state = store.read();
  if (store.isUnreadable()) throw new Error('共享任务索引状态不可读');
  return state;
}

function readSessions(): string[] {
  return readState().sessions;
}

export function isSharedChannelSession(sessionId: string): boolean {
  if (!sessionId) return false;
  if (notedThisProcess.has(ownerKey(sessionId))) return true;
  try {
    return readSessions().includes(sessionId);
  } catch (error) {
    log.warn('无法读取共享任务记录，隐藏个人记忆索引', {
      error: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
}

export async function noteSharedChannelSession(sessionId: string): Promise<void> {
  if (!sessionId) return;
  notedThisProcess.add(ownerKey(sessionId));
  try {
    await enqueueLedgerWrite(async () => {
      const persistedKey = ownerKey(sessionId);
      if (persistedSharedThisProcess.has(persistedKey)) return;
      await store.updateAtomic((current) => {
        if (current.value.sessions.includes(sessionId)) return {};
        const sessions = appendBounded(current.value.sessions, sessionId);
        const sessionSet = new Set(sessions);
        const cleanNativeSessions = (current.value.cleanNativeSessions ?? []).filter((id) => sessionSet.has(id));
        return { sessions, cleanNativeSessions };
      });
      persistedSharedThisProcess.add(persistedKey);
    });
  } catch (error) {
    log.warn('共享任务标记未落盘，本次运行继续隔离', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const startedWithAccountIndex = new Set<string>();
const cleanNativeThisProcess = new Set<string>();

export function isNativeSessionCleanOfAccountIndex(sessionId: string): boolean {
  if (!sessionId) return false;
  if (startedWithAccountIndex.has(ownerKey(sessionId))) return false;
  if (cleanNativeThisProcess.has(ownerKey(sessionId))) return true;
  try {
    return (readState().cleanNativeSessions ?? []).includes(sessionId);
  } catch {
    return false;
  }
}

export async function noteSessionStartAccountIndex(
  sessionId: string,
  included: boolean,
  options?: { resumed?: boolean; shared?: boolean },
): Promise<void> {
  if (!sessionId) return;
  if (included) {
    startedWithAccountIndex.add(ownerKey(sessionId));
    cleanNativeThisProcess.delete(ownerKey(sessionId));
    return;
  }
  startedWithAccountIndex.delete(ownerKey(sessionId));
  if (options?.resumed || !options?.shared) return;
  notedThisProcess.add(ownerKey(sessionId));
  cleanNativeThisProcess.add(ownerKey(sessionId));
  try {
    await enqueueLedgerWrite(async () => {
      const persistedKey = ownerKey(sessionId);
      if (persistedSharedThisProcess.has(persistedKey) && persistedCleanThisProcess.has(persistedKey)) return;
      await store.updateAtomic((current) => {
        const hasSession = current.value.sessions.includes(sessionId);
        const hasClean = (current.value.cleanNativeSessions ?? []).includes(sessionId);
        if (hasSession && hasClean) return {};
        const sessions = appendBounded(current.value.sessions, sessionId);
        const sessionSet = new Set(sessions);
        const cleanNativeSessions = appendBounded(
          (current.value.cleanNativeSessions ?? []).filter((id) => sessionSet.has(id)),
          sessionId,
        );
        return { sessions, cleanNativeSessions };
      });
      persistedSharedThisProcess.add(persistedKey);
      persistedCleanThisProcess.add(persistedKey);
    });
  } catch (error) {
    log.warn('未保存索引隔离状态，重启后将重新检查', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function sharedSessionCarriesAccountIndex(sessionId: string, isShared?: boolean): boolean {
  return startedWithAccountIndex.has(ownerKey(sessionId)) && (isShared === true || isSharedChannelSession(sessionId));
}

export function sharedNativeSessionNeedsAccountIndexScrub(
  sessionId: string,
  row: { agentKind: string; sdkSessionId?: string | null; remoteHostId?: string | null },
  isSharedTask = false,
): boolean {
  if (!sessionId || !row.sdkSessionId || row.remoteHostId) return false;
  if (row.agentKind !== 'acp' && row.agentKind !== 'codex') return false;
  if (!isSharedTask && !isSharedChannelSession(sessionId)) return false;
  return startedWithAccountIndex.has(ownerKey(sessionId)) || !isNativeSessionCleanOfAccountIndex(sessionId);
}

export function forgetNotedChannelSessionsForTest(): void {
  notedThisProcess.clear();
  persistedSharedThisProcess.clear();
  persistedCleanThisProcess.clear();
  startedWithAccountIndex.clear();
  cleanNativeThisProcess.clear();
}
