import { MAKER_INVOKE } from '../maker-ipc/channels.js';
import type { IpcHandlerRegistry } from '../maker-ipc/ipcHandlerRegistry.js';
import { servePeerInboxAction, servePeerInboxSnapshot, servePeerInboxThread } from './peerInboxActionCore.js';
import type { PeerInbox } from './peerInboxCore.js';

export interface PeerInboxIpcDeps {
  assertTrustedCaller(event: unknown): void;
  inbox(): PeerInbox | null;
}

export function registerPeerInboxIpc(registry: IpcHandlerRegistry, deps: PeerInboxIpcDeps): void {
  registry.handle(MAKER_INVOKE.PEER_INBOX_SNAPSHOT, (event) => {
    deps.assertTrustedCaller(event);
    return servePeerInboxSnapshot(deps.inbox());
  });
  registry.handle(MAKER_INVOKE.PEER_INBOX_THREAD, async (event, request: unknown) => {
    deps.assertTrustedCaller(event);
    const inbox = deps.inbox();
    const result = await servePeerInboxThread(inbox, request);
    return inbox && inbox !== deps.inbox() ? { ok: false, code: 'UNAVAILABLE' } : result;
  });
  registry.handle(MAKER_INVOKE.PEER_INBOX_ACT, async (event, request: unknown) => {
    deps.assertTrustedCaller(event);
    const inbox = deps.inbox();
    const result = await servePeerInboxAction(inbox, request);
    return inbox && inbox !== deps.inbox() ? { ok: false, code: 'UNAVAILABLE' } : result;
  });
}
