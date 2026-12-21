import {
  findBaseModel,
  parseModelRegistry,
  resolveModelMetadata,
  type ModelCatalogEntryV5,
  type ListModelsResponseV5,
} from "@cindy/model-providers";
import registryFile from "../../../packages/model-providers/catalog/model-registry.json" with { type: "json" };
import providerFile from "../../../packages/model-providers/catalog/provider-models.json" with { type: "json" };

export interface GatewayModel {
  id: string;
  context_window?: number;
  context_length?: number;
  max_output_tokens?: number;
  supported_endpoint_types?: string[] | null;
  capabilities?: string[] | null;
  modalities?: string[] | null;
}

interface TextModelMetadata {
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
}

const registryResult = parseModelRegistry(registryFile);
if (!registryResult.ok) throw new Error("内置模型元数据无效");
const registry = registryResult.value;
// 旧版 model-capabilities.ts 的补全规则只用于已获授权且协议兼容的模型。
const likelyImageModel = /(?:gpt[-_ ]?image|dall[-_ ]?e|imagen|nano[-_ ]?banana|gemini.*image|flux|ideogram|recraft)/i;
const googleNativeImageModel = /(?:gemini.*image|nano[-_ ]?banana)/i;
const nativeGeminiModelId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*$/;
const openAiImageEndpoint = /(?:^|\/)images?[-/](?:generation|generations|edit|edits)$|^openai-images$/i;
const googleEndpoint = /(?:google[-_/ ]?generate[-_/ ]?content|generate[-_/ ]?content|generativelanguage|^(?:google|gemini)$)/i;
const editCapability = /(?:^|\/)images?[-/](?:edit|edits|editing)$/i;

function normalizeLabels(labels: string[] | null | undefined): string[] {
  return labels?.map((label) => label.trim().toLowerCase().replaceAll('_', '-')) ?? [];
}

export function gatewayModelBasename(id: string): string {
  return id.slice(id.lastIndexOf('/') + 1);
}

function explicitImageCapabilities(model: GatewayModel) {
  const endpoints = normalizeLabels(model.supported_endpoint_types);
  const labels = [...normalizeLabels(model.capabilities), ...normalizeLabels(model.modalities)];
  const explicitImages = endpoints.some((item) => openAiImageEndpoint.test(item));
  const declared = endpoints.some((item) => openAiImageEndpoint.test(item) && !editCapability.test(item)) ||
    labels.some((item) => /image.*generation/.test(item));
  return { endpoints, labels, explicitImages, declared };
}

export type GatewayImageModel = ModelCatalogEntryV5 & {
  name: string;
  imageProtocol: 'openai-images' | 'gemini-generate-content';
};

export function projectGatewayImageModels(
  entitled: readonly GatewayModel[],
  catalog?: ListModelsResponseV5,
): GatewayImageModel[] {
  const candidates = new Map<string, GatewayImageModel>();
  const overrides = new Map(catalog?.models.map((model) => [model.id, model]));
  for (const model of entitled) {
    const { endpoints, labels, explicitImages, declared } = explicitImageCapabilities(model);
    const id = model.id;
    const basename = gatewayModelBasename(id);
    if (!basename || id.length > 256 || id.trim() !== id) continue;
    const base = findBaseModel(registry, id);
    const knownText = base?.defaults.mode === 'chat' || base?.defaults.modalities?.output.includes('text');
    const knownImage = base?.defaults.mode === 'image_generation' || (!knownText && likelyImageModel.test(basename));
    const googleRoute = endpoints.some((item) => googleEndpoint.test(item));
    const geminiImageFamily = googleNativeImageModel.test(basename);
    const gemini = googleRoute && !(explicitImages && declared) && !/imagen/i.test(basename) && nativeGeminiModelId.test(id) &&
      (geminiImageFamily || labels.some((item) => /image.*generation/.test(item)));
    if (!gemini) {
      // 通用 openai 标签不足以宣称 Gemini 原生兼容。Imagen predict 保留独立协议边界。
      if (!declared && (!knownImage || explicitImages || geminiImageFamily)) continue;
      if (!explicitImages && (googleRoute || (endpoints.length > 0 && !endpoints.includes('openai')))) continue;
    }
    const editsDeclared = [...endpoints, ...labels].some((item) => editCapability.test(item));
    const canEdit = gemini
      ? geminiImageFamily || editsDeclared || labels.some((item) => item === 'image-input' || item === 'input-image')
      : editsDeclared || /^(?:gpt[-_ ]?image(?:[-_.]|$)|dall[-_ ]?e[-_ ]?2$)/i.test(basename);
    const override = overrides.get(id);
    candidates.set(id, {
      id,
      name: override?.name ?? base?.defaults.name ?? id,
      availability: override?.availability ?? 'available',
      ...(override?.defaultEnabled === undefined ? {} : { defaultEnabled: override.defaultEnabled }),
      agents: [],
      mode: 'image_generation',
      modalities: { input: canEdit ? ['text', 'image'] : ['text'], output: ['image'] },
      imageProtocol: gemini ? 'gemini-generate-content' : 'openai-images',
    });
  }
  // 当前客户端的 Guide 查询键是 basename。歧义时两条都不发布，保证发现即能取到正确合同。
  const counts = new Map<string, number>();
  for (const id of candidates.keys()) {
    const basename = gatewayModelBasename(id);
    counts.set(basename, (counts.get(basename) ?? 0) + 1);
  }
  return [...candidates.values()].filter(({ id }) => counts.get(gatewayModelBasename(id)) === 1);
}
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

// New API 通常只返回 ID 和协议。仅补充官方线路与内置目录不一致或缺失的规格。
// 同一 ID 可切换多条线路，选共同支持的范围。来源见 docs/model-limits-2026-12-21.md。
const deepSeekV4 = { contextWindow: 1_048_576, maxOutputTokens: 393_216 };
const gatewayLimits = new Map<string, Partial<TextModelMetadata>>([
  ["deepseek-v4-flash", deepSeekV4],
  ["deepseek-v4-flash-vision-exp", deepSeekV4],
  ["deepseek-v4-pro", deepSeekV4],
  ["qwen3.7-plus", { contextWindow: 1_000_000, maxOutputTokens: 131_072 }],
  ["qwen3-vl-plus", { name: "Qwen3 VL Plus", contextWindow: 262_144, maxOutputTokens: 32_768 }],
  ["glm-5.2", { contextWindow: 1_048_576 }],
  ["kimi-k2.6", { maxOutputTokens: 16_384 }],
  ["gemini-3.6-flash", { contextWindow: 1_048_576 }],
  ["gemini-3.7-flash", { contextWindow: 1_048_576 }],
]);

function resolveTextMetadata(model: GatewayModel): TextModelMetadata | undefined {
  const { id } = model;
  const base = findBaseModel(registry, id);
  const metadata = base || officialRouteIds.has(id) ? resolveModelMetadata(registry, "xd", id) : undefined;
  if (metadata?.modalities && !metadata.modalities.output.includes("text")) return;
  if (metadata?.mode && metadata.mode !== "chat") return;
  const provider = providerMetadata.get(id);
  const limits = gatewayLimits.get(id);
  const name = metadata?.name ?? provider?.name ?? limits?.name;
  const contextWindow = model.context_window
    ?? limits?.contextWindow ?? metadata?.contextWindow ?? provider?.contextWindow;
  const maxOutputTokens = model.max_output_tokens
    ?? limits?.maxOutputTokens ?? metadata?.maxOutputTokens ?? provider?.maxOutputTokens;
  if (!name || !contextWindow || !maxOutputTokens) return;
  return { name, contextWindow, maxOutputTokens: Math.min(contextWindow, maxOutputTokens) };
}

function smallerLimit(a?: number, b?: number): number | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Math.min(a, b);
}

/** 以每次网关返回的授权为准，既有人工配置只补覆盖项。媒体能力与未知协议不按聊天发布。 */
export function projectGatewayModels(
  entitled: readonly GatewayModel[],
  catalog: ListModelsResponseV5 | undefined,
): ListModelsResponseV5 {
  const allowed = new Map<string, GatewayModel>();
  for (const model of entitled) {
    const previous = allowed.get(model.id);
    allowed.set(model.id, {
      ...model,
      context_window: smallerLimit(previous?.context_window, model.context_window ?? model.context_length),
      max_output_tokens: smallerLimit(previous?.max_output_tokens, model.max_output_tokens),
    });
  }
  const images = projectGatewayImageModels(entitled, catalog);
  const imageIds = new Set(images.map(({ id }) => id));
  const models = catalog?.models.filter((override) => {
    if (override.mode === 'image_generation' || imageIds.has(override.id)) return false;
    return allowed.delete(override.id);
  }) ?? [];
  for (const model of allowed.values()) {
    if (explicitImageCapabilities(model).declared || imageIds.has(model.id)) continue;
    if (!model.supported_endpoint_types?.includes("openai")) continue;
    const metadata = resolveTextMetadata(model);
    if (!metadata) continue;
    models.push({
      id: model.id, ...metadata, availability: "available", agents: ["pi"],
      perAgent: { pi: { wireProtocol: "openai-completions" } },
    });
  }
  // 协议选路留在服务器，V5 媒体消费合同不新增字段。
  return { schemaVersion: 5, accountTier: catalog?.accountTier ?? "not_applicable", models: [
    ...models,
    ...images.map(({ imageProtocol: _protocol, ...model }) => model),
  ] };
}
