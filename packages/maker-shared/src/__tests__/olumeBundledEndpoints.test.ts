import { describe, expect, it, vi } from 'vitest';
import { resolveResilientEndpointManifest, parseTrustedEndpointSnapshot } from '../clientEndpoints';

describe('OLUME 临时演示启动边界', () => {
  it.each(['cn', 'global'] as const)('Given %s 随包配置，When 无 CDN，Then 无网络和旧缓存访问', async region => {
    const fetchText = vi.fn();
    const readCache = vi.fn();
    const writeCache = vi.fn();
    const result = await resolveResilientEndpointManifest({ region, sourceUrl: '', fetchText, readCache, writeCache });
    expect(result).toMatchObject({ ok: true, source: 'bundled', parsed: { region, endpoints: { authApiBaseUrl: `https://auth.cindy.${region === 'cn' ? 'com.cn' : 'app'}`, cdnBaseUrl: '', mobileUpdateBaseUrl: '', heartbeatUrl: '', githubApiBaseUrl: '', slackHookWsUrl: '' } } });
    expect(fetchText).not.toHaveBeenCalled();
    expect(readCache).not.toHaveBeenCalled();
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('自有云和另一区域的账户地址不能混入演示缓存', () => {
    for (const url of ['https://auth.cindy.app', 'https://auth.olume.cn', 'https://auth.olume.ai', 'https://olume.cn.evil.example']) {
      expect(parseTrustedEndpointSnapshot(JSON.stringify({ schemaVersion: 1, region: 'cn', authApiBaseUrl: url }), 'cn')).toBeNull();
    }
  });
});
