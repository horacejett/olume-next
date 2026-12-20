/**
 * 仓内清单正本 config/endpoint.json(cn)与 config/endpoint.global.json(global)
 * 的 CI 守门测试。
 *
 * 发布方式是人肉上传各自 region 的 hotfix CDN(`<base>/endpoint.json`,暂无发布
 * 脚本),这条测试是上传前的唯一自动防线:改 CDN 前必须先改仓内正本并让本测试
 * 通过。客户端仍会在清单原文无法解析时阻断,所以这里保证正本永远能被客户端
 * parser 接受;region 不适用的 endpoint 字段允许缺失或留空。区域身份和两区清单
 * 地址由客户端构建配置提供，不写进远端清单。
 *
 * 构建期自举 CDN 基址直接读取同一份清单的 cdnBaseUrl，不再维护第二份镜像。
 * 清单即业务端点唯一事实源:parser 会把缺失/空白 endpoint 归一为空串。
 *
 * `_` 前缀键约定为正本内注释(JSON 无注释语法;客户端 parser 按未知字段忽略),
 * 未知字段检查对其豁免。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  CLIENT_ENDPOINT_KEYS,
  CLIENT_ENDPOINT_REVIEW_KEY,
  CLIENT_ENDPOINTS_SCHEMA_VERSION,
  parseClientEndpointManifest,
} from '../clientEndpoints';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe.each(['cn', 'global'] as const)('OLUME 随包端点 %s', region => {
  const file = region === 'cn' ? 'endpoint.json' : 'endpoint.global.json';
  const rawText = fs.readFileSync(path.join(REPO_ROOT, 'config', file), 'utf8');
  const manifest = JSON.parse(rawText) as Record<string, unknown>;

  it('通过共享解析器并保留显式区域', () => {
    expect(parseClientEndpointManifest(rawText)).toMatchObject({ ok: true, region });
    expect(manifest.schemaVersion).toBe(CLIENT_ENDPOINTS_SCHEMA_VERSION);
  });

  it('尚未部署的服务不伪造地址、不回连上游', () => {
    expect(manifest.endpointDiscovery).toBe('bundled');
    expect(manifest.websiteUrl).toBe(region === 'cn' ? 'https://olume.cn' : 'https://olume.ai');
    for (const key of CLIENT_ENDPOINT_KEYS) {
      if (key === 'websiteUrl') continue;
      const deployedCn = ['authApiBaseUrl', 'chatApiBaseUrl', 'deviceLinkApiBaseUrl', 'ossApiBaseUrl',
        'modelCatalogApiBaseUrl', 'modelAccessApiBaseUrl', 'cindySkillHubApiBaseUrl', 'pluginApiBaseUrl'];
      expect(manifest[key], key).toBe(region === 'cn' && deployedCn.includes(key) ? 'https://c.olume.cn' : '');
    }
  });

  it('只允许契约和显式自举字段，防止拼写被静默忽略', () => {
    const allowed = new Set<string>([...CLIENT_ENDPOINT_KEYS, CLIENT_ENDPOINT_REVIEW_KEY, 'schemaVersion', 'region', 'endpointDiscovery']);
    expect(Object.keys(manifest).filter(key => !key.startsWith('_') && !allowed.has(key))).toEqual([]);
  });
});
