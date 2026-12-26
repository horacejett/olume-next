import type { CindyGhostsMcpDeps } from 'cindy-tools';
import {
  GHOST_CONTROL_POINTS,
  type GhostDidEventData,
  type GhostDidEventName,
  type GhostScheduleRunPointData,
  type GhostSubscribeTopic,
  type InstalledGhost,
} from '../../shared/ghost.js';
import { installedGhostPhysicalRelId, installedGhostStoragePart, isValidPluginStoragePart } from '../../shared/pluginIdentity.js';
import type { GhostManager } from './GhostManager.js';
import type { GhostInstallReceipt } from './ghostInstallReceipt.js';
import { GhostSubscriptionGateway } from './subscriptionGateway.js';

type Request = Parameters<NonNullable<CindyGhostsMcpDeps['forgeSimulate']>>[0];
type Scenario = Request['scenario'];
type EventScenario = Extract<Scenario, { kind: 'event' }>;
type ScheduleScenario = Extract<Scenario, { kind: 'control-point'; name: 'will-schedule-run' }>;
type Sources = Pick<GhostManager, 'findInstalledInstance' | 'readInstanceForContent'> & {
  readApprovedInstallReceipt(id: string, revision: string): Pick<GhostInstallReceipt, 'id' | 'revision' | 'namespace' | 'packageSha256' | 'installOrigin'> | null;
};

export function readForgeSimulationInstall(sources: Sources, instanceId: string): InstalledGhost | null {
  if (!isValidPluginStoragePart(instanceId)) return null;
  const ghost = sources.findInstalledInstance(instanceId);
  if (!ghost || installedGhostStoragePart(ghost) !== instanceId || ghost.builtin ||
      ghost.namespaceState !== 'confirmed' || ghost.namespace === undefined || ghost.approval.state !== 'approved') return null;
  const record = sources.readInstanceForContent(installedGhostPhysicalRelId(ghost));
  if (!record?.active || record.instanceKey !== instanceId || record.ghostId !== ghost.manifest.id ||
      record.namespaceState !== 'confirmed' || record.namespace !== ghost.namespace ||
      record.source !== 'agent-forge' || record.receiptRevision !== ghost.approval.revision || !record.packageSha256) return null;
  const receipt = sources.readApprovedInstallReceipt(instanceId, ghost.approval.revision);
  return receipt?.installOrigin === 'agent-forge' && receipt.id === record.ghostId &&
    receipt.revision === record.receiptRevision && receipt.namespace === record.namespace &&
    receipt.packageSha256 === record.packageSha256 ? ghost : null;
}

const sessionId = 'forge-example-task';
const topics: Record<GhostDidEventName, GhostSubscribeTopic> = {
  'did-turn-start': 'turn',
  'did-turn-end': 'turn',
  'did-subagent-usage': 'turn',
  'did-session-created': 'session',
  'did-session-archived': 'session',
  'did-session-switched': 'session',
  'did-session-updated': 'session',
  'did-thinking-start': 'activity',
  'did-thinking-end': 'activity',
  'did-approval-start': 'activity',
  'did-approval-end': 'activity',
  'did-user-input-start': 'activity',
  'did-user-input-end': 'activity',
};

type SupportedEvent = Extract<EventScenario, { name: GhostDidEventName }>;

function isSupportedEvent(scenario: Scenario): scenario is SupportedEvent {
  return scenario.kind === 'event' && Object.hasOwn(topics, scenario.name);
}

function eventData(scenario: SupportedEvent): GhostDidEventData {
  switch (scenario.name) {
    case 'did-thinking-start':
    case 'did-thinking-end':
      return { sessionId, blockId: 'forge-example-block' };
    case 'did-approval-start':
    case 'did-approval-end':
    case 'did-user-input-start':
    case 'did-user-input-end':
      return { sessionId, requestId: 'forge-example-request' };
    default:
      return { ...scenario.data, sessionId };
  }
}

function controlData(scenario: ScheduleScenario): GhostScheduleRunPointData {
  const executionMode = scenario.data.executionMode ?? 'agent';
  return {
    scheduleId: 'forge-example-schedule', runId: 'forge-example-run', firedAt: 0,
    name: scenario.data.name ?? '示例自动化', executionMode, trigger: scenario.data.trigger ?? 'manual',
    prompt: executionMode === 'script' ? '' : scenario.data.prompt,
  };
}

function authorityChanged() {
  return { ok: false, errorCode: 'SIMULATION_AUTHORITY_CHANGED', message: '账号、调用任务或目标安装已变化，请在当前账号中重新选择实例。' };
}

export async function simulateForgePlugin(
  { instanceId, scenario }: Request,
  deps: { isCurrent(): boolean; readInstall(instanceId: string): InstalledGhost | null },
  signal?: AbortSignal,
) {
  const ownerCurrent = () => !signal?.aborted && deps.isCurrent();
  if (!ownerCurrent()) return authorityChanged();
  const pinned = deps.readInstall(instanceId);
  if (!ownerCurrent()) return authorityChanged();
  if (!pinned || pinned.approval.state !== 'approved') {
    return { ok: false, errorCode: 'FORGE_INSTALL_REQUIRED', message: '请使用当前账号中由 Forge 安装的自测实例的 instanceId。' };
  }
  const revision = pinned.approval.revision;
  const currentInstall = () => {
    if (!ownerCurrent()) return null;
    const live = deps.readInstall(instanceId);
    return ownerCurrent() && live?.approval.state === 'approved' && live.approval.revision === revision
      && live.dir === pinned.dir && live.enabled === pinned.enabled ? live : null;
  };

  if (!isSupportedEvent(scenario) && scenario.name !== 'will-schedule-run') {
    return {
      ok: false, errorCode: 'UNSUPPORTED_SIMULATION',
      message: '当前桌面端支持自动化前置检查、轮次、会话和活动事件预演。可用事件见 Forge 手册第 4.6.5 章。',
    };
  }
  let running = scenario.kind === 'control-point' || scenario.runtime !== 'asleep';
  let wouldDeliver = false;
  let failure = false;
  let timedOut = false;
  const gateway = new GhostSubscriptionGateway({
    listGhosts: () => ownerCurrent() ? [pinned] : [],
    isRunning: id => id === instanceId && running,
    wake: async () => { running = true; },
    sendToGhost(id, envelope) {
      if (id !== instanceId || !currentInstall()?.enabled) throw new Error('Simulation target changed');
      wouldDeliver = true;
      if (scenario.kind === 'control-point' && 'hookId' in envelope && scenario.reply !== 'timeout') {
        gateway.handleVerdict(id, { ...scenario.reply, type: 'event-verdict', hookId: envelope.hookId });
      }
    },
    now: Date.now,
    ownerScope: { capture: () => undefined, isCurrent: ownerCurrent, isStable: ownerCurrent },
    onControlPointFailure: kind => {
      failure = true;
      if (kind === 'timeout') timedOut = true;
    },
  });
  try {
    if (scenario.kind === 'control-point') {
      const point = scenario.name;
      const spec = GHOST_CONTROL_POINTS[point];
      const onFailure = scenario.onFailure ?? spec.defaultOnFailure;
      if (onFailure === 'skip-optimization' || scenario.selection === 'default'
          || (scenario.reply !== 'timeout' && !(spec.actions as readonly string[]).includes(scenario.reply.action))) {
        return { ok: false, errorCode: 'INVALID_SIMULATION', message: '自动化前置检查不支持此操作或选择方式。' };
      }
      let resultType = 'none';
      if (scenario.selection !== 'none') {
        const target = { pluginId: instanceId, onFailure };
        const result = await gateway.screenControlPoint(
          point, controlData(scenario), target, signal, scenario.reply === 'timeout' ? 1 : undefined,
        );
        resultType = result.action;
      }
      return currentInstall() ? { ok: true, wouldDeliver, resultType, failure, timedOut } : authorityChanged();
    }
    gateway.publish(topics[scenario.name], scenario.name, eventData(scenario));
    await Promise.resolve();
    return currentInstall() ? { ok: true, wouldDeliver, resultType: 'none' } : authorityChanged();
  } catch (error) {
    if (!currentInstall()) return authorityChanged();
    throw error;
  } finally {
    gateway.dropGhost(instanceId);
  }
}
