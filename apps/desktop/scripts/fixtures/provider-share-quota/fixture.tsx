import { BUNDLED_CATALOG } from '@cindy/model-providers';
import { UnifiedModelRail } from '../../../src/renderer/components/new-chat/UnifiedModelRail';
import { OwnRemoteProviderDetail } from '../../../src/renderer/components/settings/OwnRemoteProviders';
import { mountPage, subscription } from '../../ui-page/harness';

const provider = {
  ...BUNDLED_CATALOG.providers.find(item => item.id === 'anthropic')!,
  connected: true,
  auth: { method: 'oauth' as const, native: 'claude' as const },
  models: { 'claude-code': Array.from({ length: 25 }, (_, index) => ({ id: `fixture-${index}`, name: `Model ${index + 1}` })) },
};
const received = [{
  shareId: 'fixture-share', memberId: 'fixture-member', providerId: 'anthropic', providerLabel: 'Anthropic',
  hostDeviceId: 'fixture-host', deviceName: 'Example computer', status: 'active', hostOnline: true, hostCapable: true,
  owner: { displayName: 'Alex', avatarUrl: null, region: 'global' },
}];
mountPage({
  host: ctx => {
    const available = ctx.case !== 'unavailable';
    Object.assign(window, { providerQuotaFixture: { received, usage: available ? {
      fiveHour: { utilization: 37, resetsAt: null },
      sevenDay: { utilization: 79, resetsAt: null }, updatedAt: Date.now(),
    } : null } });
    return { providerShare: {
      command: async (command: { action: string; includeUsage?: boolean }) => {
        if (command.action !== 'insights' || command.includeUsage !== false) throw new Error('预览只允许额度查询');
        return { version: 1, capabilities: { quota: available, usage: false },
          status: { quota: available ? 'ready' : 'disabled', usage: 'not-requested' }, usage: null,
          quota: available ? { group: false, partial: false, accounts: [{ state: 'ready', updatedAt: Date.now(), balance: null,
            windows: [{ kind: 'week', label: null, remainingPercent: 21, resetsAt: null, windowMinutes: null }] }] } : null };
      },
      onReceivedChanged: subscription('quota-received'),
    } };
  },
  render: () => <main className="flex h-screen min-h-0 gap-4 p-4">
    <UnifiedModelRail items={[{ kind: 'remote-provider', deviceId: 'share:fixture-share', providerId: 'anthropic' }]}
      active={{ kind: 'all' }} providers={[]} providerLabel={id => id} providerUsage={{ deviceId: null }} onSelect={() => {}}
      remoteSources={{ localProviders: [], localProviderLabel: id => id, providersOf: () => [provider], labelOf: () => 'Anthropic · Alex' }} />
    <div className="flex min-h-0 min-w-0 flex-1 flex-col"><OwnRemoteProviderDetail entry={{ key: 'fixture-host:anthropic',
      deviceId: 'fixture-host', deviceName: 'Studio', provider }} /></div>
  </main>,
});
