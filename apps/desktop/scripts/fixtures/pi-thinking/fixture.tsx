import type { ComponentProps } from 'react';
import { mountPage, subscription, forbid } from '../../ui-page/harness';
import { setProviderModelThinking } from '../../../src/renderer/state/providerModelMemory';
import { ChatInput } from '../../../src/renderer/components/new-chat/ChatInput';
import { buildUserProvider, type ProviderView } from '@cindy/model-providers';
import {
  beginProvidersRefresh,
  commitProvidersSnapshot,
} from '../../../src/renderer/lib/providersSnapshotStore';
import {
  beginLocalCapabilitiesRefresh,
  commitLocalCapabilitiesSnapshot,
  type AgentCapabilities,
} from '../../../src/renderer/hooks/useAgentCapabilities';

const provider = {
  ...buildUserProvider({
    id: 'thinking-fixture',
    name: 'Pi fixture',
    runtimes: {
      pi: {
        baseUrl: 'http://127.0.0.1:1',
        wireProtocol: 'openai-chat',
        models: [
          {
            id: 'fixture-a',
            name: 'Model A',
            efforts: ['low', 'high'],
            defaultEffort: 'high',
            reasoning: true,
          },
          {
            id: 'fixture-b',
            name: 'Model B',
            efforts: ['low', 'high'],
            defaultEffort: 'low',
            reasoning: true,
          },
        ],
      },
    },
  }),
  connected: true,
} as ProviderView;
const capabilities: AgentCapabilities = {
  hasFastMode: false,
  availableModels: provider.models.pi!.map((model) => ({
    ...model,
    displayName: model.name,
    contextWindow: 128000,
    efforts: ['low', 'high'],
    defaultEffort: 'high',
  })),
  effortLevels: [
    { id: 'low', displayName: 'Low' },
    { id: 'high', displayName: 'High' },
  ],
  permissionModes: [{ id: 'ask', displayName: 'Ask' }],
  supportsSessionAgentSwitch: true,
};
const snapshot = {
  dataOwnerId: null,
  ownerGeneration: 0,
  providers: [provider],
  providerOrder: [provider.id],
};
const attachmentState: ComponentProps<typeof ChatInput>['attachmentState'] = {
  attachments: [],
  hasAttachments: false,
  rejections: [],
  pendingFoldersVersion: 0,
  pendingFileMentionsVersion: 0,
  consumePendingFolders: () => [],
  consumePendingFileMentions: () => [],
  addFiles: forbid('attachments.addFiles'),
  addClipboardImage: forbid('attachments.addClipboardImage'),
  dismissRejection: forbid('attachments.dismissRejection'),
  clearRejections: forbid('attachments.clearRejections'),
  addFolderPath: forbid('attachments.addFolderPath'),
  addFileMention: forbid('attachments.addFileMention'),
  removeFile: forbid('attachments.removeFile'),
  updateFile: forbid('attachments.updateFile'),
  discardFiles: forbid('attachments.discardFiles'),
  restoreFiles: forbid('attachments.restoreFiles'),
  clearFiles: forbid('attachments.clearFiles'),
};
const calls: unknown[][] = [];
Object.assign(window, { piThinkingCalls: calls });
void mountPage({
  route: '/',
  host: {
    deviceLink: {
      onRemotePush: subscription('remotePush'),
      listDevices: async () => ({ devices: [] }),
      onPresenceChanged: subscription('presence'),
      onStatusChanged: subscription('linkStatus'),
    },
    voiceInput: {
      onGlobalShortcutTrigger: subscription('voiceShortcut'),
      onDataChanged: subscription('voiceData'),
      onEvent: subscription('voiceEvent'),
      getMicrophonePermissionCached: () => ({ ok: false }),
      prewarm: async () => {},
      cancel: async () => {},
    },
    maker: {
      listProviders: async () => snapshot,
      getCapabilities: async () => capabilities,
      listSessions: async () => [],
      listAvailableAgents: async () => ['pi'],
      onAgentsChanged: subscription('agents'),
      listWorkspaces: async () => [],
      getSessionAgentSwitchIntent: async () => null,
      setModel: async (...args: unknown[]) => {
        calls.push(args);
        return { deferred: true };
      },
      switchSessionAgent: async (...args: unknown[]) => {
        calls.push(args);
        return { deferred: true, switched: false };
      },
      onProvidersChanged: subscription('providers'),
      onDesktopCommandTriggered: subscription('desktopCommand'),
      onSessionCredentialSwitchApplied: subscription('credentialApplied'),
      onSessionCredentialSwitchFailed: subscription('credentialFailed'),
      onPiPackagesChanged: subscription('piPackages'),
    },
  },
  render: (ctx) => {
    setProviderModelThinking('pi', provider.id, 'fixture-a', true);
    if (typeof ctx.data.thinking === 'boolean')
      setProviderModelThinking('pi', provider.id, 'fixture-b', ctx.data.thinking);
    commitProvidersSnapshot(beginProvidersRefresh(), snapshot);
    commitLocalCapabilitiesSnapshot(beginLocalCapabilitiesRefresh(), [
      ['pi', capabilities],
      ['codex', capabilities],
      ['claude-code', capabilities],
    ]);
    return (
      <div className="flex h-screen items-end bg-content-area p-6">
        <ChatInput
          attachmentState={attachmentState}
          onSend={() => false}
          sessionId="thinking-session"
          runtimeAgentKind="pi"
          vendorKey="pi"
          sessionOrcaRole={null}
          initialModel="fixture-a"
          initialEffort="high"
          initialProviderId={provider.id}
          initialPermissionMode="ask"
        />
      </div>
    );
  },
});
