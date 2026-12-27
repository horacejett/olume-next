import {
  BUNDLED_CATALOG,
  buildUserProvider,
  findBaseModel,
  findSupplementalSpeechDefaults,
  type AgentKind,
  type CustomProviderConfig,
  type ModelMetadata,
  type ProviderPreset,
} from '@cindy/model-providers';

export function isSpeechModel(model: {
  id: string;
  mode?: string;
  discoveredMetadata?: ModelMetadata;
}, registry = BUNDLED_CATALOG.modelRegistry): boolean {
  return (
    (model.mode ??
      model.discoveredMetadata?.mode ??
      findBaseModel(registry, model.id)?.defaults.mode ??
      findBaseModel(BUNDLED_CATALOG.modelRegistry, model.id)?.defaults.mode ??
      findSupplementalSpeechDefaults(model.id)?.mode) === 'audio_speech'
  );
}

export function appendSpeechModels(
  current: CustomProviderConfig,
  request: CustomProviderConfig,
  presets: ProviderPreset[] = [],
  registry = BUNDLED_CATALOG.modelRegistry,
): CustomProviderConfig {
  if ((current.auth?.method ?? 'apiKey') !== 'apiKey' || (request.auth?.method ?? 'apiKey') !== 'apiKey')
    throw new Error('api_key_connection_required');
  const next = structuredClone(current);
  const currentRouting = buildUserProvider(current, { presets }).routing;
  const requestedRouting = buildUserProvider(request).routing;
  const known = new Set(
    Object.values(next.runtimes).flatMap(
      (runtime) => runtime?.models.map((model) => model.id) ?? [],
    ),
  );
  for (const [key, draft] of Object.entries(request.runtimes)) {
    const agent = key as AgentKind;
    const runtime = next.runtimes[agent];
    if (
      !draft ||
      !runtime ||
      currentRouting[agent]?.upstream !== requestedRouting[agent]?.upstream ||
      currentRouting[agent]?.wireProtocol !== requestedRouting[agent]?.wireProtocol ||
      currentRouting[agent]?.requestPath !== requestedRouting[agent]?.requestPath ||
      currentRouting[agent]?.modelsUrl !== requestedRouting[agent]?.modelsUrl
    )
      throw new Error('connection_changed');
    for (const model of draft.models) {
      if (!isSpeechModel(model, registry)) throw new Error('speech_model_required');
      if (known.has(model.id)) continue;
      // 仅追加当前连接的语音成员。切换协议和覆盖路由仍须走完整设置。
      if (model.route || model.selectedInterface || model.interfaceId || model.availableInterfaces || model.api || model.piApi)
        throw new Error('connection_changed');
      runtime.models.push(structuredClone(model));
      known.add(model.id);
    }
  }
  return next;
}
