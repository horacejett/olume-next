// 从上游复用工作目录恢复所需的来源校验，保留当前会话的模型分组入口。
import { modelGroupSourceKey, type ModelGroupRoute, type ModelGroupSelection, type ModelGroupsConfig } from '../../../shared/modelGroups';

function sameModelsOnlyKeys(config: ModelGroupsConfig): Set<string> {
  return new Set((config.sourceRoutes ?? []).flatMap((route) => route.sources
    .filter((source) => source.sameModelsOnly).map((source) => `${route.id}\u0000${modelGroupSourceKey(source)}`)));
}

function sourceRouteMatchesMember(
  route: ModelGroupRoute,
  listedAlone: ReadonlySet<string>,
  current: { providerId?: string | null; model: string; agentDeviceId?: string | null; agentKind?: 'acp' },
): boolean {
  if (!route.parent || route.hidden || !current.providerId) return false;
  return route.candidates.some((candidate) =>
    !candidate.off
    && (!current.agentKind || candidate.agentKind === current.agentKind)
    && (candidate.agentDeviceId ?? null) === (current.agentDeviceId ?? null)
    && candidate.providerId === current.providerId
    && candidate.model === current.model
    && !listedAlone.has(`${route.parent!.id}\u0000${modelGroupSourceKey(candidate)}`));
}

export function attachedSourceRouteForPluginEngine(
  config: ModelGroupsConfig,
  selection: ModelGroupSelection | null | undefined,
  engine: { providerId: string; modelId: string; deviceId?: string | null },
): ModelGroupSelection | null {
  if (!selection || selection.deviceId) return null;
  const route = config.routes.find((item) => item.id === selection.id);
  if (!route) return null;
  return sourceRouteMatchesMember(route, sameModelsOnlyKeys(config), {
    agentKind: 'acp',
    providerId: engine.providerId,
    model: engine.modelId,
    agentDeviceId: engine.deviceId ?? null,
  })
    ? selection
    : null;
}
