import {
  AcpAgent, AgentStartupStoppedError, DESKTOP_PLUGIN_ENGINE_TASK_SCOPE,
  type AcpAgentDeps, type AuthAdapter, type CreatePluginEngineSessionOptions, type Maker,
} from '@cindy/maker-core';
import { promises as fs } from 'node:fs';
import { BRAND_NAME } from '@cindy/maker-shared/branding';

import type { PluginHarnessRegistry } from '../cindy-brain/pluginHarnesses.js';
import type { GhostNodeRuntimeBroker } from '../cindy-brain/nodeRuntimeBroker.js';
import type { SessionRowSnapshot } from '../localDb/ipc/sessions.js';
import {
  PLUGIN_ENGINE_DEFAULT_MODEL,
  isPluginEngineEffort,
  isPluginEngineModelDisabled,
} from '../../shared/pluginEngines.js';
import type { PluginEnginePrefs } from './plugin-engine-prefs-store.js';
import { parsePluginEngineProviderId } from './pluginEngineIdentity.js';

// ACP owns sign-in over its protocol, as in the upstream desktop host.
const pluginEngineAuthAdapter: AuthAdapter = {
  getState: async () => ({ authenticated: true }),
  triggerLogin: async () => ({ authenticated: true }),
  logout: async () => {},
  getAuthEnv: async () => ({}),
};

export function buildLocalPluginEngineRuntime(deps: {
  logger: AcpAgentDeps['logger'];
  version: string;
  broker(): Pick<GhostNodeRuntimeBroker, 'connectHarnessEndpoint'>;
  registry(): Pick<PluginHarnessRegistry, 'spawn'>;
  preparePiExtraSpawnConfig: NonNullable<AcpAgentDeps['preparePiExtraSpawnConfig']>;
  mcpProviders?: AcpAgentDeps['mcpProviders'];
  makerMemory?: AcpAgentDeps['makerMemory'];
  reviewAutoPermissionAction?: AcpAgentDeps['reviewAutoPermissionAction'];
  getMcpToolApprovalPolicy?: AcpAgentDeps['getMcpToolApprovalPolicy'];
  getGhostRosterPrompt?: AcpAgentDeps['getGhostRosterPrompt'];
  onSessionCapabilities?: AcpAgentDeps['onSessionCapabilities'];
}): AcpAgent {
  const logger = deps.logger.child('acp');
  return new AcpAgent({
    auth: pluginEngineAuthAdapter,
    binaryPath: '',
    runtimeConfig: {},
    logger,
    makerMemory: deps.makerMemory,
    reviewAutoPermissionAction: deps.reviewAutoPermissionAction,
    getMcpToolApprovalPolicy: deps.getMcpToolApprovalPolicy,
    getGhostRosterPrompt: deps.getGhostRosterPrompt,
    preparePiExtraSpawnConfig: deps.preparePiExtraSpawnConfig,
    mcpProviders: deps.mcpProviders,
    onSessionCapabilities: deps.onSessionCapabilities,
    clientInfo: { name: 'olume', title: BRAND_NAME, version: deps.version },
    endpoints: {
      // The official plugin's relay caps one incomplete ACP line at 16 MiB.
      imagePromptByteLimit: key => key === '_root__cindy-antigravity-acp:agy' ? 16 * 1024 * 1024 : undefined,
      async connect(key, options) {
        const provider = parsePluginEngineProviderId(`acp-plugin:${key}`);
        if (!provider || provider.suffix || provider.hostProviderId
          || options?.remoteWorkspace || options?.guestWorkspace || options?.hostToolsOnly
          || options?.hostModelRoute || options?.accountDir) {
          throw new AgentStartupStoppedError('仅支持本机插件引擎的独立账户任务。');
        }
        const expectedPackage = options?.approvedPluginEnginePackage;
        if (!expectedPackage) throw new AgentStartupStoppedError('插件引擎任务缺少安装授权。');
        // The broker rechecks the installation receipt, permissions and owner generation.
        return (await deps.broker().connectHarnessEndpoint(
          provider.ghostId, provider.harnessId, logger, expectedPackage, () => deps.registry().spawn(provider.engineKey),
        )).transport;
      },
    },
  });
}

/** A persisted ACP task eligible for normal local desktop entry points. */
export function isDesktopPluginEngineTaskRow(row: {
  agentKind?: string | null;
  source?: string | null;
  status: string;
  hiddenAt?: number | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
}): boolean {
  return row.agentKind === 'acp' && row.source === 'desktop' && row.status === 'active'
    && row.hiddenAt == null && row.remoteHostId == null && row.agentDeviceId == null;
}

/** Open a normal desktop Maker task once its current owner and installed engine are known. */
export async function openLocalDesktopPluginEngineTask(
  request: CreatePluginEngineSessionOptions,
  deps: {
    maker(): Pick<Maker, 'getEngineSessionMeta' | 'createSession'>;
    broker(): Pick<GhostNodeRuntimeBroker, 'readHarnessApprovalKey' | 'isApprovedOfficialAntigravity'>;
    readPrefs(key: string): PluginEnginePrefs;
    offeredEfforts(key: string, model: string): readonly string[];
    readTaskRow(id: string): Promise<SessionRowSnapshot | null>;
    assertCurrent(): void;
  },
  signal?: AbortSignal,
) {
  const assertCurrent = () => {
    signal?.throwIfAborted();
    deps.assertCurrent();
  };
  assertCurrent();
  const provider = parsePluginEngineProviderId(request.providerId);
  if (!provider || provider.hostProviderId || provider.suffix) throw new Error('请选择本机插件引擎。');
  const cwd = await fs.realpath(request.workingDir);
  if (!(await fs.stat(cwd)).isDirectory()) throw new Error('请选择有效的工作目录。');
  assertCurrent();
  const maker = deps.maker();
  const stored = request.id ? await maker.getEngineSessionMeta(request.id) : null;
  if (stored) {
    const row = await deps.readTaskRow(stored.id);
    if (!row || !isDesktopPluginEngineTaskRow(row)) throw new Error('该任务只能从其原有入口打开。');
  }
  const broker = deps.broker();
  const liveApproval = broker.readHarnessApprovalKey(provider.ghostId, provider.harnessId);
  assertCurrent();
  if (!liveApproval) throw new Error('插件引擎当前不可用。');
  if (stored && (stored.agentKind !== 'acp' || stored.providerId !== provider.providerId
    || stored.approvedPluginEnginePackage !== liveApproval || stored.workDir !== cwd)) {
    throw new Error('该任务的插件引擎、授权或工作目录已变化。');
  }
  // makecindy/cindy v0.1.206 pluginEngineSessionAdmission. Resolve stored routes before testing
  // the model, including on re-entry through the local queue. Hiding only changes the new picker.
  const model = stored?.model ?? request.model ?? PLUGIN_ENGINE_DEFAULT_MODEL;
  const settings = deps.readPrefs(provider.engineKey);
  if (settings.suspended) throw new Error('该插件引擎已停用。请在模型供应商设置中启用后重试。');
  if (isPluginEngineModelDisabled(model, settings.disabledModels)) {
    throw new Error('该模型已停用。请在模型供应商设置中启用后重试。');
  }
  const requested = stored?.effort ?? request.effort;
  const offered = deps.offeredEfforts(provider.engineKey, model);
  const saved = settings.modelEfforts?.[model];
  const effort = isPluginEngineEffort(requested) && offered.includes(requested) ? requested
    : saved && offered.includes(saved) ? saved : undefined;
  const isOfficialAuthorityCurrent = () => {
    try {
      deps.assertCurrent();
      return broker.isApprovedOfficialAntigravity(provider.ghostId, provider.harnessId, liveApproval);
    } catch {
      return false;
    }
  };
  const trusted = isOfficialAuthorityCurrent();
  return maker.createSession({
    ...request,
    effort,
    pluginEngineTrustedCaller: trusted,
    ...(trusted ? { isPluginEngineMcpAuthorityCurrent: isOfficialAuthorityCurrent } : {}),
    workingDir: cwd,
    ...(stored ? { model: stored.model, resumeSessionId: stored.sdkSessionId } : {}),
    approvedPluginEnginePackage: liveApproval,
    [DESKTOP_PLUGIN_ENGINE_TASK_SCOPE]: assertCurrent,
  }, signal);
}
