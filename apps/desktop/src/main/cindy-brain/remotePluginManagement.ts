import { extractIpcError } from '../../shared/ipcError.js';
import { createHash, randomUUID } from 'node:crypto';
import { isSharedTaskPeer, isProviderSharePeer, type RemoteActionInvokeRequest, type RemoteActionInvokeResponse } from '@cindy/device-link';
import {
  GHOST_PIPE_CALL_MAX_TOTAL_MS,
  isGhostInstallApprovalToken,
  ghostInstallApprovalToken,
  type InstalledGhost,
} from '../../shared/ghost.js';
import { deliveryNamespaceFields, installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import type {
  PluginMarketDetail,
  PluginMarketInstallResult,
  PluginMarketInstallOptions,
  PluginMarketSnapshot,
} from '../../shared/pluginMarket.js';
import {
  AGENT_PLUGIN_OPERATION_TIMEOUT_MS,
  type PluginUninstallConfirmation,
  type PluginManagementProject,
  type PluginManagementProjectState,
  type PluginManagementReceipt,
} from '../../shared/pluginManagement.js';
import type { GhostInstallConsentPrompt } from './ghostInstallConsent.js';
import { RemoteResourceRegistryError } from '../device-link/remoteResourceRegistry.js';
import type { RemotePluginPreferences } from './remotePluginPreferences.js';
import type { RemotePluginProject } from './remotePluginProjects.js';

import { agentPluginOperationSchema, isAgentWrite, type AgentPluginOperation } from './agentPluginManagement.js';
import { agentPluginUninstallRequestSchema, type PrepareAgentPluginUninstall } from './agentPluginUninstall.js';

interface Operation {
  peer: string;
  fingerprint: string;
  receipt: PluginManagementReceipt;
  current(): boolean;
  visible(): boolean;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout>;
  answer?: (accepted: boolean) => void;
}
export interface RemotePluginManagementDeps {
  list(): InstalledGhost[];
  preferences?: RemotePluginPreferences;
  settingsPage?: true;
  projects?: {
    list(): Promise<Array<PluginManagementProject & { workdir: string }>>;
    resolve?(workdir: string): Promise<RemotePluginProject>;
    disabled(workdir: string): string[];
    setDisabled(
      workdir: string,
      instance: string,
      disabled: boolean,
      assertCurrent: () => void,
    ): void;
  };
  capture(peer: string): () => boolean;
  captureReceipt(peer: string): () => boolean;
  agentOperation?(ghost: InstalledGhost, request: AgentPluginOperation, current: () => boolean, canRetainCommit?: () => boolean): Promise<Record<string, unknown>>;
  prepareAgentPluginUninstall?: PrepareAgentPluginUninstall;
  market: {
    snapshot(): Promise<PluginMarketSnapshot>;
    detail(id: string): Promise<PluginMarketDetail>;
    install(
      id: string,
      options: PluginMarketInstallOptions,
      prompt: GhostInstallConsentPrompt,
      assertCurrent: () => void,
      assertScope: () => void,
    ): Promise<PluginMarketInstallResult | void>;
  };
  setEnabled(
    id: string,
    enabled: boolean,
    approval: string,
    assertCurrent: () => void,
  ): Promise<void>;
  uninstall(id: string, approval: string, assertCurrent: () => void): Promise<void>;
  installFile?(
    peer: string,
    attachment: string,
    target: string | undefined,
    approval: string | undefined,
    prompt: GhostInstallConsentPrompt,
    /** Owner/peer/cancellation only; the installer binds approval under its lock. */
    assertScope: () => void,
  ): Promise<void>;
}
const invalid = (): never => {
  throw new RemoteResourceRegistryError('INVALID_PARAMS', 'Invalid plugin management request');
};
const unavailable = (): never => {
  throw new RemoteResourceRegistryError(
    'NOT_FOUND',
    'Plugin management request is no longer available',
  );
};
const str = (v: unknown, max = 256): string =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : invalid();
const approval = (v: unknown): string =>
  isGhostInstallApprovalToken(v) ? (v as string) : invalid();

/** Project display metadata; mutations use Host-owned instance identity, never the displayed path. */
export function projectManagedGhost(g: InstalledGhost): InstalledGhost {
  return {
    manifest: g.manifest,
    dir: g.dir,
    instanceKey: installedGhostStoragePart(g),
    namespace: g.namespace,
    namespaceState: g.namespaceState,
    enabled: g.enabled,
    approval: g.approval,
    trust: g.trust,
    iconDataUrl: g.iconDataUrl,
    builtin: g.builtin,
    retirement: g.retirement,
    taskCapabilityApproved: g.taskCapabilityApproved,
    targetCapabilityApproved: g.targetCapabilityApproved,
    oauthScopeStale: g.oauthScopeStale,
    oauthAuthorizationExpired: g.oauthAuthorizationExpired,
  };
}

/** Per-controller receipts reuse the installer; permission prompts wait outside its lock. */
export class RemotePluginManagement {
  private readonly operations = new Map<string, Operation>();
  // A browsed directory is a transient scope, like the local picker. Do not add a task or recent project.
  private readonly browsedProjects = new Map<string, { project: RemotePluginProject; current(): boolean }>();
  private readonly inFlight = new Set<Promise<void>>();
  constructor(private readonly deps: RemotePluginManagementDeps) {}
  activeCount(): number {
    return this.inFlight.size;
  }
  async drain(): Promise<void> {
    await Promise.allSettled(this.inFlight);
  }
  private find(id: string): InstalledGhost {
    return this.deps.list().find((g) => installedGhostStoragePart(g) === id) ?? unavailable();
  }
  private operation(peer: string, id: string): Operation {
    const op = this.operations.get(id);
    if (!op || op.peer !== peer || !op.visible()) return unavailable();
    return op;
  }
  private assertScope(op: Operation): void {
    if (!op.current() || op.abort.signal.aborted) return unavailable();
  }
  private async confirmAgentWrite(op: Operation, uninstallTarget?: PluginUninstallConfirmation) {
    const confirmation = new Promise<boolean>(resolve => {
      op.receipt = {
        operationId: op.receipt.operationId, phase: 'confirmation', writeConfirmationId: randomUUID(),
        ...(uninstallTarget ? { uninstallTarget } : {}),
      };
      op.answer = resolve;
    });
    const timeout = setTimeout(() => op.answer?.(false), AGENT_PLUGIN_OPERATION_TIMEOUT_MS);
    timeout.unref?.();
    return confirmation.finally(() => clearTimeout(timeout));
  }
  private async project(id: string, peer: string): Promise<RemotePluginProject> {
    const browsed = this.browsedProjects.get(peer);
    if (browsed?.project.id === id && browsed.current() && this.deps.projects?.resolve) {
      const resolved = await this.deps.projects.resolve(browsed.project.workdir);
      if (!browsed.current() || resolved.id !== id) return unavailable();
      return resolved;
    }
    return (
      (await this.deps.projects?.list())?.find((project) => project.id === id) ?? unavailable()
    );
  }
  private projectState(projectId: string, workdir: string): PluginManagementProjectState {
    const disabled = [...new Set(this.deps.projects!.disabled(workdir))].sort();
    const visible = new Set(this.deps.list().map(installedGhostStoragePart));
    return {
      projectId,
      revision: createHash('sha256').update(JSON.stringify(disabled)).digest('hex'),
      disabled: disabled.filter((id) => visible.has(id)),
    };
  }
  private prune(): void {
    for (const [peer, selection] of this.browsedProjects) {
      if (!selection.current()) this.browsedProjects.delete(peer);
    }
    for (const [id, op] of this.operations) {
      if (!op.visible()) {
        op.abort.abort();
        op.answer?.(false);
        clearTimeout(op.timer);
        this.operations.delete(id);
      } else if (!op.current() && ['running', 'confirmation'].includes(op.receipt.phase)) {
        // A lost connection invalidates further writes, but a reconnect must still
        // be able to query whether the original request actually committed.
        op.abort.abort();
        op.answer?.(false);
      }
    }
  }
  invalidate(): void {
    this.prune();
  }
  async invoke(
    peer: string,
    request: RemoteActionInvokeRequest,
  ): Promise<RemoteActionInvokeResponse> {
    if (isSharedTaskPeer(peer) || isProviderSharePeer(peer)) return unavailable();
    this.prune();
    const input = request.input ?? {};
    const result = (value: unknown): RemoteActionInvokeResponse => ({ effects: [], result: value });
    if (request.actionId === 'management:snapshot') {
      if (input.read === 'capabilities' && Object.keys(input).length === 1) {
        if (!this.deps.capture(peer)()) return unavailable();
        return result({
          ...(this.deps.agentOperation ? { agentPluginManagement: true, agentPluginWriteReceipts: true } : {}),
          ...(this.deps.prepareAgentPluginUninstall ? { agentPluginUninstall: true } : {}),
        });
      }
      if (Object.keys(input).length) return invalid();
      const current = this.deps.capture(peer);
      if (!current()) return unavailable();
      const [market, projects] = await Promise.all([
        this.deps.market.snapshot(),
        this.deps.projects?.list(),
      ]);
      if (!current()) return unavailable();
      const browsed = this.browsedProjects.get(peer)?.project;
      const scopeProjects = browsed && projects
        ? [browsed, ...projects.filter((project) => project.id !== browsed.id)]
        : projects;
      return result({
        version: 1,
        ghosts: this.deps.list().map(projectManagedGhost),
        market,
        ...(this.deps.preferences ? { hostPreferences: true } : {}),
        ...(this.deps.settingsPage ? { settingsPage: true } : {}),
        ...(scopeProjects ? { projects: scopeProjects.map(({ id, name, path }) => ({ id, name, ...(path ? { path } : {}) })) } : {}),
        ...(this.deps.projects?.resolve ? { projectBrowse: true } : {}),
      });
    }
    if (request.actionId === 'management:project-select') {
      if (Object.keys(input).some((key) => key !== 'path')) return invalid();
      if (!this.deps.projects?.resolve) return unavailable();
      const current = this.deps.capture(peer);
      if (!current()) return unavailable();
      const project = await this.deps.projects.resolve(str(input.path, 32768));
      if (!current()) return unavailable();
      this.browsedProjects.set(peer, { project, current });
      return result({ id: project.id, name: project.name, path: project.path });
    }
    if (
      request.actionId === 'management:preferences' ||
      request.actionId === 'management:preferences-set'
    ) {
      const settings = this.deps.preferences;
      if (
        !settings ||
        !request.resourceRef?.id ||
        Object.keys(input).some(
          (key) =>
            ![
              'expectedInstalledApproval',
              'expectedRevision',
              'kind',
              'patch',
              'visible',
            ].includes(key),
        )
      )
        return invalid();
      const id = str(request.resourceRef.id);
      const expected = approval(input.expectedInstalledApproval);
      const current = this.deps.capture(peer);
      const assertCurrent = () => {
        const ghost = this.find(id);
        if (!current() || !ghost.enabled || ghostInstallApprovalToken(ghost.approval) !== expected)
          return unavailable();
      };
      assertCurrent();
      const ghost = this.find(id);
      const value =
        request.actionId === 'management:preferences'
          ? settings.read(id, ghost)
          : await settings.update(id, ghost, input, assertCurrent);
      assertCurrent();
      return result(value);
    }
    if (request.actionId === 'management:project-state') {
      if (Object.keys(input).some((key) => key !== 'projectId')) return invalid();
      const current = this.deps.capture(peer);
      if (!current()) return unavailable();
      const project = await this.project(str(input.projectId), peer);
      if (!current()) return unavailable();
      return result(this.projectState(project.id, project.workdir));
    }
    if (request.actionId === 'management:market-detail') {
      if (Object.keys(input).some((k) => k !== 'pluginId')) return invalid();
      const current = this.deps.capture(peer);
      if (!current()) return unavailable();
      const detail = await this.deps.market.detail(str(input.pluginId, 1024));
      if (!current()) return unavailable();
      return result(detail);
    }
    if (request.actionId === 'management:agent-plugin') {
      if (!this.deps.agentOperation) {
        throw new RemoteResourceRegistryError('UNSUPPORTED_CAPABILITY', '请更新目标电脑上的 OLUME。');
      }
      if (Object.keys(input).some(key => !['ghostId', 'namespace', 'request'].includes(key))) return invalid();
      const id = str(input.ghostId, 32);
      const namespace = input.namespace === null ? null : str(input.namespace, 128);
      const parsed = agentPluginOperationSchema.safeParse(input.request);
      if (!parsed.success) return invalid();
      if (isAgentWrite(parsed.data)) return invalid();
      const current = this.deps.capture(peer);
      if (!current()) return unavailable();
      const matches = this.deps.list().filter(ghost =>
        ghost.manifest.id === id && ghost.namespace === namespace && ghost.namespaceState === 'confirmed');
      if (!current() || matches.length !== 1) return unavailable();
      const ghost = matches[0]!;
      const reply = await this.deps.agentOperation(ghost, parsed.data, current);
      if (!current()) return unavailable();
      return result(parsed.data.kind === 'inspect' && reply.ok === true
        ? { ...reply, instanceId: installedGhostStoragePart(ghost), approval: ghostInstallApprovalToken(ghost.approval) }
        : reply);
    }
    if (request.actionId === 'management:operation') {
      if (Object.keys(input).some((k) => k !== 'operationId')) return invalid();
      return result(this.operation(peer, str(input.operationId)).receipt);
    }
    if (request.actionId === 'management:answer') {
      if (
        Object.keys(input).some((k) => !['operationId', 'requestId', 'confirmed', 'interruptEngineTurns'].includes(k)) ||
        typeof input.confirmed !== 'boolean' ||
        (input.interruptEngineTurns !== undefined && input.interruptEngineTurns !== true)
      )
        return invalid();
      const op = this.operation(peer, str(input.operationId));
      if (!op.answer || (op.receipt.consent?.requestId ?? op.receipt.writeConfirmationId) !== input.requestId) return unavailable();
      this.assertScope(op);
      const requiresInterruption = (op.receipt.consent?.runningEngineTurnCount ?? 0) > 0;
      const answer = op.answer;
      delete op.answer;
      delete op.receipt.consent;
      delete op.receipt.writeConfirmationId;
      delete op.receipt.uninstallTarget;
      op.receipt.phase = 'running';
      answer(input.confirmed && (!requiresInterruption || input.interruptEngineTurns === true));
      return result(op.receipt);
    }
    if (request.actionId === 'management:cancel') {
      if (Object.keys(input).some((k) => k !== 'operationId')) return invalid();
      const op = this.operation(peer, str(input.operationId));
      // A committed result stays committed; cancellation cannot undo an installation.
      if (op.receipt.phase === 'running' || op.receipt.phase === 'confirmation') {
        op.abort.abort();
        op.answer?.(false);
      }
      return result(op.receipt);
    }
    if (request.actionId !== 'management:begin') return invalid();
    if (
      Object.keys(input).some(
        (k) =>
          ![
            'operationId',
            'agentRequest',
            'uiConsentVersion',
            'kind',
            'pluginId',
            'expectedReleaseId',
            'expectedInstalledApproval',
            'expectedManifest',
            'attachment',
            'projectId',
            'expectedProjectRevision',
          ].includes(k),
      )
    )
      return invalid();
    const id = str(input.operationId, 128);
    const kind = str(input.kind, 32);
    if (!['install', 'enable', 'disable', 'uninstall', 'install-file', 'agent-write'].includes(kind))
      return invalid();
    const agentUninstall = kind === 'agent-write' ? agentPluginUninstallRequestSchema.safeParse(input.agentRequest).data : undefined;
    const agentRequest = kind === 'agent-write' && !agentUninstall ? agentPluginOperationSchema.safeParse(input.agentRequest) : undefined;
    if (kind === 'agent-write' ?
      (agentUninstall
        ? (!this.deps.prepareAgentPluginUninstall || request.resourceRef !== undefined ||
            Object.keys(input).some(key => !['operationId', 'kind', 'agentRequest'].includes(key)))
        : (!this.deps.agentOperation || !agentRequest?.success || !isAgentWrite(agentRequest.data))) :
      input.agentRequest !== undefined) return invalid();
    if (input.uiConsentVersion !== undefined && (input.uiConsentVersion !== 1 || kind !== 'install')) return invalid();
    const projectId = input.projectId === undefined ? undefined : str(input.projectId);
    const projectRevision =
      input.expectedProjectRevision === undefined ? undefined : str(input.expectedProjectRevision);
    if (
      projectId
        ? !projectRevision || !['enable', 'disable'].includes(kind)
        : projectRevision !== undefined
    )
      return invalid();
    const target = request.resourceRef?.id;
    const fingerprint = createHash('sha256').update(JSON.stringify([target ?? null, input])).digest('hex');
    const previous = this.operations.get(id);
    if (previous) {
      if (previous.peer !== peer || previous.fingerprint !== fingerprint || !previous.visible())
        return unavailable();
      return result(previous.receipt);
    }
    const installedApproval =
      input.expectedInstalledApproval === undefined
        ? undefined
        : approval(input.expectedInstalledApproval);
    let ghost: InstalledGhost | undefined;
    if (target) {
      ghost = this.find(target);
      if (installedApproval !== ghostInstallApprovalToken(ghost.approval)) return unavailable();
    } else if (!agentUninstall && !['install', 'install-file'].includes(kind)) return invalid();
    const pluginId = kind === 'install' ? str(input.pluginId, 1024) : undefined;
    const releaseId = kind === 'install' ? str(input.expectedReleaseId, 1024) : undefined;
    if (kind === 'install-file' && (!this.deps.installFile || typeof input.attachment !== 'string'))
      return invalid();
    if (
      this.operations.size >= 128 ||
      [...this.operations.values()].filter(
        (op) => op.peer === peer && ['running', 'confirmation'].includes(op.receipt.phase),
      ).length >= 8
    )
      return unavailable();
    const current = this.deps.capture(peer);
    if (!current()) return unavailable();
    const visible = this.deps.captureReceipt(peer);
    const settingReceiptVisible = () => {
      if (!visible()) return false;
      if (agentRequest?.data?.kind !== 'settings') return true;
      const installed = this.deps.list().find(item => installedGhostStoragePart(item) === target);
      return !!installed?.enabled && installed.approval.state === 'approved' &&
        ghostInstallApprovalToken(installed.approval) === installedApproval;
    };
    const op: Operation = {
      peer,
      fingerprint,
      current,
      visible: settingReceiptVisible,
      abort: new AbortController(),
      receipt: { operationId: id, phase: 'running' },
      timer: setTimeout(() => {
        op.abort.abort();
        op.answer?.(false);
        this.operations.delete(id);
      }, 15 * 60_000 + (kind === 'agent-write' ? GHOST_PIPE_CALL_MAX_TOTAL_MS : 0)),
    };
    op.timer.unref?.();
    this.operations.set(id, op);
    const assertCurrent = () => {
      this.assertScope(op);
      if (target && ghostInstallApprovalToken(this.find(target).approval) !== installedApproval)
        return unavailable();
    };
    const prompt: GhostInstallConsentPrompt = (facts) => {
      assertCurrent();
      const requestId = randomUUID();
      op.receipt = { operationId: id, phase: 'confirmation', consent: { ...facts, requestId } };
      return new Promise((resolve) => {
        const cancel = () => {
          delete op.answer;
          delete op.receipt.consent;
          resolve(false);
        };
        op.abort.signal.addEventListener('abort', cancel, { once: true });
        op.answer = (accepted) => {
          op.abort.signal.removeEventListener('abort', cancel);
          if (!op.current() || op.abort.signal.aborted) return resolve(false);
          resolve(accepted);
        };
      });
    };
    const work = (async () => {
      try {
        assertCurrent();
        switch (kind) {
          case 'agent-write': {
            if (agentUninstall) {
              const prepared = this.deps.prepareAgentPluginUninstall!(agentUninstall.target, assertCurrent);
              if (!prepared.ok) {
                op.receipt = { operationId: id, phase: 'failed', value: prepared };
                return;
              }
              if (!await this.confirmAgentWrite(op, prepared.target)) {
                throw Object.assign(new Error('Uninstall cancelled'), { code: 'MUTATION_CANCELLED' });
              }
              await prepared.commit(assertCurrent);
              op.receipt = { operationId: id, phase: 'succeeded', value: {
                status: 'uninstalled', ...prepared.target,
              } };
              return;
            }
            const request = agentRequest!.data!;
            if (request.kind === 'automation-host') {
              const confirmed = await this.confirmAgentWrite(op);
              assertCurrent();
              if (!confirmed) throw Object.assign(new Error('Selection cancelled'), { code: 'MUTATION_CANCELLED' });
            }
            const value = await this.deps.agentOperation!(ghost!, request, () => {
              try { assertCurrent(); return true; } catch { return false; }
            }, op.visible);
            op.receipt = { operationId: id, phase: value.ok === true ? 'succeeded' : 'failed', value };
            return;
          }
          case 'install': {
            const previousVersion = ghost?.manifest.version;
            const outcome = await this.deps.market.install(
              pluginId!,
              {
                expectedReleaseId: releaseId!,
                allowSourceReplacement: false,
                ...(installedApproval ? { expectedInstalledApproval: installedApproval } : {}),
                ...(input.expectedManifest
                  ? { expectedManifest: input.expectedManifest as PluginMarketDetail['manifest'] }
                  : {}),
              },
              prompt,
              assertCurrent,
              // The installer owns approval checks; this guard survives its directory swap.
              () => this.assertScope(op),
            );
            if (previousVersion !== undefined && outcome?.ghost) {
              const installed = outcome.ghost;
              const installedVersion = installed.manifest.version;
              const observed = await this.deps.agentOperation?.(
                installed, { kind: 'inspect', observeRuntime: true },
                () => op.current() && !op.abort.signal.aborted,
              ).catch(() => undefined);
              op.receipt = {
                operationId: id, phase: 'succeeded',
                value: {
                  status: 'update-committed', ghost_id: installed.manifest.id, ...deliveryNamespaceFields(installed),
                  plugin_id: pluginId, release_id: releaseId,
                  previous_version: previousVersion, installed_version: installedVersion,
                  loaded_version: observed?.ok === true && observed.loaded_version === installedVersion ? installedVersion : null,
                },
              };
              return;
            }
            break;
          }
          case 'install-file':
            await this.deps.installFile!(
              peer,
              str(input.attachment, 2048),
              target,
              installedApproval,
              prompt,
              // The native update transaction checks the old approval itself. Its
              // commit hook runs after the directory swap, when that receipt no
              // longer describes the staged package; re-reading it would roll
              // back our own update. Keep owner/peer/cancellation fencing active.
              () => this.assertScope(op),
            );
            break;
          case 'enable':
          case 'disable':
            if (projectId) {
              const project = await this.project(projectId, peer);
              const assertProjectCurrent = () => {
                assertCurrent();
                if (this.projectState(projectId, project.workdir).revision !== projectRevision)
                  return unavailable();
                // Project exceptions can never enable a globally disabled plugin.
                if (kind === 'enable' && !this.find(target!).enabled) return unavailable();
              };
              assertProjectCurrent();
              this.deps.projects!.setDisabled(
                project.workdir,
                target!,
                kind === 'disable',
                assertProjectCurrent,
              );
            } else {
              await this.deps.setEnabled(
                target!,
                kind === 'enable',
                installedApproval!,
                assertCurrent,
              );
            }
            break;
          case 'uninstall':
            await this.deps.uninstall(target!, installedApproval!, assertCurrent);
            break;
        }
        // The authoritative result wins after commit, even if the view was cancelled meanwhile.
        op.receipt = { operationId: id, phase: 'succeeded' };
      } catch (error) {
        const code =
          extractIpcError(error)?.code ??
          (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'INTERNAL');
        op.receipt = {
          operationId: id,
          phase:
            op.abort.signal.aborted || code === 'MUTATION_CANCELLED' || code === 'SETUP_CANCELLED'
              ? 'cancelled'
              : 'failed',
          errorCode: code,
        };
      } finally {
        delete op.answer;
      }
    })();
    this.inFlight.add(work);
    const forget = () => this.inFlight.delete(work);
    void work.then(forget, forget);
    return result(op.receipt);
  }
}
