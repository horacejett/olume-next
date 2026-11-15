type LegacyImageProtocol = 'openai-images' | 'google-generate-content';

interface LegacyModelClassification {
  conversation: boolean;
  imageProtocol?: LegacyImageProtocol | 'unknown';
  imageProtocolExplicit: boolean;
}

// 复用旧 OLume 26227bf615c7 的 model-capabilities.ts（Apache-2.0）。
const IMAGE_GENERATION_MODEL_PATTERN =
  /(?:gpt[-_ ]?image|dall[-_ ]?e|imagen|nano[-_ ]?banana|gemini.*image|flux|ideogram|recraft)/i;
const GOOGLE_IMAGE_MODEL_PATTERN = /(?:^|[-_/])(gemini|imagen|nano[-_ ]?banana)(?:$|[-_/\d.])/i;
const CONVERSATION_CAPABILITIES = new Set([
  'chat',
  'conversation',
  'text-generation',
  'text-output',
]);

export function classifyLegacyModel(model: {
  id: string;
  capabilities?: unknown;
  imageGenerationProtocol?: unknown;
}): LegacyModelClassification {
  const capabilities = Array.isArray(model.capabilities)
    ? model.capabilities.flatMap((capability: unknown) =>
        typeof capability === 'string'
          ? [capability.trim().toLowerCase().replaceAll('_', '-')]
          : [],
      )
    : [];
  const explicit = model.imageGenerationProtocol;
  const modelId = model.id.trim();
  const likelyImages = IMAGE_GENERATION_MODEL_PATTERN.test(modelId);
  const declaredImages = capabilities.includes('image-generation');
  const conversation =
    capabilities.some((capability) => CONVERSATION_CAPABILITIES.has(capability)) ||
    (!explicit && !declaredImages && !likelyImages);
  if (explicit) {
    const imageProtocol =
      explicit === 'openai-images' || explicit === 'google-generate-content' ? explicit : 'unknown';
    return { conversation, imageProtocol, imageProtocolExplicit: true };
  }
  if (declaredImages || likelyImages) {
    return {
      conversation,
      imageProtocol: GOOGLE_IMAGE_MODEL_PATTERN.test(modelId)
        ? 'google-generate-content'
        : 'openai-images',
      imageProtocolExplicit: false,
    };
  }
  return { conversation, imageProtocolExplicit: false };
}

/** 仅保留新旧请求路径一致的明确 Images 地址。旧网关可能没有 /v1，不能在迁移时自动补上。 */
export function legacyOpenAiImagesBaseUrl(raw: unknown): string | undefined {
  if (
    typeof raw !== 'string' ||
    raw.length > 2048 ||
    /[\x00-\x1f\x7f]/.test(raw) ||
    /[?#]/.test(raw)
  )
    return;
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    const basePath = url.pathname
      .replace(/\/+$/, '')
      .replace(/\/images\/(?:generations|edits)$/i, '');
    if (!basePath.endsWith('/v1')) return;
    url.pathname = basePath;
    return url.href;
  } catch {
    return;
  }
}

/** 旧专用槽或有明确协议的模型才能产生新连接草稿。名称推测只用于预检提示。 */
export function planLegacyOpenAiImageModel(
  model: { id: string; name: string },
  classification: LegacyModelClassification,
) {
  if (
    !classification.conversation &&
    classification.imageProtocolExplicit &&
    classification.imageProtocol === 'openai-images'
  ) {
    return {
      id: model.id,
      name: model.name,
      mode: 'image_generation' as const,
      defaultEnabled: false,
    };
  }
}
