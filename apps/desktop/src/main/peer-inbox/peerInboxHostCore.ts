import type { MessageSourcePlugin } from '@cindy/maker-shared/message-source';
import type { ModelRoute } from '@cindy/maker-shared/model-route';

import {
  AccountPreferenceError,
  createAccountPreferences,
  type AccountPreferenceRequest,
} from '../account-preferences/accountPreferencesCore.js';
import type { PeerInbox } from './peerInboxCore.js';
import {
  createPeerInboxHolder,
  type PeerInboxHolderPorts,
  type PeerInboxHost,
  type PeerInboxRoute,
} from './peerInboxHolderCore.js';

export interface HostPeerInboxHandoff {
  sourcePlugin: MessageSourcePlugin;
  peerInbox: { messageId: string; claimClientId?: string };
  firstInput: boolean;
}

export interface PeerInboxTaskInput extends PeerInboxRoute {
  id: string;
  title?: string;
  workspaceKind: 'dialogue';
  permissionMode: 'default';
  deferRuntimeStart: true;
}

export interface HostPeerInboxPorts {
  ready(): boolean;
  profileHoldGeneration(): number;
  request: AccountPreferenceRequest;
  subscribePreferenceChanges: PeerInboxHolderPorts['subscribePreferenceChanges'];
  bindTurnOutcome: PeerInboxHolderPorts['bindTurnOutcome'];
  ownerKey(): string;
  localStateFile(): string;
  deviceName(): string;
  defaultRoute(): PeerInboxRoute | undefined;
  taskTitle(name: string): string;
  createTask(input: PeerInboxTaskInput, assertCurrent: () => void): Promise<void>;
  discardTask(sessionId: string, assertCurrent: () => void): Promise<void>;
  enqueue(
    sessionId: string,
    item: { clientId: string; text: string },
    handoff: HostPeerInboxHandoff,
    assertCurrent: () => void,
  ): Promise<{ ok: true } | { ok: false; errorCode: string }>;
  isSessionUsable(sessionId: string): Promise<boolean>;
  hasPendingInput: PeerInboxHost['hasPendingInput'];
  publishChanged(): void;
  createId(): string;
  warn(message: string): void;
}

export function hostPeerInboxRoute(route: ModelRoute | undefined): PeerInboxRoute | undefined {
  if (!route || route.agentDeviceId) return undefined;
  return {
    agentKind: route.harness === 'claude' ? 'claude-code' : route.harness,
    model: route.model, providerId: route.providerId,
    ...(route.effort ? { effort: route.effort } : {}), fastMode: route.fastMode,
  };
}

type PeerInboxTaskPorts = Pick<HostPeerInboxPorts,
  'createId' | 'createTask' | 'discardTask' | 'enqueue' | 'isSessionUsable' | 'hasPendingInput'
  | 'defaultRoute' | 'taskTitle' | 'publishChanged'>;

export function createPeerInboxTaskHost(ports: PeerInboxTaskPorts): PeerInboxHost {
  return {
    async send(input) {
      input.assertCurrent();
      const created = !input.targetSessionId;
      const sessionId = input.targetSessionId ?? ports.createId();
      if (created) {
        const route = input.route;
        if (!route) return { ok: false, errorCode: 'ROUTE_UNAVAILABLE' };
        await ports.createTask({
          id: sessionId, title: input.title, agentKind: route.agentKind, model: route.model,
          ...(route.providerId ? { providerId: route.providerId } : {}),
          ...(route.effort ? { effort: route.effort } : {}),
          ...(route.fastMode !== undefined ? { fastMode: route.fastMode } : {}),
          workspaceKind: 'dialogue', permissionMode: 'default', deferRuntimeStart: true,
        }, input.assertCurrent);
      }
      let result: Awaited<ReturnType<HostPeerInboxPorts['enqueue']>>;
      const discardUnsent = async () => {
        if (!created) return;
        try {
          input.assertCurrent();
          await ports.discardTask(sessionId, input.assertCurrent);
        } catch {
          // 清理失败不能覆盖原来的入队错误。
        }
      };
      try {
        input.assertCurrent();
        result = await ports.enqueue(sessionId, { clientId: input.clientId, text: input.message }, {
          sourcePlugin: input.sourcePlugin, peerInbox: input.peerInbox, firstInput: created,
        }, input.assertCurrent);
      } catch (error) {
        await discardUnsent();
        throw error;
      }
      if (result.ok) return { ok: true, targetSessionId: sessionId };
      await discardUnsent();
      return { ok: false, errorCode: result.errorCode };
    },
    isSessionUsable: sessionId => ports.isSessionUsable(sessionId),
    hasPendingInput: (sessionId, messageId, clientId, assertCurrent) => ports.hasPendingInput(sessionId, messageId, clientId, assertCurrent),
    defaultRoute: () => ports.defaultRoute(),
    taskTitle: name => ports.taskTitle(name),
    broadcast: () => ports.publishChanged(),
  };
}

export function createHostPeerInbox(ports: HostPeerInboxPorts) {
  const request: AccountPreferenceRequest = async (path, init) => {
    if (!ports.ready()) throw new AccountPreferenceError('UNAVAILABLE');
    return ports.request(path, init);
  };

  const holder = createPeerInboxHolder({
    host: createPeerInboxTaskHost(ports),
    request,
    preferences: createAccountPreferences({ request, operationPrefix: 'peer-inbox' }),
    subscribePreferenceChanges: listener => ports.subscribePreferenceChanges(key => { if (ports.ready()) listener(key); }),
    bindTurnOutcome: sink => ports.bindTurnOutcome((...outcome) => ports.ready() ? sink(...outcome) : undefined),
    lifetime: () => ports.ready() ? ports.profileHoldGeneration() : null,
    ownerKey: () => ports.ownerKey(),
    localStateFile: () => ports.localStateFile(),
    deviceName: () => ports.deviceName(),
    warn: message => ports.warn(message),
  });

  function inbox(): PeerInbox | null {
    if (ports.ready()) return holder.inbox();
    holder.release();
    return null;
  }

  return {
    inbox,
    noteChanged: () => { inbox()?.noteChanged(); },
    release: holder.release,
    dispose: () => holder.dispose(),
  };
}

export type HostPeerInbox = ReturnType<typeof createHostPeerInbox>;
