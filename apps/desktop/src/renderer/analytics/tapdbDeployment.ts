import type { CindyRegion } from '@cindy/maker-shared/brand-identity';

// OLUME 长期禁用 TapDB，项目配置保留空值；即便补齐，也不能绕过产品禁用条件。
export const TAPDB_PROJECT_BY_REGION: Readonly<Record<CindyRegion, { appId: string; serverUrl: string }>> = Object.freeze({
  cn: { appId: '', serverUrl: '' },
  global: { appId: '', serverUrl: '' },
  dev: { appId: '', serverUrl: '' },
});
