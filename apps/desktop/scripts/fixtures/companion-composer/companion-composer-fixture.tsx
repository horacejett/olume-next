import { useState } from 'react';
import { mountPage, subscription } from '../../ui-page/harness';
import { useAttachments } from '../../../src/renderer/hooks/useAttachments';
import { ChatInput } from '../../../src/renderer/components/new-chat/ChatInput';
import { getDefaultVoiceInputSettings } from '../../../src/shared/voiceInputData';

if (!crypto.randomUUID) {
  let sequence = 0;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
}

function Fixture() {
  const attachmentState = useAttachments('fixture-companion');
  const [sent, setSent] = useState('');
  return (
    <main className="flex h-screen flex-col justify-center gap-6 bg-[var(--surface-base)] p-6 text-[var(--text-primary)]">
      <div className="text-16 font-medium">OLUME</div>
      <div data-fixture-composer>
        <ChatInput
          sessionId="fixture-companion"
          initialWorkingDir="/fixture"
          runtimeAgentKind="codex"
          vendorKey="codex"
          deviceLinkDeviceId={null}
          initialModel="fixture-chat"
          initialProviderId="openai"
          attachmentState={attachmentState}
          hideRuntimeControls
          showFolderPicker={false}
          disableAutofocus
          onSend={async (text) => {
            setSent(text);
            return true;
          }}
        />
      </div>
      <output data-ui-page-control data-testid="sent" hidden>{sent}</output>
    </main>
  );
}

void mountPage({
  route: '/bots/fixture',
  host: {
    maker: {
      getGoalStatus: async () => null,
      onGoalStatusChanged: subscription('goal-status'),
      onDesktopCommandTriggered: subscription('desktop-command'),
      onSessionCredentialSwitchApplied: subscription('credential-applied'),
      onSessionCredentialSwitchFailed: subscription('credential-failed'),
      onPiPackagesChanged: subscription('pi-packages'),
      listAgentSkills: async () => ({ success: true, skills: [] }),
      getSessionAgentSwitchIntent: async () => null,
    },
    voiceInput: {
      getDataSnapshot: () => ({
        settings: { ...getDefaultVoiceInputSettings('darwin'), playInteractionSound: false },
      }),
      onDataChanged: subscription('voice-data'),
      getMicrophonePermissionCached: () => ({ ok: true, status: 'granted' }),
      onGlobalShortcutTrigger: subscription('voice-shortcut'),
    },
    deviceLink: { onRemotePush: subscription('remote-push') },
    ghosts: { listSync: () => ({ ghosts: [] }), onChanged: subscription('ghosts') },
  },
  render: () => <Fixture />,
});
