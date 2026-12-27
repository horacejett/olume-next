import type {
  AgentKind, Catalog, CatalogModel, ModelMetadata, ProviderRuntimeModelConfig, RoutingDescriptor,
} from '@cindy/model-providers';

function isOpenAiApiCodexRoute(
  agent: AgentKind,
  model: Pick<ProviderRuntimeModelConfig, 'route' | 'api'>,
  routing: RoutingDescriptor,
): boolean {
  if (agent !== 'codex' || routing.disabled || routing.authStrategy !== 'api-key-header') return false;
  const wire = model.route?.wireProtocol ?? routing.wireProtocol ?? 'openai-responses';
  if (wire !== 'openai-responses' || (model.api && model.api !== 'openai-responses')) return false;
  const requestPath = model.route ? model.route.requestPath : routing.requestPath;
  if (requestPath && requestPath !== '/responses') return false;
  try {
    const url = new URL(model.route?.baseUrl ?? routing.upstream);
    return url.origin === 'https://api.openai.com' && url.pathname.replace(/[/]+$/, '') === '/v1'
      && !url.search && !url.hash && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function hasCodexApiConnections(catalog: Catalog): boolean {
  return catalog.providers.some(provider => provider.source === 'user' && provider.routing.codex
    && provider.models.codex?.some(model => isOpenAiApiCodexRoute('codex', model, provider.routing.codex!)));
}

export function codexApiModelMetadata(
  models: readonly CatalogModel[] | null,
  agent: AgentKind,
  model: ProviderRuntimeModelConfig,
  routing: RoutingDescriptor,
): ModelMetadata | undefined {
  if (!isOpenAiApiCodexRoute(agent, model, routing)) return undefined;
  const report = models?.find(candidate => candidate.id === model.id)?.discoveredMetadata;
  if (!report) return undefined;
  // 只投影当前引擎明确报告的档位，保留通道显式禁用。未声明档位不能据同名模型推断。
  const supportsFastMode = model.discoveredMetadata?.supportsFastMode === false
    ? false : report.supportsFastMode;
  return {
    ...(report?.efforts !== undefined ? { efforts: report.efforts } : {}),
    ...(report?.defaultEffort !== undefined ? { defaultEffort: report.defaultEffort } : {}),
    ...(report?.supportsAudioInput !== undefined ? { supportsAudioInput: report.supportsAudioInput } : {}),
    ...(supportsFastMode !== undefined ? { supportsFastMode } : {}),
  };
}

let probe: (() => void) | null = null;

export function setCodexApiModelProbe(next: (() => void) | null): void {
  probe = next;
}

export function requestCodexApiModelProbe(): void {
  probe?.();
}
