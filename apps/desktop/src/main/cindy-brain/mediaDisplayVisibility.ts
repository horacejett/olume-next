import { isModelVisible, type AgentKind } from '@cindy/model-providers';

import { getActiveCatalog } from '../maker-host/active-catalog.js';
import { getModelVisibilityOverride } from '../maker-host/model-visibility-mirror.js';

/** 仅判断当前连接的显示偏好。执行器仍须独立核验媒体协议、凭据和账户授权。 */
export function isCatalogMediaModelVisible(
  providerId: string,
  modelId: string,
  defaultEnabled?: boolean,
  sourceAgent?: AgentKind,
  kind?: 'image' | 'video' | 'audio',
): boolean {
  try {
    const provider = getActiveCatalog().providers.find((item) => item.id === providerId);
    const models = kind === 'image' ? provider?.imageModels : kind === 'video' ? provider?.videoModels : kind === 'audio' ? provider?.audioModels
      : [...(provider?.imageModels ?? []), ...(provider?.videoModels ?? []), ...(provider?.audioModels ?? [])];
    const media = models?.find(model => model.id === modelId);
    if (media?.disabled) return false;
    const mode = kind === 'image' ? 'image_generation' : kind === 'video' ? 'video_generation' : kind === 'audio' ? 'audio_speech' : undefined;
    const agents = sourceAgent ? [sourceAgent] : media?.sourceAgents?.length ? media.sourceAgents
      : media?.sourceAgent ? [media.sourceAgent] : [provider?.agents[0] ?? 'claude-code'];
    return agents.some(agent => {
      const route = provider?.routing[agent];
      const model = provider?.models[agent]?.find(item => item.id === modelId && (!mode || item.mode === mode));
      if (route?.disabled || model?.disabled) return false;
      if ((kind === 'audio' || media?.mode === 'audio_speech') && provider?.source === 'user' &&
          (!model?.presetMedia || route?.mediaProtocol !== 'tencent-tokenhub' || route.authStrategy !== 'api-key-header')) {
        return false;
      }
      return isModelVisible(getModelVisibilityOverride(agent, providerId, modelId), model?.defaultEnabled ?? defaultEnabled);
    });
  } catch {
    return false;
  }
}
