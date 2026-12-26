import { AppFrame, mountPage, subscription } from '../../ui-page/harness';
import { RelayServicePanel, useSelfHostedRelayState } from '../../../src/renderer/components/settings/RelayServicePanel';
import { RemoteControlSection } from '../../../src/renderer/components/settings/RemoteControlSection';
import { SettingsSearchNavigationContext } from '../../../src/renderer/components/settings/SettingsSearchNavigation';
import remoteSettings from '../../../src/renderer/components/settings/RemoteControlSection.settings-search';
import type { SelfHostedRelayCommand, SelfHostedRelayState } from '../../../src/shared/selfHostedRelay';

function Panel() {
  const controller = useSelfHostedRelayState(true);
  return <AppFrame header={false}><main className="mx-auto w-full max-w-3xl p-6"><RelayServicePanel controller={controller} /></main></AppFrame>;
}

void mountPage({
  route: '/settings',
  host: (ctx) => {
    const state: SelfHostedRelayState = {
      available: true, mode: 'official', relay: null, issue: null,
      host: { enabled: false, running: false, error: null, port: 47820, listenAll: false,
        externalUrl: null, suggestedUrls: ['http://192.0.2.8:47820'] },
      deployment: null, deployJob: null, bundledRelayVersion: '0.3.0',
      joinLink: null, pendingRequests: [], join: { status: 'idle' },
    };
    const exportCommands: SelfHostedRelayCommand[] = [];
    if (ctx.case === 'export' || ctx.case === 'incomplete') {
      ctx.data.exportCommands = exportCommands;
      state.deployment = {
        relayId: String(ctx.data.relayId), sshHostId: 'test-server', name: 'Office',
        address: 'relay.example.org', baseUrl: 'https://relay.example.org',
        relayVersion: ctx.case === 'export' ? '0.3.0' : '', deployedAt: '2026-12-26',
        active: false, upgradeAvailable: false,
      };
    }
    if (ctx.case === 'owner') {
      state.mode = 'self-hosted';
      state.relay = { name: '研发办公室', baseUrl: 'http://192.0.2.8:47820', role: 'owner', origin: 'host' };
      state.host.enabled = true;
      state.host.running = true;
      state.host.externalUrl = state.relay.baseUrl;
      state.pendingRequests = [{ requestId: 'request-a', deviceName: '测试手机', platform: 'ios',
        verifyCode: '123456', replacesExisting: false, verified: true }];
    }
    if (ctx.case === 'failed') state.deployJob = { action: 'deploy', step: 'certificate', status: 'failed', error: 'CERTIFICATE_FAILED' };
    return {
      remoteSsh: { list: async () => ({ hosts: [] }), onStatusChanged: subscription('ssh') },
      selfHostedRelay: {
        onChanged: subscription('relay'),
        command: async (command: SelfHostedRelayCommand) => {
          if (command.type === 'export-agent-net-bootstrap') {
            exportCommands.push(command);
            return { state: structuredClone(state), error: 'BOOTSTRAP_SAVE_FAILED' };
          }
          if (command.type === 'enable-host') {
            state.mode = 'self-hosted';
            state.relay = { name: '本机', baseUrl: `http://127.0.0.1:${command.port}`, role: 'owner', origin: 'host' };
            Object.assign(state.host, command, { enabled: true, running: true });
          } else if (command.type === 'join') {
            state.join = { status: 'waiting', relayName: '办公室中转', verifyCode: '654321' };
          } else if (command.type === 'cancel-join') state.join = { status: 'idle' };
          else if (command.type === 'decide') state.pendingRequests = [];
          else if (command.type !== 'state') throw new Error(`预览不执行真实中转操作：${command.type}`);
          return { state: structuredClone(state) };
        },
      },
    };
  },
  render: (ctx) => ctx.case.startsWith('settings') ? (
    <AppFrame header={false}><main className="mx-auto w-full max-w-3xl p-6">
      <SettingsSearchNavigationContext.Provider value={{
        entry: ctx.case === 'settings-search' ? remoteSettings.entries.find(entry => entry.id === 'remoteControl.relay')! : null,
        activation: 1,
      }}><RemoteControlSection /></SettingsSearchNavigationContext.Provider>
    </main></AppFrame>
  ) : <Panel />,
});
