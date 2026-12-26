import type { EngineSession } from '@cindy/maker-core';
import type { SessionRowSnapshot } from '../localDb/ipc/sessions.js';
import { isDesktopPluginEngineTaskRow } from '../maker-host/localPluginEngineRuntime.js';
import { parsePluginEngineProviderId } from '../maker-host/pluginEngineIdentity.js';
import { isOrcaMcpHydrated, readKnownOrcaSessionRole } from './orcaMcpHydrationCache.js';

type LiveLead = Pick<EngineSession, 'id' | 'agentKind' | 'workDir' | 'providerId' | 'remoteHostId' |
  'agentDeviceId' | 'getStatus' | 'isTurnRunning' | 'hasAcceptedMcpServer' | 'send'>;

export interface MountedAcpLeadDeps {
  owner(): object | null;
  live(id: string): LiveLead | undefined;
  readTask(id: string): Promise<Pick<SessionRowSnapshot, 'agentKind' | 'status' | 'source' | 'hiddenAt' |
    'providerId' | 'workingDir' | 'remoteHostId' | 'agentDeviceId' | 'orcaRole' | 'orcaRemoteLead'> | null>;
  readMeta(id: string): Promise<{
    agentKind: string; providerId?: string | null; workDir: string; approvedPluginEnginePackage?: string;
  } | null>;
  readApproval(ghostId: string, harnessId: string): string | null;
  assertCollabEnabled(id: string): Promise<void>;
  readWorkerLink(workerId: string): Promise<{ teamId: string; workerId: string; leadSessionId: string } | null>;
  readActiveTeamId(id: string): Promise<string | undefined>;
}

export async function approvedMountedAcpLead(id: string, teamId: string, deps: MountedAcpLeadDeps) {
  const live = deps.live(id);
  const owner = deps.owner();
  if (!owner || !live || live.id !== id || live.agentKind !== 'acp' || live.remoteHostId || live.agentDeviceId ||
      live.hasAcceptedMcpServer('cindy_orca') !== true) return null;
  const provider = parsePluginEngineProviderId(live.providerId);
  if (!provider || provider.hostProviderId || provider.suffix) return null;
  const approval = deps.readApproval(provider.ghostId, provider.harnessId);
  if (!approval) return null;
  const current = () => deps.owner() === owner && deps.live(id) === live && live.getStatus() === 'active'
    && live.hasAcceptedMcpServer('cindy_orca') === true
    && deps.readApproval(provider.ghostId, provider.harnessId) === approval;
  const [row, meta, activeId] = await Promise.all([
    deps.readTask(id), deps.readMeta(id), deps.readActiveTeamId(id),
  ]);
  if (!current() || !row || !isDesktopPluginEngineTaskRow(row) || row.orcaRole !== 'lead' || row.orcaRemoteLead
    || row.providerId !== provider.providerId || row.workingDir !== live.workDir || meta?.agentKind !== 'acp'
    || meta.providerId !== provider.providerId || meta.workDir !== live.workDir || meta.approvedPluginEnginePackage !== approval
    || !teamId || teamId !== activeId) return null;
  await deps.assertCollabEnabled(id);
  return current() ? live : null;
}

/** Built-in queues cannot reopen a plugin engine. Keep an auto-report on the exact approved live handle. */
export async function captureMountedAcpLead(id: string, workerId: string, deps: MountedAcpLeadDeps) {
  const live = deps.live(id);
  const owner = deps.owner();
  if (!owner || !live || live.agentKind !== 'acp') return null;
  const provider = parsePluginEngineProviderId(live.providerId);
  if (!provider) return null;
  const approval = deps.readApproval(provider.ghostId, provider.harnessId);
  if (!approval) return null;
  const link = await deps.readWorkerLink(workerId);
  if (!link || link.workerId !== workerId || link.leadSessionId !== id || deps.owner() !== owner) return null;
  const current = () => deps.owner() === owner && deps.live(id) === live && isOrcaMcpHydrated(id)
    && readKnownOrcaSessionRole(id) === 'lead' && live.getStatus() === 'active'
    && live.hasAcceptedMcpServer('cindy_orca') === true
    && deps.readApproval(provider.ghostId, provider.harnessId) === approval;
  if (!current() || await approvedMountedAcpLead(id, link.teamId, deps) !== live || !current()) return null;
  return {
    session: live,
    assertCurrentSync: () => {
      if (!current()) throw new Error('协同任务或插件授权已变更。');
    },
    assertCurrent: async () => {
      if (current()) {
        const [lead, worker] = await Promise.all([
          approvedMountedAcpLead(id, link.teamId, deps), deps.readWorkerLink(workerId),
        ]);
        if (current() && lead === live && worker?.teamId === link.teamId
          && worker.workerId === workerId && worker.leadSessionId === id) return;
      }
      throw new Error('协同任务或插件授权已变更。');
    },
  };
}
