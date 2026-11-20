import { mountPage, ctx } from '../../ui-page/harness';
import { ConnectProviderCard } from '../../../src/renderer/components/onboarding/ConnectProviderCard';
import { MyDevicesPanel } from '../../../src/renderer/components/settings/MyDevicesPanel';
import { RetiredFeatureDetail } from '../../../src/renderer/features/plugin/RetiredFeatureDetail';
import { OlumeMark } from '../../../src/renderer/components/icons/OlumeMark';
import { ProviderLogoMark } from '../../../src/renderer/components/icons/ProviderLogoMark';
import { ModelIconMark } from '../../../src/renderer/components/new-chat/ModelSelector';
import type { DeviceLinkSettings } from '../../../src/renderer/hooks/useDeviceLinkSettings';
import { AgentActionRow } from '../../../src/renderer/components/chat/AgentActionRow';
import { makerChatStore } from '../../../src/renderer/lib/makerChatStore';
import type { InstalledGhost } from '../../../src/shared/ghost';

const forbidden = async (): Promise<never> => { throw new Error('品牌预览禁止写入或联网'); };
const settings: DeviceLinkSettings = {
  enabled: true, linkStatus: 'online', connectionIssue: null, standby: false,
  devices: [
    { deviceId: 'self', name: 'Cindy — 用户设备名', platform: 'darwin', appVersion: '0.0.15', isSelf: true },
    { deviceId: 'remote', name: 'Remote computer', platform: 'win32', appVersion: '0.1.115', isSelf: false },
  ].map(device => ({ ...device, online: true, busy: false, lastSeenAt: null, remoteControlEnabled: true, controlEnabled: true })),
  controlledBy: [], revokedControllers: [], disabledControlDeviceIds: [], listError: null, refreshing: false,
  refresh: forbidden, setEnabled: forbidden, rename: forbidden, remove: forbidden,
  disconnectAll: forbidden, revoke: forbidden, restore: forbidden, setDeviceControlEnabled: forbidden,
};
const retired = {
  manifest: { id: 'ios-simulator', name: 'iOS Simulator' }, enabled: false,
  retirement: { id: 'embedded-ios-simulator', eligible: true, unread: true },
} as InstalledGhost;

// 已存工具记录沿生产投影与真实聊天动作组件渲染，执行身份不在展示适配中重写。
const persistedToolNames = [
  'mcp:cindy_scheduler:list_tools',
  'dynamic:cindy:ask_user_question',
  'cindy_mcp_list_tools',
];
const storedActions = makerChatStore.__mapServerMessagesForTest(
  persistedToolNames.map((toolName, index) => ({
    id: `stored-tool-${index}`, clientId: `stored-tool-${index}`,
    sessionId: 'brand-regression-fixture', rowid: index + 1,
    role: 'tool_use' as const,
    content: { toolName, input: {}, toolUseId: `raw-tool-${index}` },
    toolUseId: `raw-tool-${index}`, agentMeta: null,
    createdAt: new Date(1000 + index).toISOString(),
  })),
);

function StoredToolActions() {
  ctx.data.persistedToolNames = [...persistedToolNames];
  ctx.data.projectedToolNames = storedActions.map(message => message.toolName);
  return (
    <section className="flex flex-col gap-5" data-stored-tool-actions>
      <h1>OLUME 工具调用记录</h1>
      {storedActions.map(message => (
        <AgentActionRow key={message.clientId} message={message} toolResult="{}" />
      ))}
    </section>
  );
}

function ModelMarks() {
  return (
    <section className="flex flex-col gap-6">
      <h1>OLUME 模型服务图标</h1>
      <div className="flex items-center gap-6">
        {[14, 18, 24].map(size => <OlumeMark key={size} size={size} />)}
        <ProviderLogoMark providerId="xd" size={16} />
        <ModelIconMark icon="cindy" providerId="xd" />
        <ModelIconMark icon="cindy" providerId="xd" dense />
      </div>
      <div className="flex items-center gap-6">
        <ProviderLogoMark providerId="anthropic" size={18} />
        <ProviderLogoMark providerId="openai" size={18} />
        <ProviderLogoMark providerId="deepseek" size={18} />
      </div>
    </section>
  );
}

mountPage({ route: '/settings', render: (ctx) => (
  <main className="h-screen overflow-auto bg-[var(--surface)] p-6 text-[var(--text-primary)]">
    {ctx.case === 'stored-tools' ? <StoredToolActions /> : ctx.case === 'marks' ? <ModelMarks /> : ctx.case === 'devices' ? <MyDevicesPanel s={settings} /> : ctx.case === 'retired' ? (
      <RetiredFeatureDetail ghost={retired} busy={false} onBack={forbidden} onReplace={forbidden} onDismiss={forbidden} onUninstall={forbidden} />
    ) : <ConnectProviderCard dismissible={false} />}
  </main>
) });
