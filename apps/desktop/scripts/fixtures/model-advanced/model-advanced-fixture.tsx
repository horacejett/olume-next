import { mountPage, subscription } from '../../ui-page/harness';
import { ProviderConnectionDialog } from '../../../src/renderer/components/settings/ProviderConnectionDialog';
import { ModelAdvancedDrawer } from '../../../src/renderer/components/settings/ModelAdvancedDrawer';
import { buildUnionRows } from '../../../src/renderer/components/settings/UnifiedModelList';
import { BUNDLED_CATALOG, buildUserProvider, resolveModelMetadata, type CatalogModel, type ProviderView } from '@cindy/model-providers';

type InterfaceConfig = Parameters<typeof buildUserProvider>[0];
declare global {
  interface Window { modelInterfaceWrites: InterfaceConfig[] }
}
window.modelInterfaceWrites = [];
const interfaceConfig: InterfaceConfig = { id: 'kimi-interface-fixture', name: 'Kimi', runtimes: {
  codex: { catalogPresetId: 'moonshot-kimi-code', baseUrl: 'https://api.kimi.com/coding/v1',
    wireProtocol: 'openai-chat', models: [{ id: 'k3.1-pro', name: 'K3.1', interfaceId: 'moonshot-kimi-code-openai-completions' }] },
  'claude-code': { catalogPresetId: 'moonshot-kimi-code', baseUrl: 'https://api.kimi.com/coding',
    wireProtocol: 'anthropic-messages', models: [{ id: 'k3.1-pro', name: 'K3.1', interfaceId: 'moonshot-kimi-code-anthropic-messages' }] },
  pi: { catalogPresetId: 'moonshot-kimi-code', baseUrl: 'https://api.kimi.com/coding',
    wireProtocol: 'anthropic-messages', models: [{ id: 'k3.1-pro', name: 'K3.1', interfaceId: 'moonshot-kimi-code-anthropic-messages' }] },
} };

void mountPage({
  host: { safeStorageRead: async () => null, maker: {
    listProviderPresets: async () => ({ presets: BUNDLED_CATALOG.presets }),
    getModelContextLimit: async () => ({ limit:272000, isCustomized:false,
      codexContext:{contextWindow:272000, usableContextWindow:258400,
        autoCompactTokenLimit:244800, modelMaxContextWindow:1050000,
        source:'config', fallbackModel:false} }),
    onProvidersChanged: subscription('providersChanged'),
    updateCustomProvider: async (config: InterfaceConfig) => {
      window.modelInterfaceWrites.push(config);
      return { ok: true };
    },
  } },
  render: ctx => {
    if (ctx.case === 'decision-connection') return <ProviderConnectionDialog
      initial={{ id: 'system-one', name: 'System One', auth: { method: 'none' },
        runtimes: { codex: { baseUrl: 'http://127.0.0.1:18743/v1', wireProtocol: 'openai-responses', models: [] } } }}
      onSaved={() => {}} onClose={() => {}} />;
    if (ctx.case === 'interface-connection') return <ProviderConnectionDialog
      initial={interfaceConfig} onSaved={()=>{}} onClose={()=>{}}/>;
    if (ctx.case.startsWith('interface-')) {
      const provider = { ...buildUserProvider(interfaceConfig), connected: true } as ProviderView;
      return <ModelAdvancedDrawer provider={provider} row={buildUnionRows(provider)[0]}
        open onOpenChange={()=>{}} pricePresentationOf={()=>null} onDisable={()=>{}}
        disabled={false} paymentRequired={false}/>;
    }
    const id = ctx.case === 'sol' ? 'gpt-6.1-sol' : ctx.case === 'legacy-sol' ? 'gpt-6-sol' : 'gpt-6-astra';
    const models = Object.fromEntries((['codex', 'claude-code', 'pi'] as const).map(agent => {
      const meta = resolveModelMetadata(BUNDLED_CATALOG.modelRegistry, 'openai', id, undefined, undefined, agent);
      const model: CatalogModel = {
        id: agent === 'claude-code' ? `chatgpt/${id}` : id,
        name:meta.name ?? id, group:'gpt', nativeApi:'openai-responses',
        contextWindow:meta.contextWindow ?? 272000, contextWindowMax:1050000, maxOutput:128000,
        efforts:meta.efforts ?? [], defaultEffort:meta.defaultEffort ?? 'medium',
        supportsImageInput:true, supportsFastMode:true,
        supportsUltrafastMode:agent === 'codex' && ctx.case !== 'unavailable' && ctx.case !== 'legacy-sol',
      };
      return [agent, [model]];
    }));
    const provider: ProviderView = {
      ...BUNDLED_CATALOG.providers.find(p=>p.id==='openai')!,
      connected:true, agents:['codex','claude-code','pi'], models,
    };
    return <ModelAdvancedDrawer provider={provider} row={buildUnionRows(provider)[0]}
      open onOpenChange={()=>{}} pricePresentationOf={()=>null} onDisable={()=>{}}
      disabled={false} paymentRequired={false}/>;
  },
});
