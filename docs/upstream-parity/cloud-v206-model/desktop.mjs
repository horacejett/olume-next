// 在指定桌面提交的副本中打包，使用真实目录、账号可见性、选择器和按模型选路。
import {
  buildRegistry,
  chatEligibleSourcesForModel,
  loadCatalogWithSource,
  resolveRoute,
} from "@cindy/model-providers";
import {
  getActiveCatalog,
  setActiveCatalog,
  setDiscoveredCodexModels,
  setXdGatewayModels,
} from "./apps/desktop/src/main/maker-host/active-catalog.js";
import {
  mapCodexAppServerModelsToCatalog,
  mapCodexModelsToCatalog,
} from "./apps/desktop/src/main/maker-host/codex-model-discovery.js";
import { filterProviderCatalogForAccount } from "./apps/desktop/src/main/maker-host/provider-access-policy.js";
import {
  providerRoutingForModel,
  buildRouteDecision,
} from "./apps/desktop/src/main/maker-host/provider-route.js";
import { deriveAvailableModels } from "./apps/desktop/src/main/maker-host/catalog-to-descriptors.js";
import { listCodexModels } from "./packages/maker-core/src/agents/codex/app-server/list-models.js";
import {
  parseModelsSyncPayload,
  buildModelsSyncRequest,
} from "./apps/desktop/src/main/model-access/modelsSyncRefresh.js";

export { buildModelsSyncRequest };
export async function refresh(baseUrl, cache) {
  const load = await loadCatalogWithSource(
    { baseUrl },
    {
      async fetchText(url, timeoutMs) {
        if (new URL(url).origin !== baseUrl) throw Error("禁止访问非回环目录");
        const r = await fetch(url, { signal: AbortSignal.timeout(Math.ceil(timeoutMs)), redirect: "error" });
        if (!r.ok) throw Error("目录刷新失败 " + r.status);
        return r.text();
      },
      async readCache(key) {
        return cache.get(key) ?? null;
      },
      async writeCache(key, body) {
        cache.set(key, body);
      },
    },
  );
  setActiveCatalog(load.catalog, load);
  return { source: load.source, revision: load.catalog.modelRegistry?.updatedAt };
}
export function localCache(slugs) {
  setDiscoveredCodexModels(
    mapCodexModelsToCatalog({
      models: slugs.map((slug) => ({ slug, visibility: "list", supported_in_api: true })),
    }),
    { source: "cache" },
  );
}
export async function liveList(readPage) {
  const models = await listCodexModels(readPage);
  setDiscoveredCodexModels(mapCodexAppServerModelsToCatalog(models), { source: "list" });
}
export function official(body) {
  const result = parseModelsSyncPayload(body);
  if (!result.ok) throw Error(result.error);
  setXdGatewayModels(result.models, { authoritative: true });
}
export function inspect(providerId, agent, modelId, canUseCindyGateway = true) {
  const catalog = filterProviderCatalogForAccount(getActiveCatalog(), { canUseCindyGateway });
  const views = buildRegistry(catalog, { openai: true, xd: true });
  const selected = chatEligibleSourcesForModel(views, modelId, agent, { onlyConnected: true }).some(
    (provider) => provider.id === providerId,
  );
  const descriptor = deriveAvailableModels(catalog, agent).some((row) => row.id === modelId);
  const route = resolveRoute(views, providerId, modelId, agent);
  if (!route) return { selected, descriptor };
  const wire = providerRoutingForModel(route.provider, agent, modelId);
  const decision = wire && buildRouteDecision(wire, "inference-token", agent);
  return {
    selected,
    descriptor,
    api: route.model.nativeApi,
    auth: wire?.authStrategy,
    wire: wire?.wireProtocol,
    upstream: decision?.upstreamOverride ?? wire?.upstream,
    gateway: decision?.headerOverride?.authorization === "Bearer inference-token",
  };
}
