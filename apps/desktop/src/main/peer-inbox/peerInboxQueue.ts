import type { AgentInputCoordinator } from '../maker-ipc/agent-input-coordinator.js';
import type { HostPeerInboxHandoff, HostPeerInboxPorts } from './peerInboxHostCore.js';
import { matchesPeerInboxClaim } from './peerInboxTurn.js';

export type PeerInboxQueue = Pick<HostPeerInboxPorts, 'enqueue' | 'isSessionUsable' | 'hasPendingInput'>;

// 本地基线在没有目标时会直发。Host 必须先创建本机任务，再从同一队列发出首条和后续消息。
export function createPeerInboxQueue(ports: {
  session(id: string): Promise<{ status: string; remoteHostId?: string | null; agentDeviceId?: string | null } | undefined | null>;
  coordinator: Pick<AgentInputCoordinator, 'ensureQueueRestored' | 'isQueueRestored' | 'hasQueuedItemWhere'>;
  send(id: string, item: { text: string; clientId: string }, handoff: HostPeerInboxHandoff, check: () => void):
    Promise<{ ok: true } | { ok: false; errorCode: string }>;
  flush(id: string): Promise<void>;
  onTaskCreated(id: string): void;
}): PeerInboxQueue {
  const isSessionUsable = async (id: string) => {
    const row = await ports.session(id);
    return row?.status === 'active' && !row.remoteHostId && !row.agentDeviceId;
  };
  const restore = async (id: string, check: () => void) => {
    check();
    if (!id || !await isSessionUsable(id)) return false;
    check();
    await ports.coordinator.ensureQueueRestored(id);
    check();
    if (!ports.coordinator.isQueueRestored(id)) throw new Error('PEER_INBOX_QUEUE_UNAVAILABLE');
    return true;
  };
  return {
    isSessionUsable,
    async hasPendingInput(id, messageId, clientId, check) {
      if (!await restore(id, check)) return false;
      check();
      return ports.coordinator.hasQueuedItemWhere(id, item => matchesPeerInboxClaim(item, messageId, clientId),
        { includeRecovery: true });
    },
    async enqueue(id, item, handoff, check) {
      if (!await restore(id, check)) return { ok: false, errorCode: 'PEER_INBOX_SESSION_UNAVAILABLE' };
      check();
      const sent = await ports.send(id, item, handoff, check);
      check();
      if (!sent.ok) return sent;
      await ports.flush(id);
      check();
      if (handoff.firstInput) ports.onTaskCreated(id);
      return { ok: true };
    },
  };
}
