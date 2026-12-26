import { getClaudeSessionBackgroundActivity } from '../maker-host/claude-session-background-activity.js';
import { getTaskActionSession, isSessionInTurn, isSessionTurnPendingCompletion } from '../maker-ipc/register.js';
import { isProvisionalSession } from './provisionalSessions.js';

/** 本机 MCP 和受控端使用同一套运行中判定。 */
export function isTaskBusyForArchive(id: string): boolean {
  const live = getTaskActionSession(id);
  return isSessionInTurn(id) || !!live?.isTurnRunning() || (live?.listBackgroundTasks().length ?? 0) > 0
    || isSessionTurnPendingCompletion(id) || getClaudeSessionBackgroundActivity(id) || isProvisionalSession(id);
}
