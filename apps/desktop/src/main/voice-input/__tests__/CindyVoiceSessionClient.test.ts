import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getClientEndpoint } from '../../clientEndpointsService.js';

const { refresh, serverApiFetch, ServerApiError } = vi.hoisted(() => {
  class TestServerApiError extends Error {
    constructor(
      public readonly code: string,
      public readonly statusCode: number,
      message: string,
    ) {
      super(message);
      this.name = 'ServerApiError';
    }
  }
  return {
    refresh: vi.fn<() => Promise<boolean>>(),
    serverApiFetch: vi.fn(),
    ServerApiError: TestServerApiError,
  };
});

vi.mock('electron', () => ({
  app: { getVersion: vi.fn(() => '1.2.3') },
}));
vi.mock('../../authManager.js', () => ({
  getAccessToken: vi.fn(() => 'stale-token'),
  refresh,
}));
vi.mock('../../clientEndpointsService.js', () => ({
  getClientEndpoint: vi.fn(() => 'https://voice.example.com'),
}));
vi.mock('../../serverApiClient.js', () => ({
  ServerApiError,
  serverApiFetch,
}));
vi.mock('../../appCapabilities.js', () => ({
  getAppCapabilities: () => ({ canUseCindyAccountServices: true }),
  requireAppCapability: vi.fn(),
}));

import { CindyVoiceRunContext, getVoiceApiWebSocketOriginHint } from '../CindyVoiceSessionClient.js';

const SESSION = {
  sessionId: 'session-1',
  ticket: 'ticket-1',
  expiresAt: '2026-07-22T00:00:00.000Z',
  asr: {
    provider: 'qwen-asr-flash-realtime',
    websocketUrl: 'wss://voice.example.com/api/voice/asr',
    protocolProfile: 'qwen-asr-server-vad' as const,
    sampleRate: 16_000,
  },
  refiner: { enabled: true, provider: 'qwen-plus' },
};

describe('CindyVoiceRunContext', () => {
  beforeEach(() => {
    refresh.mockClear();
    serverApiFetch.mockClear();
  });

  it('只从配置的语音服务地址解析 WebSocket 预连接地址', () => {
    vi.mocked(getClientEndpoint).mockReturnValueOnce('').mockReturnValueOnce('https://voice.example.com');
    expect(getVoiceApiWebSocketOriginHint()).toBeUndefined();
    expect(getVoiceApiWebSocketOriginHint()).toBe('wss://voice.example.com/');
    expect(getClientEndpoint).toHaveBeenLastCalledWith('voiceApiBaseUrl');
  });

  it('账户切换时丢弃迟到的票据和润色预算', async () => {
    let active = true;
    const context = new CindyVoiceRunContext('zh-CN', 'auto', () => {
      if (!active) throw new Error('owner changed');
    });
    serverApiFetch.mockImplementationOnce(async () => {
      active = false;
      return SESSION;
    });
    await expect(context.createAsrConnection(SESSION.asr.provider)).rejects.toThrow('owner changed');
    expect(context.refineRequestBudget().sessionKey).toBe('');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('托管语音未配置时不申请票据、不刷新账户', async () => {
    vi.mocked(getClientEndpoint).mockReturnValueOnce('');
    await expect(new CindyVoiceRunContext('zh-CN', 'auto').createAsrConnection('fixture-asr')).rejects.toThrow('unavailable');
    expect(serverApiFetch).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('账户切换后不再轮换旧录音的票据，迟到的 401 也不刷新新账户', async () => {
    let active = true;
    const context = new CindyVoiceRunContext('zh-CN', 'auto', () => {
      if (!active) throw new Error('owner changed');
    });
    serverApiFetch.mockImplementationOnce(async () => {
      active = false;
      throw new ServerApiError('UNAUTHORIZED', 401, 'Unauthorized');
    });
    await expect(context.createAsrConnection(SESSION.asr.provider)).rejects.toThrow('owner changed');
    await expect(context.createAsrConnection(SESSION.asr.provider)).rejects.toThrow('owner changed');
    expect(serverApiFetch).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('旧连接迟到的升级响应不改变新会话的时长和润色预算', async () => {
    const context = new CindyVoiceRunContext('zh-CN', 'auto');
    serverApiFetch.mockResolvedValueOnce(SESSION).mockResolvedValueOnce({
      ...SESSION,
      sessionId: 'session-2',
      maxSessionMs: 60_000,
      refiner: { ...SESSION.refiner, maxRefineRequests: 7 },
    });
    const first = await context.createAsrConnection(SESSION.asr.provider);
    await context.createAsrConnection(SESSION.asr.provider);
    first.onUpgradeResponse?.({
      'x-voice-session-id': 'expired',
      'x-voice-max-session-ms': '4000',
      'x-voice-max-refine-requests': '1',
    });
    expect(context.maxSessionMs()).toBe(60_000);
    expect(context.refineRequestBudget()).toEqual({ sessionKey: 'session-2', limit: 7 });
  });

  it('refreshes once and retries managed session allocation after a plain 401', async () => {
    refresh.mockResolvedValueOnce(true);
    serverApiFetch
      .mockRejectedValueOnce(new ServerApiError('UNAUTHORIZED', 401, 'Unauthorized'))
      .mockResolvedValueOnce(SESSION);
    const context = new CindyVoiceRunContext('zh-CN', 'qwen-plus');

    await expect(context.createAsrConnection('qwen-asr-flash-realtime')).resolves.toEqual(
      expect.objectContaining({
        websocketUrl: SESSION.asr.websocketUrl,
        authorizationToken: SESSION.ticket,
      }),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(serverApiFetch).toHaveBeenCalledTimes(2);
    expect(serverApiFetch.mock.calls[0]).toEqual(serverApiFetch.mock.calls[1]);
  });

  it('reports the refine budget of the latest session, falling back to 2 for servers that omit it', async () => {
    serverApiFetch.mockReset();
    serverApiFetch
      .mockResolvedValueOnce(SESSION)
      .mockResolvedValueOnce({
        ...SESSION,
        sessionId: 'session-2',
        refiner: { enabled: true, provider: 'auto', maxRefineRequests: 8 },
      });
    const context = new CindyVoiceRunContext('zh-CN', 'auto');

    expect(context.refineRequestBudget()).toEqual({ sessionKey: '', limit: 2 });
    await context.createAsrConnection('qwen-asr-flash-realtime');
    expect(context.refineRequestBudget()).toEqual({ sessionKey: 'session-1', limit: 2 });
    await context.createAsrConnection('qwen-asr-flash-realtime');
    expect(context.refineRequestBudget()).toEqual({ sessionKey: 'session-2', limit: 8 });
  });

  it('keeps dictation working on a legacy server that rejects the auto refiner marker', async () => {
    serverApiFetch.mockReset();
    serverApiFetch
      .mockRejectedValueOnce(new ServerApiError('INVALID_PARAMS', 400, '不支持的语音优化 Provider'))
      .mockResolvedValueOnce({ ...SESSION, refiner: { enabled: false } });
    const context = new CindyVoiceRunContext('zh-CN', 'auto');

    await expect(context.createAsrConnection('qwen-asr-flash-realtime')).resolves.toEqual(
      expect.objectContaining({
        websocketUrl: SESSION.asr.websocketUrl,
        authorizationToken: SESSION.ticket,
      }),
    );
    expect(serverApiFetch).toHaveBeenCalledTimes(2);
    const retryBody = (serverApiFetch.mock.calls[1][1] as { body: { refinerProvider?: string } }).body;
    expect(retryBody.refinerProvider).toBeUndefined();
    await expect(context.createRefinerTarget('auto')).rejects.toThrow('does not support managed refinement');
    await expect(
      context.warmRefiner({ system: 's', user: {}, promptCacheKey: 'k' }),
    ).rejects.toThrow('does not support managed refinement');
  });

  it('does not downgrade on a 400 when using a concrete refiner provider', async () => {
    serverApiFetch.mockReset();
    serverApiFetch.mockRejectedValueOnce(new ServerApiError('INVALID_PARAMS', 400, 'bad request'));
    const context = new CindyVoiceRunContext('zh-CN', 'qwen-plus');

    await expect(context.createAsrConnection('qwen-asr-flash-realtime')).rejects.toThrow('bad request');
    expect(serverApiFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps trying managed refinement on later ASR candidates when the retry also fails', async () => {
    serverApiFetch.mockReset();
    serverApiFetch
      .mockRejectedValueOnce(new ServerApiError('INVALID_PARAMS', 400, 'unsupported ASR provider'))
      .mockRejectedValueOnce(new ServerApiError('INVALID_PARAMS', 400, 'unsupported ASR provider'))
      .mockResolvedValueOnce(SESSION);
    const context = new CindyVoiceRunContext('zh-CN', 'auto');

    await expect(context.createAsrConnection('bad-candidate')).rejects.toThrow('unsupported ASR provider');
    await expect(context.createAsrConnection('qwen-asr-flash-realtime')).resolves.toEqual(
      expect.objectContaining({
        websocketUrl: SESSION.asr.websocketUrl,
        authorizationToken: SESSION.ticket,
      }),
    );
    const thirdBody = (serverApiFetch.mock.calls[2][1] as { body: { refinerProvider?: string } }).body;
    expect(thirdBody.refinerProvider).toBe('auto');
  });

  it('does not let a late session allocation overwrite a newer fallback attempt', async () => {
    serverApiFetch.mockReset();
    let resolveFirst!: (session: typeof SESSION) => void;
    const firstResponse = new Promise<typeof SESSION>((resolve) => {
      resolveFirst = resolve;
    });
    serverApiFetch
      .mockReturnValueOnce(firstResponse)
      .mockResolvedValueOnce(SESSION);
    const context = new CindyVoiceRunContext('zh-CN', 'auto');

    const first = context.createAsrConnection('qwen-asr-flash-realtime');
    await Promise.resolve();
    const second = context.createAsrConnection('qwen-asr-flash-realtime');
    await expect(second).resolves.toEqual(
      expect.objectContaining({
        websocketUrl: SESSION.asr.websocketUrl,
        authorizationToken: SESSION.ticket,
      }),
    );
    resolveFirst(SESSION);
    await expect(first).rejects.toThrow('superseded by a newer provider attempt');
  });

  it('tracks optional server-declared supportedContextFields and defaults to false on legacy servers', async () => {
    serverApiFetch.mockReset();
    serverApiFetch
      .mockResolvedValueOnce(SESSION)
      .mockResolvedValueOnce({
        ...SESSION,
        sessionId: 'session-2',
        refiner: {
          enabled: true,
          provider: 'auto',
          supportedContextFields: ['activeApp'],
        },
      });
    const context = new CindyVoiceRunContext('zh-CN', 'auto');

    expect(context.supportsRefinementContextField('activeApp')).toBe(false);
    await context.createAsrConnection('qwen-asr-flash-realtime');
    expect(context.supportsRefinementContextField('activeApp')).toBe(false);

    await context.createAsrConnection('qwen-asr-flash-realtime');
    expect(context.supportsRefinementContextField('activeApp')).toBe(true);
    expect(context.supportsRefinementContextField('unknownField')).toBe(false);
  });

  it('tracks server-reported maxSessionMs and applies single-step WS upgrade response headers', async () => {
    serverApiFetch.mockReset();
    serverApiFetch.mockResolvedValueOnce({
      ...SESSION,
      maxSessionMs: 120_000,
    });
    const context = new CindyVoiceRunContext('zh-CN', 'auto');
    expect(context.maxSessionMs()).toBe(180_000);

    const connection = await context.createAsrConnection('qwen-asr-flash-realtime');
    expect(context.maxSessionMs()).toBe(120_000);
    expect(connection.handshakeMode).toBe('ticket');

    connection.onUpgradeResponse?.({
      'x-voice-session-id': 'upgraded-session-9',
      'x-voice-max-session-ms': '240000',
      'x-voice-max-refine-requests': '10',
    });
    expect(context.maxSessionMs()).toBe(240_000);
    expect(context.refineRequestBudget()).toEqual({
      sessionKey: 'upgraded-session-9',
      limit: 10,
    });
  });
});
