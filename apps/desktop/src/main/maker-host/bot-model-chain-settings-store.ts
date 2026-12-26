import { app } from 'electron';
import path from 'node:path';
import {
  isCindyAutoModelId,
  isModelVisible,
  isModelSelectableForNewRoute,
  movedCindyAutoSourceId,
  type ProviderView,
} from '@cindy/model-providers';
import { modelImageInputDefault } from '../../shared/modelImageInputOverride.js';
import { modelGroupRouteFor } from '../../shared/modelGroupRouteFor.js';
import {
  modelGroupAutoSwitchFor, modelGroupAutoSwitchOn, modelGroupCandidateKey, resolveModelGroupCandidateEffort,
  type ModelGroupResolveResult, type ModelGroupsConfig,
} from '../../shared/modelGroups.js';
import { botModelGroupRoutes, expandBotModelGroups, modelGroupCandidateRoute } from '../model-groups/botRoutes.js';
import { localSubscriptionFacts } from '../subscription-accounts/localQuota.js';
import { modelGroupCandidateHasQuota, pickModelGroupCandidate, type ModelGroupCandidateFacts } from '../model-groups/pick.js';
import { readStoredModelGroupsConfig } from '../model-groups/store.js';
import { checkModelRoute } from './model-route-guard.js';
import { defaultBotModelChain } from '../../shared/botDefaultModelChain.js';

import {
  botModelRouteRuntimeKey,
  normalizeBotModelChain,
  type BotModelRoute,
} from '../../shared/botModelChain.js';
import { activeOwnerScopeKey, getActiveAppSession, ownerScopedUserDataPath } from '../appSessionState.js';
import { desktopMakerLogger } from './logger-adapter.js';
import { getMakerIfReady } from './index.js';
import { getDesktopProviderService } from './createDesktopProviderService.js';
import {
  createOverrideSettingsFile,
  type OverrideSettingsState,
} from './override-settings-file.js';

import { getModelVisibilityOverride, waitForModelVisibilityMirror } from './model-visibility-mirror.js';

const log = desktopMakerLogger.child('bot-model-chain-settings-store');

export interface BotModelChainSettings {
  modelChain: BotModelRoute[];
}

const DEFAULTS: BotModelChainSettings = { modelChain: [] };

function normalize(raw: unknown): BotModelChainSettings {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const modelChain = normalizeBotModelChain(record.modelChain);
  return { modelChain };
}

function settingsFilePath(rootPath?: string): string {
  return path.join(rootPath ?? app.getPath('userData'), 'bot-model-chain-settings.json');
}

const stores = new Map<
  string,
  ReturnType<typeof createOverrideSettingsFile<BotModelChainSettings>>
>();

let providerRead: { owner: string; promise: Promise<ProviderView[]> } | undefined;

function readConnectedProviders(owner: string): Promise<ProviderView[]> {
  if (providerRead?.owner === owner) return providerRead.promise;
  // A roster read resolves several profiles together. Share only the in-flight
  // credential read, never a cached connection state or another owner's result.
  const promise = getDesktopProviderService().listProviders({ allowSideEffects: false })
    .finally(() => { if (providerRead?.promise === promise) providerRead = undefined; });
  providerRead = { owner, promise };
  return promise;
}

function currentStore(rootPath?: string) {
  const ownerRoot = rootPath
    ?? (getActiveAppSession().dataOwnerId ? ownerScopedUserDataPath() : null);
  const key = ownerRoot ?? '<global>';
  let current = stores.get(key);
  if (!current) {
    current = createOverrideSettingsFile<BotModelChainSettings>({
      filePath: () => settingsFilePath(ownerRoot ?? undefined),
      defaults: DEFAULTS,
      normalize,
      log,
      label: 'bot-model-chain',
      scopeKey: rootPath
        ? () => `root:${rootPath}`
        : activeOwnerScopeKey,
    });
    stores.set(key, current);
  }
  return current;
}

export async function readBotModelChainSettings(
  options?: { rootPath?: string; providers?: readonly ProviderView[]; availableAgents?: ReadonlySet<'cc' | 'codex' | 'pi'> },
): Promise<BotModelChainSettings> {
  return (await readBotModelChainSettingsState(options)).value;
}

export async function readBotModelChainSettingsState(
  options?: { rootPath?: string; providers?: readonly ProviderView[]; availableAgents?: ReadonlySet<'cc' | 'codex' | 'pi'> },
): Promise<OverrideSettingsState<BotModelChainSettings>> {
  const store = currentStore(options?.rootPath);
  store.invalidateIfChanged();
  const state = store.readState();
  if (state.isCustomized) return state;
  // Capture the owner before reading live connections; never persist derived defaults.
  const owner = activeOwnerScopeKey();
  await waitForModelVisibilityMirror();
  const providers = options?.providers ?? await readConnectedProviders(owner);
  if (activeOwnerScopeKey() !== owner) throw new Error('Bot model defaults owner changed');
  store.invalidateIfChanged();
  const latest = store.readState();
  if (latest.isCustomized) return latest;
  const availableAgents = options?.availableAgents ?? new Set(
    (getMakerIfReady()?.listAvailableAgents() ?? []).map((agent) => agent === 'claude-code' ? 'cc' : agent),
  );
  const value = { modelChain: defaultBotModelChain({ providers, providersLoading: false,
    availableAgents, availableAgentsLoaded: true,
    isModelEnabled: (agent, providerId, model) => isModelVisible(
      getModelVisibilityOverride(agent, providerId, model.id), model.defaultEnabled),
  }) };
  return { ...latest, value, defaults: value };
}

export async function writeBotModelChainSettings(
  modelChain: unknown,
  options?: { rootPath?: string },
): Promise<OverrideSettingsState<BotModelChainSettings>> {
  const normalized = normalizeBotModelChain(modelChain);
  if (normalized.length === 0) throw new Error('Bot model chain must contain at least one route');
  const store = currentStore(options?.rootPath);
  await store.writePatchAtomic({ modelChain: normalized }, { preserveDefaults: true });
  log.info('Bot model chain setting written', { routeCount: normalized.length });
  return store.readState();
}

/** Clear only the current owner's global override, then use the normal default resolver. */
export async function resetBotModelChainSettings(
  options?: Parameters<typeof readBotModelChainSettingsState>[0],
): Promise<OverrideSettingsState<BotModelChainSettings>> {
  const owner = activeOwnerScopeKey();
  await currentStore(options?.rootPath).resetAtomic();
  if (!options?.rootPath && activeOwnerScopeKey() !== owner) {
    throw new Error('Bot model settings owner changed');
  }
  return readBotModelChainSettingsState(options);
}

/** Read only Profile-owned routes; null means resolving this profile needs owner settings. */
export function readExplicitBotModelChain(config: Record<string, unknown>): BotModelRoute[] | null {
  if (Array.isArray(config.modelChainOverride)) {
    const explicit = normalizeBotModelChain(config.modelChainOverride);
    if (explicit.length > 0) return explicit;
  }
  // Preserve old explicit routes; null is the durable follow-default marker.
  if (config.modelChainOverride !== null && config.modelOverride !== null) {
    const legacy = normalizeBotModelChain(config.modelChain, config);
    if (legacy.length || typeof config.model === 'string') return legacy;
  }
  return null;
}

/**
 * 保存下来的 Auto 路由在使用时跟随服务端：Auto 被挪到另一家 Cindy 来源后改用新来源，
 * 不改写伙伴资料或设置里存的值。目录读不到时原样返回，交给既有的路由校验。
 */
async function followMovedCindyAuto(
  chain: BotModelRoute[],
  providers: readonly ProviderView[] | undefined,
): Promise<BotModelRoute[]> {
  // 预设 auto 只在 Cindy AI 上、不会被挪动；只有模型组 Auto 才值得为此读一次目录。
  if (!chain.some((route) => !route.agentDeviceId && route.model !== 'auto' && isCindyAutoModelId(route.model)))
    return chain;
  let views = providers;
  if (!views) {
    const owner = activeOwnerScopeKey();
    try {
      views = await readConnectedProviders(owner);
    } catch (error) {
      if (activeOwnerScopeKey() !== owner) throw new Error('Bot model chain owner changed');
      log.warn('Bot model chain Auto follow skipped: providers unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return chain;
    }
    if (activeOwnerScopeKey() !== owner) throw new Error('Bot model chain owner changed');
  }
  const catalog = views;
  return chain.map((route) => {
    if (route.agentDeviceId) return route;
    const providerId = movedCindyAutoSourceId(catalog, {
      agent: route.harness === 'claude' ? 'claude-code' : route.harness,
      model: route.model,
      providerId: route.providerId,
    });
    return providerId ? { ...route, providerId } : route;
  });
}

/** A null override follows owner settings; explicit per-Bot routes stay in its Profile. */
export async function readEffectiveBotModelSelection(
  config: Record<string, unknown>,
  options?: Parameters<typeof readBotModelChainSettingsState>[0],
): Promise<{ chain: BotModelRoute[]; followsCindyDefault: boolean }> {
  const explicit = readExplicitBotModelChain(config);
  if (explicit !== null) {
    return {
      chain: await followMovedCindyAuto(explicit, options?.providers),
      followsCindyDefault: false,
    };
  }
  const state = await readBotModelChainSettingsState(options);
  // 未自定义的伙伴默认由实时目录推导，已经是当前位置；只有用户自定义的设置是存下来的。
  const chain = state.isCustomized
    ? await followMovedCindyAuto(state.value.modelChain, options?.providers)
    : state.value.modelChain;
  return { chain, followsCindyDefault: !state.isCustomized };
}

export async function readEffectiveBotModelChain(
  config: Record<string, unknown>,
  options?: Parameters<typeof readBotModelChainSettingsState>[0],
): Promise<BotModelRoute[]> {
  return (await readEffectiveBotModelSelection(config, options)).chain;
}

/** 只在主进程实际发送和失败换源前展开。编辑、同步和授权确认仍保留用户保存的原始链。 */
export async function readBotDispatchSelection(
  config: Record<string, unknown>,
  options?: Parameters<typeof readBotModelChainSettingsState>[0],
): Promise<{ chain: BotModelRoute[]; followsCindyDefault: boolean }> {
  const owner = activeOwnerScopeKey();
  const selection = await readEffectiveBotModelSelection(config, options);
  if (!selection.chain.some(item => item.modelGroup)) return selection;
  const facts = new Map<string, ModelGroupCandidateFacts>();
  const available = await availableLocalModelGroups(owner, options, facts);
  if (activeOwnerScopeKey() !== owner) throw new Error('Bot model chain owner changed');
  const now = Date.now();
  const chain = selection.chain.flatMap(entry => {
    const groupId = entry.modelGroup;
    if (!groupId || entry.agentDeviceId) return [entry];
    const group = { type: 'route' as const, id: groupId };
    const target = modelGroupRouteFor(available, group, now);
    if (target.outcome === 'missing') return expandBotModelGroups([entry], available, now);
    const result = resolveLocalGroup(target, now, facts);
    // 和重试链一样按首次出现的来源去重。暂停的订阅没有额度快照，仍要检查可用性。
    const eligible = new Map<string, boolean>();
    for (const route of botModelGroupRoutes(groupId, target.route, available)) {
      for (const candidate of route.candidates) {
        if (candidate.off || candidate.agentKind === 'acp' || candidate.accountId) continue;
        const key = botModelRouteRuntimeKey(modelGroupCandidateRoute(
          { ...candidate, agentKind: candidate.agentKind }, groupId, undefined,
        ));
        if (eligible.has(key)) continue;
        const fact = facts.get(modelGroupCandidateKey(candidate));
        eligible.set(key, modelGroupCandidateHasQuota(candidate, fact, now, route));
      }
    }
    if (result.outcome !== 'routed' || result.route.agentKind === 'acp') {
      // 所有可见来源均被挡下时，不能退回组外的旧模型。
      return [...eligible.values()].includes(false) ? [] : [entry];
    }
    const first = modelGroupCandidateRoute({ ...result.route, agentKind: result.route.agentKind }, groupId, result.route.effort);
    if (!modelGroupAutoSwitchOn(target.route) || !modelGroupAutoSwitchFor(available, group)) return [first];
    const expanded = expandBotModelGroups([entry], available, now);
    return [first, ...expanded.filter(route => eligible.get(botModelRouteRuntimeKey(route)) !== false)];
  });
  // 原组、分时组和手动备用链可能引用同一个真实来源，整轮最多尝试一次。
  const seen = new Set<string>();
  return { ...selection, chain: chain.filter(item => {
    const key = botModelRouteRuntimeKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }) };
}

export async function availableLocalModelGroups(
  owner: string,
  options?: Parameters<typeof readBotModelChainSettingsState>[0],
  facts?: Map<string, ModelGroupCandidateFacts>,
): Promise<ModelGroupsConfig> {
  const assertOwner = () => {
    if (activeOwnerScopeKey() !== owner) throw new Error('Bot model chain owner changed');
  };
  assertOwner();
  await waitForModelVisibilityMirror();
  assertOwner();
  const views = options?.providers ?? await readConnectedProviders(owner);
  assertOwner();
  const agents = options?.availableAgents ?? new Set(
    (getMakerIfReady()?.listAvailableAgents() ?? []).map(agent => agent === 'claude-code' ? 'cc' : agent),
  );
  const groups = readStoredModelGroupsConfig(options?.rootPath);
  const usage = localSubscriptionFacts(assertOwner);
  const reads: Array<() => Promise<void>> = [];
  const routes = groups.routes.map(route => ({
    ...route,
    candidates: route.candidates.map(candidate => {
      const { agentKind, model, providerId } = candidate;
      // 本地选路不能把指定设备、账号或插件的请求降级到同名的本机来源。
      if (candidate.off || candidate.agentDeviceId || candidate.accountId || candidate.merged
        || agentKind === 'acp' || !agents.has(agentKind)) return { ...candidate, off: true };
      const agent = agentKind === 'cc' ? 'claude-code' : agentKind;
      const provider = views.find(view => view.id === providerId);
      const copy = provider?.models[agent]?.find(item => item.id === model);
      const fact: ModelGroupCandidateFacts = {
        available: false, modelName: model, sourceName: providerId, windows: null,
        contextWindow: copy?.contextWindow,
        acceptsImage: !!copy && modelImageInputDefault({ ...copy, imageInputDefault: undefined }, copy.id) === true,
      };
      facts?.set(modelGroupCandidateKey(candidate), fact);
      if (!provider?.connected || provider.suspended || provider.removed || !copy
        || !isModelSelectableForNewRoute(copy, { userProvider: provider.source === 'user' })
        || !isModelVisible(getModelVisibilityOverride(agent, providerId, model), copy.defaultEnabled)
        || checkModelRoute(views, agent, model, providerId).kind !== 'pass') return { ...candidate, off: true };
      fact.available = true;
      reads.push(() => usage(provider, agent, model, fact));
      return { ...candidate, effort: resolveModelGroupCandidateEffort(route, candidate, copy.efforts) ?? '' };
    }),
  }));
  await Promise.all(reads.map(read => read()));
  assertOwner();
  return { ...groups, routes };
}

function resolveLocalGroup(
  target: ReturnType<typeof modelGroupRouteFor>, now: number, sourceFacts: ReadonlyMap<string, ModelGroupCandidateFacts>,
): ModelGroupResolveResult {
  if (target.outcome === 'missing') return { ...target, trace: [] };
  const { groupName, route, via } = target;
  const facts = route.candidates.map(candidate => sourceFacts.get(modelGroupCandidateKey(candidate)) ?? ({
    available: !candidate.off, modelName: candidate.model, sourceName: candidate.providerId, windows: null,
  }));
  const { index, trace } = pickModelGroupCandidate(route, facts, { now });
  if (index === null) return { outcome: 'unavailable', groupName, trace };
  const { agentKind, model, providerId, effort } = route.candidates[index]!;
  const { modelName, sourceName, why, quota } = trace[index]!;
  return {
    outcome: 'routed', groupName, modelName, sourceName, why, quota, trace,
    route: { agentKind, model, providerId, ...(effort ? { effort } : {}) },
    ...(via.length ? { exceptions: via } : {}),
  };
}

/** 与实际发送共用候选检查和选择，不提交消耗或启动模型。 */
export async function previewLocalBotModelGroup(groupId: string): Promise<ModelGroupResolveResult> {
  const owner = activeOwnerScopeKey();
  const facts = new Map<string, ModelGroupCandidateFacts>();
  const config = await availableLocalModelGroups(owner, undefined, facts);
  if (activeOwnerScopeKey() !== owner) throw new Error('Bot model chain owner changed');
  const now = Date.now();
  return resolveLocalGroup(modelGroupRouteFor(config, { type: 'route', id: groupId }, now), now, facts);
}
