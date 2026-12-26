import type { CindyGhostsMcpDeps } from 'cindy-tools';
import type { GhostDidEventData, GhostDidEventName, GhostSubscribeTopic, InstalledGhost } from '../../shared/ghost.js';
import { installedGhostPhysicalRelId, installedGhostStoragePart, isValidPluginStoragePart } from '../../shared/pluginIdentity.js';
import type { GhostManager } from './GhostManager.js';
import type { GhostInstallReceipt } from './ghostInstallReceipt.js';
import { GhostSubscriptionGateway } from './subscriptionGateway.js';

type Request = Parameters<NonNullable<CindyGhostsMcpDeps['forgeSimulate']>>[0];
type Scenario = Request['scenario'];
type EventScenario = Extract<Scenario, { kind: 'event' }>;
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
  'did-session-created': 'session',
  'did-session-archived': 'session',
  'did-session-switched': 'session',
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

  if (!isSupportedEvent(scenario)) {
    return {
      ok: false, errorCode: 'UNSUPPORTED_SIMULATION',
      message: '当前桌面端支持轮次、会话和活动事件预演。可用事件见 Forge 手册第 4.6.5 章。',
    };
  }
  let running = scenario.runtime !== 'asleep';
  let wouldDeliver = false;
  const gateway = new GhostSubscriptionGateway({
    listGhosts: () => ownerCurrent() ? [pinned] : [],
    isRunning: id => id === instanceId && running,
    wake: async () => { running = true; },
    sendToGhost(id) {
      if (id === instanceId && currentInstall()?.enabled) wouldDeliver = true;
    },
    now: Date.now,
    ownerScope: { capture: () => undefined, isCurrent: ownerCurrent, isStable: ownerCurrent },
  });
  try {
    gateway.publish(topics[scenario.name], scenario.name, eventData(scenario));
    await Promise.resolve();
    return currentInstall() ? { ok: true, wouldDeliver, resultType: 'none' } : authorityChanged();
  } finally {
    gateway.dropGhost(instanceId);
  }
}
