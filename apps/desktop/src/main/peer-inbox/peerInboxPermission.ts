// 移植自 makecindy/cindy v0.1.192 temporaryTurnPermission 与 telegramQuestionReply（Apache-2.0）。
import { isTerminalAgentErrorEvent, type Session } from '@cindy/maker-core';
import { isProductTurnDoneEvent } from '@cindy/maker-shared/turn-continuation';
import { markSharedGuestTurn } from '../maker-host/sharedGuestTurnRegistry.js';

async function beginTemporaryImPermission(
  session: Session,
  setCleanup: (cleanup: () => void) => void,
  warn: (error: unknown) => void,
): Promise<void> {
  const previous = session.stablePermissionModeState;
  const policy = session.capabilities.turnPermissionPolicy;
  if (!previous?.mode || !policy?.supported.supported) throw new Error('PEER_INBOX_APPROVAL_UNAVAILABLE');
  if (previous.mode !== 'bypassPermissions') {
    if (policy.unsupportedPermissionModes?.includes(previous.mode)) throw new Error('PEER_INBOX_APPROVAL_UNAVAILABLE');
    return;
  }
  if (!session.capabilities.setPermissionModeMidSession?.supported ||
      !session.capabilities.permissionModes?.some(mode => mode.id === 'auto') ||
      policy.unsupportedPermissionModes?.includes('auto')) throw new Error('PEER_INBOX_APPROVAL_UNAVAILABLE');

  const originalMode = previous.mode;
  const release = session.acquireTurnLease();
  const switching = session.setPermissionModeIfUnchanged(previous, 'auto');
  let released = false;
  const cleanup = () => {
    if (released) return;
    released = true;
    void switching.then(async changed => {
      if (changed) await session.setPermissionModeIfUnchanged(
        { mode: 'auto', generation: previous.generation + 1 }, originalMode,
      );
    }).catch(warn).finally(release);
  };
  setCleanup(cleanup);
  if (!await switching) throw new Error('PEER_INBOX_PERMISSION_CHANGED');
}

// 每次预约单独持有。静默停止也要先释放，否则下一次 send 会一直等上一轮的租约。
export async function reservePeerInboxPermission(
  session: Session, setCleanup: (cleanup: () => void) => void, warn: () => void,
): Promise<void> {
  const generation = session.getTurnGeneration();
  const unmark = markSharedGuestTurn(session);
  let restore = () => {};
  let unsubscribe = () => {};
  let unsubscribeStatus = () => {};
  const cleanup = () => {
    unsubscribe();
    unsubscribeStatus();
    unmark();
    restore();
  };
  setCleanup(cleanup);
  try {
    await beginTemporaryImPermission(session, release => { restore = release; }, warn);
    if (session.getStatus() !== 'active' || session.getTurnGeneration() !== generation) {
      throw new Error('PEER_INBOX_SESSION_UNAVAILABLE');
    }
    unsubscribe = session.onEvent(event => {
      if (event.sessionInstanceId !== session.instanceId || event.sessionTurnGeneration !== generation ||
          event.turnScope === 'background' || event.agentMeta?.parentUuid ||
          !(isProductTurnDoneEvent(event) || isTerminalAgentErrorEvent(event))) return;
      const terminal = session.getObservedCurrentTurnTerminal();
      if (terminal.generation === generation && terminal.kind !== 'none') cleanup();
    });
    unsubscribeStatus = session.onStatusChange(status => {
      if (status === 'closed' || status === 'error') cleanup();
    });
  } catch (error) {
    cleanup();
    throw error;
  }
}
