import type { BotModelRoute } from '../../shared/botModelChain.js';
import { modelRouteLocationKey } from '@cindy/maker-shared/model-route';
import { expandMergedSources, modelGroupCandidateEffort, type ModelGroupCandidate, type ModelGroupRoute, type ModelGroupsConfig } from '../../shared/modelGroups.js';
import { modelGroupRouteFor } from '../../shared/modelGroupRouteFor.js';

type BotCandidate = ModelGroupCandidate & { agentKind: 'cc' | 'codex' | 'pi' };

const harnessOf = (kind: BotCandidate['agentKind']): BotModelRoute['harness'] => (kind === 'cc' ? 'claude' : kind);

const runtimeKey = (route: BotModelRoute) =>
  `${route.harness}\u0000${route.providerId ?? ''}\u0000${route.model}${modelRouteLocationKey(route.agentDeviceId)}`;

export function modelGroupCandidateRoute(
  candidate: Pick<BotCandidate, 'agentKind' | 'providerId' | 'model' | 'agentDeviceId'>,
  groupId: string,
  effort: string | undefined,
): BotModelRoute {
  return {
    harness: harnessOf(candidate.agentKind),
    model: candidate.model,
    providerId: candidate.providerId,
    effort: effort ?? '',
    fastMode: false,
    ...(candidate.agentDeviceId ? { agentDeviceId: candidate.agentDeviceId } : {}),
    modelGroup: groupId,
  };
}

const members = (route: ModelGroupRoute | undefined, groupId: string) =>
  (route?.candidates ?? []).filter((candidate): candidate is BotCandidate =>
    !candidate.off && candidate.agentKind !== 'acp' && !candidate.accountId)
    // 已核对目录但模型没有推理档位时，保留空值，避免备用模型重新继承组的默认档位。
    .map(candidate => modelGroupCandidateRoute(candidate, groupId,
      route && candidate.effort !== '' ? modelGroupCandidateEffort(route, candidate) ?? undefined : undefined));

function reachableGroupIds(start: readonly string[], config: ModelGroupsConfig): string[] {
  const ids: string[] = [];
  const queue = [...start];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (ids.includes(id)) continue;
    ids.push(id);
    for (const item of config.routes.find((route) => route.id === id)?.exceptions ?? []) {
      if (item.use !== 'vision') queue.push(item.use.routeId);
    }
  }
  return ids;
}

/** 首选分时组，再按原有顺序展开可达备用组。候选检查与实际重试必须使用同一顺序。 */
export function botModelGroupRoutes(groupId: string, active: ModelGroupRoute, config: ModelGroupsConfig) {
  const routes = [active];
  for (const id of reachableGroupIds([groupId], config)) {
    if (id === active.id) continue;
    const other = config.routes.find(route => route.id === id);
    if (other) routes.push(expandMergedSources(other, config));
  }
  return routes;
}

export function expandBotModelGroups(chain: readonly BotModelRoute[], config: ModelGroupsConfig, now: number): BotModelRoute[] {
  const seen = new Set<string>();
  const out: BotModelRoute[] = [];
  const push = (route: BotModelRoute) => {
    const key = runtimeKey(route);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(route);
  };
  for (const entry of chain) {
    const { modelGroup, ...plain } = entry;
    const target = modelGroup ? modelGroupRouteFor(config, { type: 'route', id: modelGroup }, now) : null;
    if (!modelGroup || !target || target.outcome === 'missing') {
      push(plain);
      continue;
    }
    const segment = [
      ...botModelGroupRoutes(modelGroup, target.route, config).flatMap(route => members(route, modelGroup)),
      { ...plain, modelGroup },
    ];
    for (const route of segment) push(route);
  }
  return out;
}

export function botModelGroupsSignature(chain: readonly BotModelRoute[], config: ModelGroupsConfig): string | undefined {
  const start = chain.flatMap((route) => (route.modelGroup ? [route.modelGroup] : []));
  if (start.length === 0) return undefined;
  return JSON.stringify(reachableGroupIds(start, config).sort()
    .map((id) => {
      const route = config.routes.find((item) => item.id === id);
      return route ? expandMergedSources(route, config) : { id, missing: true };
    }));
}
