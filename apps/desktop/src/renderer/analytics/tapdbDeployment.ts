import type { CindyRegion } from '@cindy/maker-shared/brand-identity';

// OLUME 尚未配置统计服务，不初始化 SDK，也不沿用上游项目标识。
export const TAPDB_PROJECT_BY_REGION: Readonly<Record<CindyRegion, { appId: string; serverUrl: string }>> = Object.freeze({
  cn: { appId: '', serverUrl: '' },
  global: { appId: '', serverUrl: '' },
  dev: { appId: '', serverUrl: '' },
});
