import {
  findBaseModel,
  parseModelRegistry,
  resolveModelMetadata,
  type ListModelsResponseV5,
} from "@cindy/model-providers";
import registryFile from "../../../packages/model-providers/catalog/model-registry.json" with { type: "json" };
import providerFile from "../../../packages/model-providers/catalog/provider-models.json" with { type: "json" };

interface GatewayModel {
  id: string;
  supported_endpoint_types?: string[] | null;
}

interface TextModelMetadata {
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
}

const registryResult = parseModelRegistry(registryFile);
if (!registryResult.ok) throw new Error("内置模型元数据无效");
const registry = registryResult.value;
const officialRouteIds = new Set(registry.models.flatMap((model) =>
  model.routes.filter(({ providerId }) => providerId === "xd").map(({ modelId }) => modelId)));

const providerMetadata = new Map<string, TextModelMetadata>();
for (const models of Object.values(providerFile.providers)) {
  for (const model of models) {
    if (!model.modalities?.output.includes("text") || model.contextWindow <= 0 || model.maxOutput <= 0) continue;
    const previous = providerMetadata.get(model.id);
    providerMetadata.set(model.id, {
      name: previous?.name ?? model.name,
      contextWindow: Math.min(previous?.contextWindow ?? model.contextWindow, model.contextWindow),
      maxOutputTokens: Math.min(previous?.maxOutputTokens ?? model.maxOutput, model.maxOutput),
    });
  }
}

function resolveTextMetadata(id: string): TextModelMetadata | undefined {
  const base = findBaseModel(registry, id);
  const metadata = base || officialRouteIds.has(id) ? resolveModelMetadata(registry, "xd", id) : undefined;
  if (metadata?.modalities && !metadata.modalities.output.includes("text")) return;
  if (metadata?.mode && metadata.mode !== "chat") return;
  const provider = providerMetadata.get(id);
  const name = metadata?.name ?? provider?.name;
  const contextWindow = metadata?.contextWindow ?? provider?.contextWindow;
  const maxOutputTokens = metadata?.maxOutputTokens ?? provider?.maxOutputTokens;
  if (name && contextWindow && maxOutputTokens) return { name, contextWindow, maxOutputTokens };
}

/** 以每次网关返回的授权为准，既有人工配置只补覆盖项。媒体能力与未知协议不按聊天发布。 */
export function projectGatewayModels(
  entitled: readonly GatewayModel[],
  catalog: ListModelsResponseV5 | undefined,
): ListModelsResponseV5 {
  const allowed = new Map(entitled.map((model) => [model.id, model]));
  const models = catalog?.models.filter((override) => allowed.delete(override.id)) ?? [];
  for (const model of allowed.values()) {
    if (!model.supported_endpoint_types?.includes("openai")) continue;
    const metadata = resolveTextMetadata(model.id);
    if (!metadata) continue;
    // 统一转接层的预算保守取值，避免把原厂上限当成当前通道的保证。
    models.push({
      id: model.id, name: metadata.name, availability: "available", agents: ["pi"],
      contextWindow: Math.min(32768, metadata.contextWindow),
      maxOutputTokens: Math.min(4096, metadata.maxOutputTokens),
      perAgent: { pi: { wireProtocol: "openai-completions" } },
    });
  }
  return { schemaVersion: 5, accountTier: catalog?.accountTier ?? "not_applicable", models };
}
