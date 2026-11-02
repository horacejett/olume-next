import { createHash } from 'node:crypto';
import providers from '../../packages/model-providers/catalog/providers.json' with { type: 'json' };
import registry from '../../packages/model-providers/catalog/model-registry.json' with { type: 'json' };
import { parseCatalog } from '../../packages/model-providers/src/catalog.ts';
import { projectRegistryV5 } from '../../packages/model-providers/src/modelInterfaceContract.ts';
import type { ModelRegistry } from '../../packages/model-providers/src/modelAccessBean.ts';
import legacy from './legacy-v4.json' with { type: 'json' };

/** 固定公开源码数据；绝不读取账户模型清单、环境变量或网关凭据。 */
export const PUBLIC_CATALOG = { ...providers, modelRegistry: registry };

export interface CatalogRepresentation {
  body: string;
  etag: string;
  bytes: number;
}

function representation(value: unknown): CatalogRepresentation {
  const body = JSON.stringify(value);
  return { body, bytes: Buffer.byteLength(body), etag: `"${createHash('sha256').update(body).digest('hex')}"` };
}

function withoutLocalRuntimes(value: ModelRegistry): ModelRegistry {
  if (!value.localModels) return value;
  return { ...value, localModels: { ...value.localModels,
    models: value.localModels.models.map(({ llamacpp: _llamacpp, ...model }) => model),
  } };
}

/** 启动时一次验证并序列化；失败阻止发布，不在请求中偷偷换成 bundled 成功响应。 */
export function prepareCatalogs(input: unknown = PUBLIC_CATALOG): ReadonlyMap<string, CatalogRepresentation> {
  const full = parseCatalog(structuredClone(input));
  if (full.modelRegistry?.schemaVersion !== 6) throw new Error('公共目录正本必须是 Registry V6');
  const variants = new Map<string, CatalogRepresentation>();
  for (const version of [5, 6] as const) {
    const projected = version === 5 ? projectRegistryV5(full.modelRegistry) : full.modelRegistry;
    for (const localRuntimes of [false, true]) {
      const catalog = { ...full, modelRegistry: localRuntimes ? projected : withoutLocalRuntimes(projected) };
      parseCatalog(structuredClone(catalog));
      variants.set(`${version}:${localRuntimes}`, representation(catalog));
    }
  }
  // 仅校验副本；冻结响应保留历史原始数据，避免新代码的预设扩展抬高或改变旧快照。
  parseCatalog(structuredClone(legacy));
  variants.set('legacy', representation(legacy));
  return variants;
}
