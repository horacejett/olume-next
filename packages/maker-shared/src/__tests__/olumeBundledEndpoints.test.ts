import { describe, expect, it, vi } from 'vitest';
import { resolveResilientEndpointManifest, parseTrustedEndpointSnapshot } from '../clientEndpoints';

describe('OLUME 自有服务随包启动边界', () => {
  it.each(['cn', 'global'] as const)('Given %s 随包配置，When 无 CDN，Then 无网络和旧缓存访问', async region => {
    const fetchText = vi.fn();
    const readCache = vi.fn();
    const writeCache = vi.fn();
    const result = await resolveResilientEndpointManifest({ region, sourceUrl: '', fetchText, readCache, writeCache });
    const baseUrl = region === 'cn' ? 'https://c.olume.cn' : '';
    expect(result).toMatchObject({ ok: true, source: 'bundled', parsed: { region, endpoints: {
      authApiBaseUrl: baseUrl, chatApiBaseUrl: baseUrl, deviceLinkApiBaseUrl: baseUrl,
      ossApiBaseUrl: baseUrl, modelCatalogApiBaseUrl: baseUrl, pluginApiBaseUrl: baseUrl,
      modelAccessApiBaseUrl: baseUrl, cindySkillHubApiBaseUrl: baseUrl, skillhubApiBaseUrl: '',
      cdnBaseUrl: '', voiceApiBaseUrl: '', mobileUpdateBaseUrl: '',
    } } });
    expect(fetchText).not.toHaveBeenCalled();
    expect(readCache).not.toHaveBeenCalled();
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('同域账户中继与伙伴走 443，Global 不借用 CN 账户信任', () => {
    const manifest = { schemaVersion: 1, region: 'cn', authApiBaseUrl: 'https://c.olume.cn',
      chatApiBaseUrl: 'https://c.olume.cn', deviceLinkApiBaseUrl: 'https://c.olume.cn' };
    expect(parseTrustedEndpointSnapshot(JSON.stringify(manifest), 'cn')).not.toBeNull();
    expect(parseTrustedEndpointSnapshot(JSON.stringify({ ...manifest, region: 'global' }), 'global')).toBeNull();
    for (const chatApiBaseUrl of ['https://c.olume.cn.evil.example', 'https://chat.cindy.app']) {
      expect(parseTrustedEndpointSnapshot(JSON.stringify({ ...manifest, chatApiBaseUrl }), 'cn')).toBeNull();
    }
  });

  it('公共目录仍校验HTTPS、无凭据与区域归属，旧清单缺省兼容', () => {
    const manifest = { schemaVersion: 1, region: 'cn' };
    expect(parseTrustedEndpointSnapshot(JSON.stringify(manifest), 'cn')?.endpoints.modelCatalogApiBaseUrl).toBe('');
    for (const modelCatalogApiBaseUrl of ['http://c.olume.cn', 'https://a:b@c.olume.cn', 'https://c.olume.cn.evil.example', 'https://catalog.cindy.app', 'https://catalog.olume.ai']) {
      expect(parseTrustedEndpointSnapshot(JSON.stringify({ ...manifest, modelCatalogApiBaseUrl }), 'cn')).toBeNull();
    }
  });

  it('旧品牌和另一区域的账户地址不能通过缓存恢复', () => {
    for (const url of ['https://auth.cindy.app', 'https://auth.cindy.com.cn', 'https://auth.olume.ai', 'https://olume.cn.evil.example']) {
      expect(parseTrustedEndpointSnapshot(JSON.stringify({ schemaVersion: 1, region: 'cn', authApiBaseUrl: url }), 'cn')).toBeNull();
    }
  });
});
