import type { AgentEvent, Session, TurnPermissionPolicy } from '@cindy/maker-core';
import { PLUGIN_REPLY_NO_REPLY } from '@cindy/maker-shared/message-source';
import type { AgentInputQueuedMessage } from '../../shared/agentInputQueue.js';

import { observeHookTurn, type HookTurnObserverDeps } from '../hook-control/turnObserver.js';
import { channelGuestForceConfirmToolCall } from '../im/shared/channelToolPolicy.js';
import { reservePeerInboxPermission } from './peerInboxPermission.js';
import type { PeerInbox } from './peerInboxCore.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { createLogger } from '../logger.js';

const log = createLogger('peer-inbox-turn');

export type PeerInboxTurnOutcome =
  | { kind: 'reply'; text: string }
  | { kind: 'no_reply' }
  | { kind: 'failed' };

type OutcomeSink = (messageId: string, sessionId: string, outcome: PeerInboxTurnOutcome, clientId?: string) => void;

let outcomeSink: OutcomeSink | undefined;
const peerTurns = new WeakMap<Session, (generation: number) => {
  policy: TurnPermissionPolicy;
  afterTurnReserved(): Promise<void>;
  releasePermission(): void;
  beforeStart(): Promise<void>;
  assertCurrent(): void;
  adopt(generation: number): void;
} | undefined>();

export function discardPeerInboxQueuedInput(
  sessionId: string, peerInbox: NonNullable<AgentInputQueuedMessage['peerInbox']>, clientId: string,
): void {
  outcomeSink?.(peerInbox.messageId, sessionId, { kind: 'failed' }, peerInbox.claimClientId ?? clientId);
}

export function matchesPeerInboxClaim(item: AgentInputQueuedMessage, messageId: string, clientId?: string): boolean {
  return item.peerInbox?.messageId === messageId
    && (clientId === undefined || (item.peerInbox.claimClientId ?? item.clientId) === clientId);
}

export function peerInboxSilentStopContinuation(session: Session, generation: number) {
  return peerTurns.get(session)?.(generation);
}

export function bindPeerInboxTurnOutcome(sink: OutcomeSink): () => void {
  outcomeSink = sink;
  return () => { if (outcomeSink === sink) outcomeSink = undefined; };
}

export function createPeerInboxTurnPermissionPolicy(messageId: string): TurnPermissionPolicy {
  return {
    origin: { kind: 'im', channel: 'olume', taskId: messageId },
    autoReviewContext: { requesterAuthority: 'guest', source: 'direct' },
    confirmationSurface: 'desktop',
    confirmationTimeoutMs: 30 * 60_000,
    forceConfirmToolCall: channelGuestForceConfirmToolCall,
  };
}

export function peerInboxOutcomeFromFinalText(final: string): PeerInboxTurnOutcome {
  const text = final.trim();
  return !text || text === PLUGIN_REPLY_NO_REPLY ? { kind: 'no_reply' } : { kind: 'reply', text };
}

function wasStopped(completion: AgentEvent | undefined): boolean {
  const data = completion?.data as { aborted?: unknown; interrupted?: unknown; cancelled?: unknown } | null | undefined;
  return data?.aborted === true || data?.interrupted === true || data?.cancelled === true;
}

interface PeerInboxRuntime {
  getSession(id: string): Session | undefined;
  onSilentStopSettled: HookTurnObserverDeps['onSilentStopSettled'];
  authorizeDelivery: PeerInbox['authorizeDelivery'];
}

// 绑定同一登录代次、收件箱实例与 Session。静默续跑也必须续签，不因换号退化为本机所有者操作。
export function preparePeerInboxTurn(
  ports: PeerInboxRuntime, instance: object, sessionId: string, messageId: string, clientId: string,
) {
  const owner = getCurrentDbClientSnapshot();
  const sink = outcomeSink;
  let releasePermission = () => {};
  let lease: (() => void) | undefined;
  let stop: (() => void) | undefined;
  const assertSession = () => {
    const session = ports.getSession(sessionId);
    if (!owner || !sink || owner !== getCurrentDbClientSnapshot() || sink !== outcomeSink
      || !session || session !== instance) throw new Error('PEER_INBOX_SESSION_UNAVAILABLE');
    return session;
  };
  const assertCurrent = () => {
    assertSession();
    if (!lease) throw new Error('PEER_INBOX_CLAIM_REQUIRED');
    lease();
  };
  const renew = async () => {
    assertSession();
    lease = await ports.authorizeDelivery(messageId, clientId);
    assertCurrent();
  };
  const reservation = {
    async afterTurnReserved() {
      const session = assertSession();
      await reservePeerInboxPermission(session, release => { releasePermission = release; },
        () => log.warn('访客临时审批模式恢复失败'));
    },
    releasePermission: () => releasePermission(),
  };
  return {
    ...reservation,
    policy: createPeerInboxTurnPermissionPolicy(messageId),
    async beforeStart() {
      await renew();
      stop = observePeerInboxReply(ports, sessionId, messageId, clientId, renew, assertCurrent, reservation)(instance);
      if (!stop) throw new Error('PEER_INBOX_SESSION_UNAVAILABLE');
    },
    assertCurrent,
    stop: () => { releasePermission(); stop?.(); },
  };
}

function observePeerInboxReply(
  ports: PeerInboxRuntime, sessionId: string, messageId: string, clientId: string,
  beforeStart: () => Promise<void>, assertCurrent: () => void,
  reservation: { afterTurnReserved(): Promise<void>; releasePermission(): void },
) {
  const sink = outcomeSink;
  const owner = getCurrentDbClientSnapshot();
  return (instance: object): (() => void) | undefined => {
    const session = ports.getSession(sessionId);
    if (!session || session !== instance || owner !== getCurrentDbClientSnapshot()) return undefined;
    let generation = session.getTurnGeneration();
    let completed = false;
    let settled = false;
    const continuation = (previous: number) => previous === generation
      ? {
        ...reservation,
        policy: createPeerInboxTurnPermissionPolicy(messageId),
        beforeStart,
        assertCurrent,
        adopt: (reserved: number) => { generation = reserved; },
      }
      : undefined;
    peerTurns.set(session, continuation);
    const finish = (outcome?: PeerInboxTurnOutcome) => {
      if (settled) return;
      settled = true;
      reservation.releasePermission();
      if (peerTurns.get(session) === continuation) peerTurns.delete(session);
      if (outcome && sink === outcomeSink && owner === getCurrentDbClientSnapshot()) sink?.(messageId, sessionId, outcome, clientId);
    };
    const observer = observeHookTurn({
      id: session.id,
      onStatusChange: listener => session.onStatusChange(listener),
      beginTurnContinuationWait: id => session.beginTurnContinuationWait(id),
      onTurnContinuationChange: listener => session.onTurnContinuationChange(listener),
      onEvent: listener => session.onEvent(event => {
        const eventGeneration = event.sessionTurnGeneration;
        if (event.sessionInstanceId && event.sessionInstanceId !== session.instanceId) return;
        if (event.turnScope === 'background' || eventGeneration === undefined || eventGeneration < generation) return;
        if (eventGeneration > generation) {
          observer.stop();
          finish();
          return;
        }
        listener(event);
      }),
    }, {
      log,
      onTurnTerminal: (_origin, completion) => {
        const terminal = session.getObservedCurrentTurnTerminal();
        completed = !!completion && terminal.generation === generation && terminal.kind === 'done' && !wasStopped(completion);
      },
      onSilentStopSettled: (...args) => ports.onSilentStopSettled(...args),
    });
    void observer.finished.then(() => {
      if (!completed || observer.errorReason || ports.getSession(sessionId) !== session) {
        finish();
        return;
      }
      finish(peerInboxOutcomeFromFinalText(observer.finalText()));
    }).catch(() => finish());
    return () => {
      observer.stop();
      finish();
    };
  };
}
