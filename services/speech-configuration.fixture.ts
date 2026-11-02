/** 只供合成测试：所有密钥、账户和供应商地址都是占位值。 */
export function syntheticSpeechConfiguration(publicBaseUrl = 'https://voice.example.test', region: 'cn' | 'global' = 'cn') {
  return {
    schemaVersion: 1, enabled: true, publicBaseUrl, region, usagePolicy: 'limited-pilot',
    allowedMembershipIds: ['synthetic-member'],
    asr: { 'litellm-qwen3-asr-flash-realtime': {
      url: 'wss://asr.example.test/realtime', headers: { Authorization: 'Bearer SYNTHETIC_ASR_SECRET' },
    } },
    refiner: { url: 'https://asr.example.test/chat', headers: { Authorization: 'Bearer SYNTHETIC_REFINER_SECRET' }, model: 'synthetic-refiner' },
    limits: { maxSessions: 50, maxSessionsPerAccount: 10, sessionsPerMinute: 20,
      ticketTtlMs: 10000, sessionTtlMs: 60000, maxAudioBytes: 1048576, maxFrameBytes: 65536,
      maxBufferedBytes: 65536, maxRefinesPerSession: 10, maxRefinerBytes: 65536,
      gatewayTimeoutMs: 1000, authCheckMs: 20 },
  };
}
