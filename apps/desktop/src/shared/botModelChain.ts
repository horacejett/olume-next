import { normalizeModelRoute, modelRouteLocationKey, type ModelRoute } from '@cindy/maker-shared/model-route';

export const BOT_MODEL_CHAIN_MAX = 5;

export type BotHarness = 'claude' | 'codex' | 'pi';

export type BotModelRoute = ModelRoute;

/** Runtime-control uses the same full route identity as the Bot editor. */
export function botModelRouteRuntimeKey(
  route: Pick<BotModelRoute, 'harness' | 'providerId' | 'model' | 'agentDeviceId'>,
): string {
  const agentKind = route.harness === 'claude' ? 'claude-code' : route.harness;
  return `${agentKind}\u0000${route.providerId ?? ''}\u0000${route.model}${modelRouteLocationKey(route.agentDeviceId)}`;
}

export function normalizeBotHarness(value: unknown): BotHarness {
  return value === 'codex' || value === 'pi' || value === 'claude' ? value : 'claude';
}

export const normalizeBotModelRoute = normalizeModelRoute;

/** Optional task-specific route. Absence inherits the live primary route, never a stored copy. */
export function readBotTaskModelOverride(value: unknown): BotModelRoute | null {
  if (value === null || value === undefined) return null;
  const record = value as Partial<BotModelRoute>;
  const route = normalizeBotModelRoute(value);
  if (!route || !['claude', 'codex', 'pi'].includes(String(record.harness))
    || (record.providerId !== null && typeof record.providerId !== 'string')
    || typeof record.effort !== 'string' || (typeof record.fastMode !== 'boolean' && record.fastMode !== 'ultrafast')) {
    throw new Error('Invalid task model route');
  }
  return route;
}

/**
 * Read the ordered route chain while preserving every legacy single-model Bot.
 * Duplicate routes are dropped because retrying the same endpoint cannot recover it.
 */
export function normalizeBotModelChain(
  value: unknown,
  legacy?: Record<string, unknown> | null,
): BotModelRoute[] {
  const candidates = Array.isArray(value)
    ? value.map(normalizeBotModelRoute).filter((item): item is BotModelRoute => item !== null)
    : [];
  if (candidates.length === 0 && legacy) {
    const single = normalizeBotModelRoute(legacy);
    if (single) candidates.push(single);
  }
  return uniqueBotModelRoutes(candidates).slice(0, BOT_MODEL_CHAIN_MAX);
}

function uniqueBotModelRoutes(routes: readonly BotModelRoute[]): BotModelRoute[] {
  const seen = new Set<string>();
  return routes.filter((item) => {
    const key = `${item.harness}\u0000${item.providerId ?? ''}\u0000${item.model}${modelRouteLocationKey(item.agentDeviceId)}\u0000${item.modelGroup ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function primaryBotModelRoute(
  value: unknown,
  legacy?: Record<string, unknown> | null,
): BotModelRoute | null {
  return normalizeBotModelChain(value, legacy)[0] ?? null;
}

/**
 * Where the current route sits in the companion's chain, or -1 when the chain
 * does not contain it (for example a task whose model the user chose).
 */
export function botModelRouteIndex(
  chain: readonly BotModelRoute[],
  current: Pick<BotModelRoute, 'harness' | 'model' | 'providerId' | 'agentDeviceId'>,
): number {
  const exact = chain.findIndex((route) =>
    route.harness === current.harness
    && route.model === current.model
    && route.providerId === current.providerId
    && (route.agentDeviceId ?? null) === (current.agentDeviceId ?? null));
  if (exact >= 0) return exact;
  // A null provider is a single explicit "let the harness resolve it" route,
  // not a wildcard over every source serving the same model. Prefer a real
  // provider match above; only use this legacy/default route when unique.
  const implicitMatches = chain
    .map((route, index) => ({ route, index }))
    .filter(({ route }) =>
      route.harness === current.harness
      && route.model === current.model
      && route.providerId === null
      && (route.agentDeviceId ?? null) === (current.agentDeviceId ?? null));
  if (implicitMatches.length === 1) return implicitMatches[0]!.index;
  const legacyMatches = chain
    .map((route, index) => ({ route, index }))
    .filter(({ route }) => route.harness === current.harness && route.model === current.model
      && (route.agentDeviceId ?? null) === (current.agentDeviceId ?? null));
  if (legacyMatches.length !== 1) return -1;
  const match = legacyMatches[0]!;
  // 模型组会在重试前剔除断开的来源。另一个明确指定的同名来源仍可重试，
  // 只有旧的普通链或尚未确定来源的会话继续按模型名定位。
  return current.providerId && match.route.modelGroup ? -1 : match.index;
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from) }, (_, at) => from + at);

function fallbackOrder(chain: readonly BotModelRoute[], currentIndex: number): number[] {
  const group = currentIndex >= 0 ? chain[currentIndex]!.modelGroup : undefined;
  if (!group) return range(currentIndex + 1, chain.length);
  let start = currentIndex;
  while (start > 0 && chain[start - 1]!.modelGroup === group) start -= 1;
  let end = currentIndex + 1;
  while (end < chain.length && chain[end]!.modelGroup === group) end += 1;
  return [...range(currentIndex + 1, end), ...range(start, currentIndex), ...range(end, chain.length)];
}

export function nextBotModelRoute(
  value: unknown,
  current: Pick<BotModelRoute, 'harness' | 'model' | 'providerId' | 'agentDeviceId'>,
  visitedRoutes: readonly string[] = [],
  isUsable: (route: BotModelRoute) => boolean = () => true,
): BotModelRoute | null {
  const chain = uniqueBotModelRoutes(Array.isArray(value)
    ? value.map(normalizeBotModelRoute).filter((item): item is BotModelRoute => item !== null)
    : []);
  const currentIndex = botModelRouteIndex(chain, current);
  for (const index of fallbackOrder(chain, currentIndex)) {
    const route = chain[index]!;
    if (!isUsable(route)) continue;
    const runtimeKey = botModelRouteRuntimeKey(route);
    if (visitedRoutes.includes(runtimeKey)) continue;
    return route;
  }
  return null;
}

export function selectBotFallbackRoute(
  chain: readonly BotModelRoute[],
  current: Pick<BotModelRoute, 'harness' | 'model' | 'providerId' | 'agentDeviceId'>,
  visited: readonly string[],
  remoteHostId: string | null | undefined,
  readMergedAccount?: (providerId: string) => string | undefined,
  eligibleForSchedule?: (candidate: BotModelRoute) => boolean,
  unavailableDeviceId?: string,
  readOnlyLocal?: boolean,
) {
  const currentIndex = botModelRouteIndex(chain, current);
  if (eligibleForSchedule && currentIndex < 0) return { route: null, routeLocked: undefined };
  const usable = (candidate: BotModelRoute) => {
    if (unavailableDeviceId && candidate.agentDeviceId === unavailableDeviceId) return false;
    if (eligibleForSchedule && !eligibleForSchedule(candidate)) return false;
    if (readOnlyLocal && candidate.agentDeviceId) return false;
    if (remoteHostId) return candidate.harness === current.harness;
    return !!candidate.agentDeviceId || !candidate.providerId
      || !readMergedAccount?.(candidate.providerId);
  };
  const route = nextBotModelRoute(chain, current, visited, usable);
  const routeLocked = !route && !chain.some((candidate, index) => index !== currentIndex && usable(candidate));
  return { route, routeLocked };
}
