import { ctx, forbid, mountPage, subscription } from '../../ui-page/harness';
import { VoiceInputSection } from '../../../src/renderer/components/settings/VoiceInputSection';
import { getDefaultVoiceInputSettings } from '../../../src/shared/voiceInputData';
import type { VoiceInputCustomAsrConfig } from '../../../src/shared/voiceInputCustomAsr';

// 设置页加载即枚举麦克风。测试中只提供空设备表。
Object.defineProperty(navigator, 'mediaDevices', {
  value: { enumerateDevices: async () => [], getUserMedia: forbid('getUserMedia') },
});

const permissions = { microphone: { status: 'granted', ok: true } };
const provider = {
  id: 'studio', name: 'Studio', baseUrl: 'https://studio.example.test/v1',
  authMethod: 'apiKey', supported: true, credentialConfigured: true,
};
const standalone = ctx.case === 'default';
const missing = ctx.case === 'missing';
let customAsr: VoiceInputCustomAsrConfig = standalone
  ? { protocol: 'openai-realtime', websocketUrl: 'wss://voice.example.test/realtime', model: 'sample' }
  : { protocol: 'openai-http-batch', websocketUrl: '', model: 'sample', providerId: missing ? 'removed' : provider.id };
let saved = false;
function getModelSelection() {
  return {
    selection: { serviceMode: 'byok', asrProvider: 'custom-realtime-asr', customAsr },
    asrProfiles: [{ id: 'custom-realtime-asr', mode: 'realtime-websocket', auth: 'api-key', model: 'sample' }],
    customAsrReusableProviders: [provider],
    customAsrApiKeyConfigured: standalone && saved,
  };
}

void mountPage({
  route: '/settings?tab=voice-input',
  host: {
    platform: 'win32',
    voiceInput: {
      getDataSnapshot: () => ({ settings: getDefaultVoiceInputSettings('win32') }),
      getHistory: () => [],
      getSystemPermissionsCached: () => permissions,
      getSystemPermissions: async () => permissions,
      getReadinessCached: () => null,
      setGlobalShortcut: async () => ({ ok: true }),
      onDataChanged: subscription('voice-input'),
      getModelSelection: async () => getModelSelection(),
      setModelSelection: async (patch: { customAsr: VoiceInputCustomAsrConfig; customAsrApiKey?: string }) => {
        const next = patch.customAsr;
        if (next.protocol !== 'openai-http-batch' || next.model !== 'whisper-1') throw new Error('协议或模型错误');
        if (standalone) {
          if (next.providerId || next.websocketUrl !== 'https://voice.example.test/v1' || patch.customAsrApiKey !== 'sample') {
            throw new Error('未保存独立转写设置');
          }
        } else if (next.providerId !== provider.id || next.websocketUrl || 'customAsrApiKey' in patch) {
          throw new Error('复用连接不能同时保存独立密钥或地址');
        }
        customAsr = next;
        saved = true;
        document.body.dataset.asrSaved = 'yes';
        return getModelSelection();
      },
      testConnection: async () => {
        if (!saved) throw new Error('保存后才能测试新配置');
        return { ok: true };
      },
      start: forbid('voiceInput.start'),
    },
  },
  render: () => (
    <main className="h-screen overflow-auto p-4" data-ui-page-subject>
      <VoiceInputSection />
    </main>
  ),
});
