import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { supportsCindyVersion } from '../../../packages/plugin-protocol/src/manifest';
import { PluginMarketApi } from '../../../apps/desktop/src/main/plugin-market/api';
import { OLUME_PLUGIN_HOST_COMPATIBILITY_VERSION, olumePluginHostFeatures } from '../../../apps/desktop/src/main/plugin-market/hostCompatibility';

vi.mock('../../../apps/desktop/src/main/logger.js', () => ({
  createLogger: () => ({ info() {}, warn() {}, error() {} }),
}));
vi.mock('../../../apps/desktop/src/main/serverApiClient.js', () => ({ serverApiFetch: vi.fn() }));
vi.mock('../../../apps/desktop/src/main/clientEndpointsService.js', () => ({
  getClientEndpoint: () => 'https://plugins.example.test',
}));

it.each([
  { electron: '42.11.12', node: '24.19.0', features: undefined },
  { electron: '43.9.2', node: '24.23.0', features: 'legacy-desktop-plugins-v1' },
])('清单门槛相同，市场列表、详情和下载按桌面内置 Node $node 声明能力', async versions => {
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../ghost.json', import.meta.url)), 'utf8'));
  expect(manifest.minCindyVersion).toBe('0.0.55');
  expect(supportsCindyVersion('0.0.55', manifest.minCindyVersion)).toBe(true);
  expect(supportsCindyVersion('0.0.54', manifest.minCindyVersion)).toBe(false);
  const fetcher = vi.fn().mockResolvedValueOnce({ schemaVersion: 2, plugins: [], nextCursor: null })
    .mockRejectedValue(new Error('fixture end'));
  const api = new PluginMarketApi(fetcher, undefined, () => olumePluginHostFeatures(versions));
  await api.listAll();
  const id = `c${'a'.repeat(24)}`;
  await expect(api.detail(id)).rejects.toThrow('fixture end');
  await expect(api.download(id, 'release-fixture')).rejects.toThrow('fixture end');
  for (const [, options] of fetcher.mock.calls) {
    expect(options.headers['x-olume-version']).toBe(OLUME_PLUGIN_HOST_COMPATIBILITY_VERSION);
    expect(options.headers['x-olume-host-features']).toBe(versions.features);
    // 云市场 catalog 与 download 使用同一协议包的此函数决定是否交付。
    expect(supportsCindyVersion(options.headers['x-olume-version'], manifest.minCindyVersion)).toBe(true);
    expect(supportsCindyVersion(options.headers['x-olume-version'], '99.0.0')).toBe(false);
  }
  expect(fetcher).toHaveBeenCalledTimes(3);
});
