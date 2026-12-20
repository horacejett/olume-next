import type { LiziMcpSessionContext } from '@cindy/mcps';
import type { createImOutboundCallerAuthorizer } from '../mcp-integrations/imOutboundCaller.js';
import { ImOutboundError } from '../mcp-integrations/imOutboundCaller.js';
import { createPeerOutbound } from './peerInboxOutboundCore.js';
import type { PeerInbox } from './peerInboxCore.js';

// v192 imOutboundMcpServer 的个人收件箱分支。上下文和会话由宿主注入，不从工具参数取值。
export function createAuthorizedPeerOutbound(
  read: () => PeerInbox | null,
  getSessionContext: () => LiziMcpSessionContext,
  authorizeCaller: ReturnType<typeof createImOutboundCallerAuthorizer>,
) {
  const peer = createPeerOutbound(read);

  async function runAuthorized<T>(work: (sessionId: string, assertCurrent: () => void) => Promise<T>) {
    const context = getSessionContext();
    const sessionId = context.sessionId;
    if (!sessionId) throw new ImOutboundError('CALLER_UNAVAILABLE', '当前任务不可用。');
    const { assertCurrent } = await authorizeCaller(context);
    assertCurrent();
    try {
      return await work(sessionId, assertCurrent);
    } finally {
      assertCurrent();
    }
  }

  return {
    list(query?: string) {
      return runAuthorized(() => peer.list(query));
    },
    send(input: { targetId: string; text: string; idempotencyKey?: string }) {
      return runAuthorized((sessionId, assertCurrent) => peer.send({
        targetId: input.targetId,
        text: input.text.trim(),
        idempotencyKey: input.idempotencyKey?.trim(),
        sessionId,
      }, assertCurrent));
    },
  };
}
