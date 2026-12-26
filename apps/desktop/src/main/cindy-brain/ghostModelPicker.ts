import { randomUUID } from 'node:crypto';
import { ghostCindyModelActionApproved, type InstalledGhost } from '../../shared/ghost.js';
import {
  findMatchingDecisionPickerItem,
  isPluginDecisionModelPickerChoice,
  isPluginDecisionModelPickerExtraOptions,
  isPluginDecisionModelPickerInitial,
  toDecisionModelSelection,
  type PluginDecisionModelPickerChoice,
  type PluginDecisionModelPickerExtraOption,
  type PluginDecisionModelPickerInitial,
  type PluginDecisionModelPickerItem,
  type PluginDecisionModelPickerPresentation,
  type PluginDecisionModelPickerResult,
} from '../../shared/pluginModelPicker.js';

export interface PluginModelPickerTarget {
  id: string | number;
  supportsRemoteRoutes?: boolean;
  supportsDecisionPicker?: boolean;
  allowClear?: boolean;
  isCurrent?(): boolean;
  sendDecision?(request: PluginDecisionModelPickerPresentation, cancel: () => void): boolean;
  updateDecision?(request: PluginDecisionModelPickerPresentation): void;
  dismiss(requestId: string): void;
}

interface PendingDecision {
  kind: 'decisions';
  request: PluginDecisionModelPickerPresentation;
  target: PluginModelPickerTarget;
  allowRemote: boolean;
  extraOptionIds: ReadonlySet<string>;
  models: PluginDecisionModelPickerItem[];
  current(): boolean;
  finish(result: PluginDecisionModelPickerResult): void;
}

export class GhostModelPicker {
  private pending?: PendingDecision;

  constructor(
    private readonly deps: {
      getGhost(id: string): InstalledGhost | null;
      installation(id: string): string | null;
      target(ghostId: string, mobilePageId?: string): PluginModelPickerTarget | null;
      listLocalDecisionModels?(): PluginDecisionModelPickerItem[];
      listRemoteDecisionModels?(agentDeviceId?: string): Promise<PluginDecisionModelPickerItem[]>;
      timeoutMs?: number;
      now?(): number;
    },
  ) {}

  async requestDecision(
    ghostId: string,
    raw: unknown = {},
    isCurrent = () => true,
    signal?: AbortSignal,
    pageTarget?: PluginModelPickerTarget,
  ): Promise<PluginDecisionModelPickerResult> {
    const fail = (
      errorCode: Extract<PluginDecisionModelPickerResult, { ok: false }>['errorCode'],
      message: string,
    ): PluginDecisionModelPickerResult => ({ ok: false, errorCode, message });
    const ghost = this.deps.getGhost(ghostId),
      installation = this.deps.installation(ghostId);
    const current = () =>
      isCurrent() &&
      !signal?.aborted &&
      installation !== null &&
      this.deps.installation(ghostId) === installation &&
      ghostCindyModelActionApproved(this.deps.getGhost(ghostId), 'decisions');
    if (!ghostCindyModelActionApproved(ghost, 'decisions') || !current())
      return fail('PERMISSION_DENIED', 'Plugin is not approved to use decision models');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return fail('INVALID_REQUEST', 'Invalid decision model picker options');
    const options = raw as Record<string, unknown>;
    const allowRemote = options.allowRemote === undefined ? true : options.allowRemote;
    if (
      Object.keys(options).some((k) => !['initial', 'allowRemote', 'extraOptions', 'mobilePageId'].includes(k)) ||
      typeof allowRemote !== 'boolean' ||
      (options.initial !== undefined && !isPluginDecisionModelPickerInitial(options.initial)) ||
      (!!(options.initial as PluginDecisionModelPickerInitial | undefined)?.agentDeviceId && allowRemote !== true) ||
      (options.extraOptions !== undefined && !isPluginDecisionModelPickerExtraOptions(options.extraOptions)) ||
      (options.mobilePageId !== undefined &&
        (typeof options.mobilePageId !== 'string' ||
          !options.mobilePageId ||
          options.mobilePageId.length > 128))
    )
      return fail('INVALID_REQUEST', 'Invalid decision model picker options');
    if (this.pending) return fail('BUSY', 'A model picker is already open');
    const now = this.deps.now?.() ?? Date.now();
    let target: PluginModelPickerTarget | null;
    try {
      target = pageTarget ?? this.deps.target(ghostId, options.mobilePageId as string | undefined);
    } catch {
      target = null;
    }
    if (!target || target.supportsDecisionPicker !== true || !target.sendDecision)
      return fail('UNAVAILABLE', 'Decision model picker is not available on this page');
    if ((options.initial as PluginDecisionModelPickerInitial | undefined)?.agentDeviceId && target.supportsRemoteRoutes !== true)
      return fail('UNAVAILABLE', 'Update OLUME on the controller to edit a remote model selection');
    const requestCurrent = () => current() && (target.isCurrent?.() ?? true);
    let localModels: PluginDecisionModelPickerItem[] = [];
    try {
      localModels = this.deps.listLocalDecisionModels ? this.deps.listLocalDecisionModels() : [];
    } catch {
      localModels = [];
    }
    const rawExtra = (options.extraOptions as PluginDecisionModelPickerExtraOption[] | undefined) ?? [];
    const extraOptions = rawExtra.map((item) => {
      const description = typeof item.description === 'string' ? item.description.trim() : '';
      return {
        id: item.id.trim(),
        label: item.label.trim(),
        ...(description ? { description } : {}),
        selected: item.selected === true,
      };
    });
    const extraOptionIds = new Set(extraOptions.map((item) => item.id));
    const remoteEnabled = allowRemote === true && typeof this.deps.listRemoteDecisionModels === 'function';
    const initialInput = options.initial as PluginDecisionModelPickerInitial | undefined;
    const normalizedInitial: PluginDecisionModelPickerInitial | undefined = initialInput
      ? {
          model: initialInput.model.trim(),
          ...(initialInput.providerId ? { providerId: initialInput.providerId.trim() } : {}),
          ...(initialInput.agentDeviceId ? { agentDeviceId: initialInput.agentDeviceId } : {}),
        }
      : undefined;
    const request: PluginDecisionModelPickerPresentation = {
      kind: 'decisions',
      requestId: randomUUID(),
      ghostId,
      ghostName: ghost!.manifest.name,
      ...(allowRemote === true ? { allowRemote: true } : {}),
      ...(normalizedInitial ? { initial: normalizedInitial } : {}),
      ...(extraOptions.length ? { extraOptions } : {}),
      models: [...localModels],
      ...(remoteEnabled ? { remoteLoading: true } : {}),
      expiresAt: now + (this.deps.timeoutMs ?? 90_000),
    };
    return new Promise((resolve) => {
      const cancel = () => finish(fail('CANCELLED', 'Model selection was cancelled'));
      const timer = setTimeout(cancel, this.deps.timeoutMs ?? 90_000);
      const finish = (result: PluginDecisionModelPickerResult) => {
        if (this.pending?.request.requestId !== request.requestId) return;
        this.pending = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        try {
          target.dismiss(request.requestId);
        } catch {
        }
        resolve(result);
      };
      const pendingEntry: PendingDecision = {
        kind: 'decisions',
        request,
        target,
        allowRemote,
        extraOptionIds,
        models: [...localModels],
        current: requestCurrent,
        finish,
      };
      this.pending = pendingEntry;
      signal?.addEventListener('abort', cancel, { once: true });
      let opened = false;
      try {
        opened = target.sendDecision!(request, cancel);
      } catch {
        opened = false;
      }
      if (!opened) {
        finish(fail('UNAVAILABLE', 'The model picker could not be opened'));
        return;
      }
      if (!requestCurrent()) {
        cancel();
        return;
      }
      if (remoteEnabled && this.deps.listRemoteDecisionModels) {
        void this.deps.listRemoteDecisionModels().then(
          (remoteModels) => {
            if (this.pending !== pendingEntry) return;
            if (!requestCurrent()) {
              cancel();
              return;
            }
            let refreshedLocal: PluginDecisionModelPickerItem[] = [];
            try {
              if (this.deps.listLocalDecisionModels) refreshedLocal = this.deps.listLocalDecisionModels();
            } catch {
            }
            const merged = [...refreshedLocal, ...remoteModels];
            pendingEntry.models = merged;
            const updated: PluginDecisionModelPickerPresentation = {
              ...pendingEntry.request,
              models: merged,
              remoteLoading: false,
            };
            pendingEntry.request = updated;
            try {
              target.updateDecision?.(updated);
            } catch {
            }
          },
          () => {
            if (this.pending !== pendingEntry) return;
            if (!requestCurrent()) {
              cancel();
              return;
            }
            const updated: PluginDecisionModelPickerPresentation = {
              ...pendingEntry.request,
              remoteLoading: false,
            };
            pendingEntry.request = updated;
            try {
              target.updateDecision?.(updated);
            } catch {
            }
          },
        );
      }
    });
  }

  async resolve(
    senderId: string | number,
    requestId: string,
    route: unknown,
    options?: { cleared?: boolean; decisionChoice?: unknown; replyCurrent?: () => boolean },
  ): Promise<{ handled: boolean; accepted: boolean }> {
    if (options?.replyCurrent?.() === false) return { handled: false, accepted: false };
    const pending = this.pending;
    if (!pending || pending.request.requestId !== requestId || pending.target.id !== senderId)
      return { handled: false, accepted: false };
    if (!pending.current()) {
      pending.finish({
        ok: false,
        errorCode: 'PERMISSION_DENIED',
        message: 'Plugin or account changed',
      });
      return { handled: true, accepted: false };
    }
    if (options?.cleared === true) {
      if (route !== null || options.decisionChoice !== undefined || pending.target.allowClear !== true) {
        return { handled: true, accepted: false };
      }
      pending.finish({ ok: true, selection: null, cleared: true });
      return { handled: true, accepted: true };
    }
    if (route === null && options?.decisionChoice === undefined) {
      pending.finish({
        ok: false,
        errorCode: 'CANCELLED',
        message: 'Model selection was cancelled',
      });
      return { handled: true, accepted: true };
    }
    if (route !== null || !isPluginDecisionModelPickerChoice(options?.decisionChoice)) {
      return { handled: true, accepted: false };
    }
    const choice: PluginDecisionModelPickerChoice = options.decisionChoice;
    if (choice.kind === 'extra') {
      if (!pending.extraOptionIds.has(choice.id)) {
        return { handled: true, accepted: false };
      }
      pending.finish({ ok: true, selection: null, extraOptionId: choice.id });
      return { handled: true, accepted: true };
    }
    if (choice.agentDeviceId && !pending.allowRemote) {
      return { handled: true, accepted: false };
    }
    const listed = findMatchingDecisionPickerItem(pending.models, choice);
    if (!listed) return { handled: true, accepted: false };
    if (choice.agentDeviceId) {
      let verified: PluginDecisionModelPickerItem | undefined = listed;
      if (this.deps.listRemoteDecisionModels) {
        let liveRemote: PluginDecisionModelPickerItem[] = [];
        try {
          liveRemote = await this.deps.listRemoteDecisionModels(choice.agentDeviceId);
        } catch {
          liveRemote = [];
        }
        if (this.pending !== pending || options?.replyCurrent?.() === false) return { handled: false, accepted: false };
        if (!pending.current()) {
          pending.finish({
            ok: false,
            errorCode: 'PERMISSION_DENIED',
            message: 'Plugin or account changed',
          });
          return { handled: true, accepted: false };
        }
        verified = findMatchingDecisionPickerItem(liveRemote, choice);
      }
      if (!verified || verified.source !== listed.source || verified.shared !== listed.shared || verified.subscription !== listed.subscription) return { handled: true, accepted: false };
      pending.finish({ ok: true, selection: toDecisionModelSelection(verified) });
      return { handled: true, accepted: true };
    }
    let pool: readonly PluginDecisionModelPickerItem[];
    if (this.deps.listLocalDecisionModels) {
      try {
        pool = this.deps.listLocalDecisionModels();
      } catch {
        pool = [];
      }
    } else {
      pool = pending.models.filter((item) => !item.agentDeviceId);
    }
    const matched = findMatchingDecisionPickerItem(pool, choice);
    if (!matched || matched.source !== listed.source || matched.subscription !== listed.subscription) return { handled: true, accepted: false };
    pending.finish({ ok: true, selection: toDecisionModelSelection(matched) });
    return { handled: true, accepted: true };
  }

  cancel(ghostId?: string): void {
    if (this.pending && (ghostId === undefined || this.pending.request.ghostId === ghostId))
      this.pending.finish({
        ok: false,
        errorCode: 'CANCELLED',
        message: 'Model selection was cancelled',
      });
  }
}
