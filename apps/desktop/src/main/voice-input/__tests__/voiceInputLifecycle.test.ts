import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceInputCustomAsrConfig } from '../../../shared/voiceInputCustomAsr.js';

// 移植 makecindy/cindy@ac1bb38cef #24816（Apache-2.0）。仅测 provider 无法发现已注册 IPC
// 在开始录音后更换网关或并发换钥时误用旧授权。unit 层只替换窗口、凭据和出站传输等外部边界。
interface VoiceWindowEvent {
  sender: {
    id: number;
    isDestroyed: () => boolean;
    send: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
  };
}

type IpcHandler = (event: VoiceWindowEvent, payload?: unknown) => Promise<unknown>;
type AudioListener = (event: VoiceWindowEvent, payload: { pcm16k: ArrayBuffer }) => void;

const m = vi.hoisted(() => ({
  owner: 'owner-a',
  cloud: true,
  routeDisabled: false,
  configDir: '',
  providerUrl: 'https://relay.example.invalid/v1',
  outboundFetch: vi.fn(),
  gatewayUrl: 'https://example.invalid',
  gatewayKey: null as string | null,
  standaloneKey: null as string | null,
  providerKey: null as string | null,
  selectCustomAsr: false,
  customAsr: undefined as VoiceInputCustomAsrConfig | undefined,
  handlers: new Map<string, IpcHandler>(),
  listeners: new Map<string, AudioListener>(),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true, once: vi.fn(), on: vi.fn(),
    getPreferredSystemLanguages: () => ['en'], getLocale: () => 'en', getSystemLocale: () => 'en',
  },
  ipcMain: {
    handle: (name: string, fn: IpcHandler) => m.handlers.set(name, fn),
    on: (name: string, fn: AudioListener) => m.listeners.set(name, fn),
  },
  shell: {},
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));
vi.mock('../../voice-conversation/index.js', () => ({ registerVoiceConversationIpc: vi.fn() }));
vi.mock('../../voice-conversation/lease.js', () => ({ hasVoiceConversationLease: () => false }));
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (file: string) => {
    if (!m.configDir) throw new Error('未指定隔离的语音测试目录');
    return join(m.configDir, m.owner, file);
  },
  activeOwnerScopeKey: () => m.owner,
  getActiveAppSession: () => ({ dataOwnerId: m.owner }),
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../utility-model/resolveAuxiliaryModelChain.js', () => ({
  getEffectiveAuxiliaryModelChainSnapshot: () => 'chain',
  getEffectiveAuxiliaryModelChain: () => ({ refs: [], source: 'default' }),
}));
vi.mock('../../utility-model/oneShotCandidates.js', () => ({
  isProviderModelRouteDisabled: (id: string, model: string) =>
    m.routeDisabled && id === 'configured-relay' && model === 'whisper-1',
  isUtilityRouteDisabled: () => false,
  isUtilityRoutePaymentRequired: () => false,
  requestUtilityText: vi.fn(),
}));
vi.mock('../../maker-host/index.js', () => ({ getMaker: vi.fn() }));
vi.mock('../../maker-host/auth-adapters.js', () => ({ desktopCodexAuthAdapter: {}, readOwnerScopedXdGatewayKey: () => m.gatewayKey }));
vi.mock('../../maker-host/runtime-configs.js', () => ({ claudeUpstreamEndpoint: () => m.gatewayUrl }));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseCindyAccountServices: m.cloud }) }));
vi.mock('../../secrets/providerSecretStore.js', () => ({
  getProviderSecretStore: () => ({
    set: (name: string, value: string) => {
      if (name !== 'voice-asr') return false;
      m.standaloneKey = value;
      return true;
    },
    remove: (name: string) => {
      if (name === 'voice-asr') m.standaloneKey = null;
      return { success: name === 'voice-asr' };
    },
    get: (name: string) => name === 'voice-asr' ? m.standaloneKey : null,
    has: (name: string) => name === 'voice-asr' && !!m.standaloneKey,
  }),
  readCustomProviderKey: (id: string, agent: string) => id === 'configured-relay' && agent === 'codex' ? m.providerKey : null,
}));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: m.outboundFetch }));
vi.mock('../../maker-host/active-catalog.js', () => ({
  getActiveCatalog: () => ({
    providers: [{
      id: 'configured-relay',
      name: 'Local relay',
      source: 'user',
      auth: { method: 'apiKey' },
      routing: {
        codex: {
          upstream: m.providerUrl,
          wireProtocol: 'openai-responses',
          authStrategy: 'api-key-header',
        },
      },
    }],
  }),
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: vi.fn() }));
vi.mock('../../model-access/gatewayKeyRejection.js', () => ({ reportCindyGatewayKeyRejected: vi.fn() }));
vi.mock('../CindyVoiceSessionClient.js', () => ({
  CINDY_MANAGED_REFINER_PROVIDER: 'auto',
  isCindyVoiceServiceReady: () => true,
}));
vi.mock(import('../VoiceInputModelSelection.js'), async importOriginal => {
  const original = await importOriginal();
  return {
    ...original,
    getVoiceInputModelSelectionConfigPath: () => m.configDir ? original.getVoiceInputModelSelectionConfigPath() : 'in-memory',
    getVoiceInputModelSelection: () => m.configDir ? original.getVoiceInputModelSelection() : ({
      ...original.resolveVoiceInputModelSelectionValues({}, {}).values,
      asrProvider: m.selectCustomAsr ? 'custom-realtime-asr' : 'litellm-volcengine-sauc-asr',
      configPath: 'in-memory',
      serviceMode: 'cindy',
      customAsr: m.customAsr,
    }),
    voiceInputAsrChainForServiceMode: selection => m.configDir
      ? original.voiceInputAsrChainForServiceMode(selection)
      : m.selectCustomAsr ? ['custom-realtime-asr', 'litellm-batch'] : ['litellm-volcengine-sauc-asr'],
  };
});
vi.mock('../VoiceInputDataStore.js', () => ({
  registerVoiceInputDataStoreIpc: vi.fn(),
  voiceInputDataStore: { getSettings: () => ({ speakerFilterEnabled: false, dictionaryEntries: [] }) },
}));
vi.mock('../speaker/index.js', () => ({
  registerVoiceSpeakerFilterIpc: vi.fn(),
  getSpeakerFilterService: () => ({ createGate: () => undefined }),
}));
vi.mock('../SystemAudioMuteGuard.js', () => ({
  systemAudioMuteGuard: { restore: vi.fn(), restoreAll: vi.fn() },
}));
vi.mock('../global.js', () => ({
  isGlobalVoiceInputOverlaySender: () => false,
  registerActiveInlineVoiceInputWebContents: vi.fn(),
  unregisterActiveInlineVoiceInputWebContents: vi.fn(),
  refreshVoiceInputInputMonitoringPermissionSnapshot: async () => ({ ok: true }),
}));
vi.mock('../CodexResponsesTextModelClient.js', () => ({ CodexResponsesTextModelClient: class {} }));
vi.mock('../ElevenLabsScribeProvider.js', () => ({ ElevenLabsScribeProvider: class {} }));
vi.mock('../DictionaryLearningTextModelClient.js', () => ({ DictionaryLearningTextModelClient: class {} }));
vi.mock('../LiteLlmTextModelClient.js', () => ({ LiteLlmTextModelClient: class {} }));
vi.mock('../RealtimeAsrWebSocketProvider.js', () => ({
  RealtimeAsrWebSocketProvider: class {},
  invalidatePrewarmedRealtimeAsrWebSocketSession: vi.fn(),
}));
vi.mock('../VolcengineSaucAsrProvider.js', () => ({ VolcengineSaucAsrProvider: class {} }));

import { registerVoiceInputIpc, transcribeVoiceInputAudioFile } from '../index.js';

let nextId = 100;
const windows: VoiceWindowEvent[] = [];
function windowEvent(): VoiceWindowEvent {
  const sender = { id: nextId++, isDestroyed: () => false, send: vi.fn(), once: vi.fn() };
  const event = { sender };
  windows.push(event);
  return event;
}
const invoke = (name: string, event: VoiceWindowEvent, payload?: unknown) =>
  m.handlers.get('voice-input:' + name)!(event, payload);
const start = (event: VoiceWindowEvent) => invoke('start', event, { refinementEnabled: false });

beforeAll(() => registerVoiceInputIpc());
beforeEach(() => {
  vi.useFakeTimers();
  m.owner = 'owner-a';
  m.cloud = true;
  m.routeDisabled = false;
  m.providerUrl = 'https://relay.example.invalid/v1';
  m.customAsr = undefined;
  m.selectCustomAsr = false;
  m.gatewayUrl = 'https://example.invalid';
  m.gatewayKey = null;
  m.standaloneKey = null;
  m.outboundFetch.mockReset();
  m.providerKey = null;
});
afterEach(async () => {
  for (const event of windows.splice(0)) await invoke('cancel', event);
  if (m.configDir) {
    rmSync(m.configDir, { recursive: true, force: true });
    m.configDir = '';
  }
  if (vi.isFakeTimers()) vi.clearAllTimers();
  vi.useRealTimers();
});

describe('registered main dictation lifecycle (#24816)', () => {
  it.each([
    'https://gateway.example.invalid',
    'https://gateway.example.invalid/',
    'https://gateway.example.invalid/v1',
    'https://gateway.example.invalid/v1/audio/transcriptions/',
    'https://GATEWAY.example.invalid:443/v1/audio/transcriptions',
  ])('blocks standalone HTTP ASR at the current gateway (%s)', async (websocketUrl) => {
    const event = windowEvent();
    m.cloud = false;
    m.selectCustomAsr = true;
    m.customAsr = { protocol: 'openai-http-batch', websocketUrl, model: 'whisper-1' };
    m.standaloneKey = 'standalone-test-key';
    m.gatewayKey = 'gateway-test-key';
    m.outboundFetch.mockImplementation(async () => Response.json({ text: 'spoken' }));

    await expect(invoke('test-connection', event)).resolves.toMatchObject({ ok: true });
    expect(m.outboundFetch).toHaveBeenCalledExactlyOnceWith(
      'https://gateway.example.invalid/v1/audio/transcriptions',
      expect.objectContaining({ headers: { Authorization: 'Bearer standalone-test-key' }, redirect: 'error' }),
      expect.any(Function),
    );
    m.outboundFetch.mockClear();

    m.gatewayUrl = 'https://gateway.example.invalid/';
    const connection = await invoke('test-connection', event);
    const dictation = await start(event);
    expect(connection).toMatchObject({ ok: false });
    expect(dictation).toMatchObject({ ok: false, error: expect.stringContaining('gateway') });
    expect(m.outboundFetch).not.toHaveBeenCalled();
  });

  it('checks the live gateway again before uploading a recording', async () => {
    const event = windowEvent();
    m.cloud = false;
    m.selectCustomAsr = true;
    m.customAsr = {
      protocol: 'openai-http-batch',
      websocketUrl: 'https://relay.example.invalid/v1',
      model: 'whisper-1',
    };
    m.standaloneKey = 'standalone-test-key';
    m.outboundFetch.mockImplementation(async () => Response.json({ text: 'spoken' }));

    await expect(start(event)).resolves.toMatchObject({ ok: true });
    m.listeners.get('voice-input:audio')!(event, { pcm16k: new ArrayBuffer(320) });
    m.gatewayUrl = 'https://relay.example.invalid/';
    await invoke('stop', event);
    expect(m.outboundFetch).not.toHaveBeenCalled();
    expect(event.sender.send).toHaveBeenCalledWith('voice-input:event', expect.objectContaining({
      type: 'error', message: expect.stringContaining('gateway'),
    }));
  });

  it('uses the gateway credential for built-in HTTP transcription', async () => {
    m.gatewayKey = 'gateway-test-key';
    m.standaloneKey = 'standalone-test-key';
    m.outboundFetch.mockImplementation(async () => Response.json({ text: 'spoken' }));

    await expect(transcribeVoiceInputAudioFile({ bytes: Buffer.from([1, 2]) }))
      .resolves.toMatchObject({ text: 'spoken', provider: 'litellm-batch' });
    expect(m.outboundFetch).toHaveBeenCalledExactlyOnceWith(
      'https://example.invalid/v1/audio/transcriptions',
      expect.objectContaining({ headers: { Authorization: 'Bearer gateway-test-key' } }),
    );
  });

  it('does not share a successful connection probe after the model provider key changes', async () => {
    const event = windowEvent();
    m.cloud = false;
    m.selectCustomAsr = true;
    m.customAsr = {
      protocol: 'openai-http-batch',
      websocketUrl: '',
      model: 'whisper-1',
      providerId: 'configured-relay',
    };
    m.providerKey = 'valid-test-key';
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fetchMock = m.outboundFetch.mockImplementation(async (_url: string, options: RequestInit) => {
      if (new Headers(options.headers).get('Authorization') === 'Bearer valid-test-key') {
        started.resolve();
        await release.promise;
        return Response.json({ text: 'test' });
      }
      return new Response(null, { status: 401 });
    });
    const first = invoke('test-connection', event);
    try {
      await Promise.race([
        started.promise,
        first.then(() => { throw new Error('Connection test ended before the configured credential was sent'); }),
      ]);
      const sameCredential = invoke('test-connection', event);
      m.providerKey = 'invalid-test-key';
      const newCredential = invoke('test-connection', event);
      release.resolve();
      await expect(first).resolves.toMatchObject({ ok: true });
      await expect(sameCredential).resolves.toMatchObject({ ok: true });
      await expect(newCredential).resolves.toMatchObject({ ok: false, reason: 'service-error' });
      expect(fetchMock).toHaveBeenCalledOnce();
      await expect(invoke('test-connection', event)).resolves.toMatchObject({
        ok: false,
        reason: 'authentication-failed',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      release.resolve();
      await first;
      fetchMock.mockReset();
    }
  });

  it('does not store an invalid request header in place of a working transcription key', async () => {
    m.configDir = mkdtempSync(join(tmpdir(), 'olume-asr-'));
    m.standaloneKey = 'test-valid';
    await expect(invoke('model-selection:set', windowEvent(), {
      customAsr: { protocol: 'openai-http-batch', websocketUrl: 'https://asr.example.test', model: 'test' },
      customAsrApiKey: 'test-invalid\nkey',
    })).rejects.toThrow('customAsrApiKey');
    expect(m.standaloneKey).toBe('test-valid');
    expect(m.outboundFetch).not.toHaveBeenCalled();
  });

  it('rejects a standalone key update while using a model provider', async () => {
    m.customAsr = {
      protocol: 'openai-http-batch',
      websocketUrl: '',
      model: 'whisper-1',
      providerId: 'configured-relay',
    };
    await expect(invoke('model-selection:set', windowEvent(), { customAsrApiKey: 'test-key' }))
      .rejects.toThrow('customAsrApiKey must not be saved when reusing a configured model provider');
  });
});

describe('custom HTTP dictation dispatch', () => {
  beforeEach(() => {
    m.cloud = false;
    m.selectCustomAsr = true;
    m.customAsr = {
      protocol: 'openai-http-batch',
      websocketUrl: '',
      model: 'whisper-1',
      providerId: 'configured-relay',
    };
    m.providerKey = 'provider-test-key';
  });

  it('refuses both a probe and a recording when the reused provider model is disabled', async () => {
    const event = windowEvent();
    m.routeDisabled = true;
    await expect(invoke('test-connection', event)).resolves.toMatchObject({ ok: false });
    await expect(invoke('get-readiness', event)).resolves.toMatchObject({
      ok: false, failureReason: 'custom-asr-provider-unavailable',
    });
    await expect(start(event)).resolves.toMatchObject({ ok: false });
    expect(m.outboundFetch).not.toHaveBeenCalled();
  });

  // 模拟出站代理解析期间的变更。仅在录音前检查会把已录音频发给失效的旧连接。
  it.each([
    ['owner', () => { m.owner = 'owner-b'; }],
    ['provider credential', () => { m.providerKey = null; }],
    ['provider model availability', () => { m.routeDisabled = true; }],
    ['gateway', () => { m.gatewayUrl = 'https://relay.example.invalid/'; }],
    ['service mode', () => { m.cloud = true; }],
    ['selected ASR provider', () => { m.selectCustomAsr = false; }],
  ] as const)('does not send buffered audio if %s changes during proxy resolution', async (_field, change) => {
    const event = windowEvent();
    const sent = vi.fn();
    m.outboundFetch.mockImplementation(async (_url: string, _options: RequestInit, beforeDispatch: () => void) => {
      await Promise.resolve();
      change();
      beforeDispatch();
      sent();
      return Response.json({ text: 'spoken' });
    });

    await expect(start(event)).resolves.toMatchObject({ ok: true });
    m.listeners.get('voice-input:audio')!(event, { pcm16k: new ArrayBuffer(320) });
    await invoke('stop', event);
    expect(m.outboundFetch).toHaveBeenCalledExactlyOnceWith(
      'https://relay.example.invalid/v1/audio/transcriptions',
      expect.objectContaining({ headers: { Authorization: 'Bearer provider-test-key' } }),
      expect.any(Function),
    );
    expect(sent).not.toHaveBeenCalled();
    expect(event.sender.send).toHaveBeenCalledWith('voice-input:event', expect.objectContaining({ type: 'error' }));
  });
});

// 只用回环地址、合成 PCM 与测试内存中的密钥。配置经真实设置 IPC 写入隔离目录。
describe('custom HTTP dictation over loopback', () => {
  it.each(['standalone', 'provider'] as const)('saves, probes, cancels and transcribes via %s', async source => {
    vi.useRealTimers();
    m.configDir = mkdtempSync(join(tmpdir(), 'olume-asr-'));
    m.cloud = false;
    m.gatewayKey = 'test-builtin';
    m.providerKey = 'test-provider';
    const event = windowEvent();
    const requests: Array<{
      path: string | undefined;
      auth: string | undefined;
      form: FormData;
    }> = [];
    const server = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const form = await new Response(Buffer.concat(chunks), {
          headers: { 'Content-Type': request.headers['content-type'] ?? '' },
        }).formData();
        requests.push({ path: request.url, auth: request.headers.authorization, form });
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ text: '本机转写成功' }));
      })().catch(() => response.writeHead(400).end());
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('未分配测试端口');
      const origin = `http://127.0.0.1:${address.port}`;
      const { outboundFetch } = await vi.importActual<typeof import('../../maker-host/outbound-fetch.js')>(
        '../../maker-host/outbound-fetch.js',
      );
      m.outboundFetch.mockImplementation((url: string, options: RequestInit, guard: () => void) => {
        if (new URL(url).origin !== origin) throw new Error('禁止访问本机测试服务以外的地址');
        return outboundFetch(url, options, guard);
      });
      const reused = source === 'provider';
      m.providerUrl = origin + '/v1';
      const customAsr = {
        protocol: 'openai-http-batch', model: 'synthetic-asr',
        ...(reused ? { providerId: 'configured-relay', websocketUrl: '' } : { websocketUrl: origin }),
      };
      const saved = await invoke('model-selection:set', event, {
        serviceMode: 'byok', asrProvider: 'custom-realtime-asr', customAsr,
        ...(!reused && { customAsrApiKey: 'test-standalone' }),
      });
      expect(saved).toMatchObject({ readiness: { ok: true }, customAsrApiKeyConfigured: !reused });
      const raw = readFileSync(join(m.configDir, m.owner, 'voice-input-models.json'), 'utf8');
      expect(JSON.parse(raw)).toMatchObject({ customAsr });
      expect(raw + JSON.stringify(saved)).not.toMatch(/test-(standalone|provider|builtin)/);
      const restored = await invoke('model-selection:reload', event);
      expect(restored).toMatchObject({ selection: { customAsr }, readiness: { ok: true } });
      expect(requests).toHaveLength(0);
      await expect(invoke('test-connection', event)).resolves.toMatchObject({ ok: true });
      expect(requests).toHaveLength(1);

      const pcm = Int16Array.from({ length: 3_200 }, (_, i) => Math.round(4000 * Math.sin(i * Math.PI / 20)));
      for (const action of ['cancel', 'stop']) {
        await expect(start(event)).resolves.toMatchObject({ ok: true });
        m.listeners.get('voice-input:audio')!(event, { pcm16k: pcm.slice().buffer });
        expect(requests).toHaveLength(1);
        await expect(invoke(action, event)).resolves.toMatchObject({ ok: true });
      }
      expect(event.sender.send).toHaveBeenCalledWith('voice-input:event', expect.objectContaining({
        type: 'submitted', text: '本机转写成功',
      }));
      expect(requests).toHaveLength(2);
      for (const [index, { path, auth, form }] of requests.entries()) {
        expect(path).toBe('/v1/audio/transcriptions');
        expect(auth).toBe(reused ? 'Bearer test-provider' : 'Bearer test-standalone');
        expect(form.get('model')).toBe(customAsr.model);
        const file = form.get('file');
        if (!file || typeof file === 'string') throw new Error('缺少 WAV 文件');
        expect(file.name).toBe(index === 0 ? 'probe.wav' : 'dictation.wav');
        const bytes = Buffer.from(await file.arrayBuffer());
        expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
        expect(bytes.readUInt32LE(24)).toBe(16000);
        expect(bytes.subarray(44).equals(index === 0 ? Buffer.alloc(16000) : Buffer.from(pcm.buffer))).toBe(true);
      }
      if (!reused) {
        await expect(invoke('model-selection:set', event, {
          customAsr: { ...customAsr, websocketUrl: 'https://elsewhere.invalid' },
        })).rejects.toThrow('origin changes');
        const providerConfig = { ...customAsr, providerId: 'configured-relay', websocketUrl: '' };
        await invoke('model-selection:set', event, { customAsr: providerConfig });
        await expect(invoke('model-selection:set', event, { customAsr })).rejects.toThrow('origin changes');
        await invoke('model-selection:set', event, { customAsr, customAsrApiKey: null });
        await expect(invoke('test-connection', event)).resolves.toMatchObject({ ok: false, reason: 'credentials-missing' });
        expect(requests).toHaveLength(2);
      }
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
