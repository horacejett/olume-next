import { describe, expect, it, vi } from 'vitest';
import { resolveResilientEndpointManifest, parseTrustedEndpointSnapshot } from '../clientEndpoints';

describe('OLUME 部署前启动边界', () => {
  it.each(['cn', 'global'] as const)('Given %s 随包配置，When 无 CDN，Then 无网络和旧缓存访问', async region => {
    const fetchText = vi.fn();
    const readCache = vi.fn();
    const writeCache = vi.fn();
    const result = await resolveResilientEndpointManifest({ region, sourceUrl: '', fetchText, readCache, writeCache });
    expect(result).toMatchObject({ ok: true, source: 'bundled', parsed: { region, endpoints: { authApiBaseUrl: '', cdnBaseUrl: '' } } });
    expect(fetchText).not.toHaveBeenCalled();
    expect(readCache).not.toHaveBeenCalled();
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('旧品牌和另一区域的账户地址不能通过缓存恢复', () => {
    for (const url of ['https://auth.cindy.app', 'https://auth.cindy.com.cn', 'https://auth.olume.ai', 'https://olume.cn.evil.example']) {
      expect(parseTrustedEndpointSnapshot(JSON.stringify({ schemaVersion: 1, region: 'cn', authApiBaseUrl: url }), 'cn')).toBeNull();
    }
  });
});
