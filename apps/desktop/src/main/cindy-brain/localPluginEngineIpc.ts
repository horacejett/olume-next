import type { IpcMainInvokeEvent } from 'electron';

import {
  PLUGIN_ENGINE_NAME_MAX,
  isPluginEngineEffort,
  type PluginEnginePrefsInput,
  PLUGIN_ENGINES_INVOKE,
  PLUGIN_ENGINES_PUSH,
  isPureHostRoutedPluginEngine,
  pluginEngineProviderId,
  type LocalPluginEngineAccountView,
  type PluginEngineView,
} from '../../shared/pluginEngines.js';
import { isDataOwnerPushStamp, type DataOwnerPushStamp } from '../../shared/dataOwnerPush.js';
import {
  onPluginEnginePrefsChanged,
  readPluginEnginePrefs,
  updatePluginEnginePrefs,
} from '../maker-host/plugin-engine-prefs-store.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import {
  cancelPluginHarnessAccountLogin,
  getPluginHarnessRegistry,
  loginPluginHarnessAccount,
  readPluginHarnessAccountStatus,
  requestPluginHarnessRefresh,
  type PluginHarness,
} from './pluginHarnesses.js';

interface LocalEngineIpcDeps {
  register(channel: string, handler: (event: IpcMainInvokeEvent, key?: unknown) => unknown): void;
  assertTrustedSender(event: IpcMainInvokeEvent): void;
  captureOwner(stamp?: DataOwnerPushStamp): () => boolean;
  isApprovedAntigravity(ghostId: string, harnessId: string): boolean;
  broadcast(channel: string, payload: PluginEngineView[]): void;
  openExternal(url: string): Promise<void>;
}

function standaloneLocalEngines(
  harnesses: readonly PluginHarness[],
  isApprovedAntigravity: LocalEngineIpcDeps['isApprovedAntigravity'],
): PluginEngineView[] {
  return harnesses.flatMap((engine): PluginEngineView[] => {
    const models = engine.models ?? [];
    if (isPureHostRoutedPluginEngine({ ...engine, models })) return [];
    const settings = readPluginEnginePrefs(engine.key);
    const declared = engine.name;
    const listed = models.map(({ name, ...value }) => {
      const model = { ...value, displayName: name };
      const effort = settings.modelEfforts?.[model.id];
      return effort && model.efforts?.includes(effort)
        ? { ...model, defaultEffort: effort, declaredDefaultEffort: model.defaultEffort ?? null }
        : model;
    });
    const off = settings.disabledModels?.length ? new Set(settings.disabledModels) : null;
    const disabledModels = off ? listed.filter((model) => off.has(model.id)) : [];
    const customName = settings.name && settings.name !== declared ? settings.name : undefined;
    return [{
      key: engine.key,
      providerId: pluginEngineProviderId(engine.key),
      ghostId: engine.ghostId,
      harnessId: engine.harnessId,
      name: customName ?? declared,
      ...(isApprovedAntigravity(engine.ghostId, engine.harnessId) ? { harnessBrand: 'antigravity' as const } : {}),
      description: engine.description,
      iconDataUrl: engine.iconDataUrl,
      availability: settings.suspended ? { state: 'unavailable', reason: 'suspended' } : engine.availability,
      models: off ? listed.filter(model => !off.has(model.id)) : listed,
      ...(off ? { defaultModelAllowed: false } : {}),
      ...(settings.hidden ? { hidden: true as const } : {}),
      ...(settings.suspended ? { suspended: true as const } : {}),
      ...(customName ? { declaredName: declared } : {}),
      ...(disabledModels.length > 0 ? { disabledModels } : {}),
      ...(settings.modelEfforts ? { modelEfforts: settings.modelEfforts } : {}),
      accounts: engine.accounts,
      permissionModes: [],
      defaultPermissionMode: 'ask',
    }];
  });
}

// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.206 pluginEnginesIpc.
const PREFS_FIELDS = new Set(['key', 'name', 'hidden', 'suspended', 'models', 'modelEffort', 'ownerStamp']);

function parsePluginEnginePrefsInput(input: unknown): PluginEnginePrefsInput | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((field) => !PREFS_FIELDS.has(field))) return null;
  if (typeof value.key !== 'string' || !value.key || value.key.length > 200) return null;
  const request: PluginEnginePrefsInput = { key: value.key };
  if (value.name !== undefined) {
    if (value.name !== null && (typeof value.name !== 'string' || !value.name.trim()
      || value.name.trim().length > PLUGIN_ENGINE_NAME_MAX)) return null;
    request.name = value.name === null ? null : value.name.trim();
  }
  if (value.hidden !== undefined) {
    if (typeof value.hidden !== 'boolean') return null;
    request.hidden = value.hidden;
  }
  if (value.suspended !== undefined) {
    if (typeof value.suspended !== 'boolean') return null;
    request.suspended = value.suspended;
  }
  if (value.models !== undefined) {
    const models = value.models as { ids?: unknown; disabled?: unknown } | null;
    if (!models || typeof models !== 'object' || Array.isArray(models) || typeof models.disabled !== 'boolean'
      || !Array.isArray(models.ids) || models.ids.length === 0 || models.ids.length > 200
      || models.ids.some((id) => typeof id !== 'string' || !id || id.length > 256)) return null;
    request.models = { ids: [...new Set(models.ids as string[])], disabled: models.disabled };
  }
  if (value.modelEffort !== undefined) {
    const edit = value.modelEffort as { id?: unknown; effort?: unknown } | null;
    if (!edit || typeof edit !== 'object' || Array.isArray(edit) ||
        typeof edit.id !== 'string' || !edit.id.trim() || edit.id.length > 256 ||
        (edit.effort !== null && !isPluginEngineEffort(edit.effort))) return null;
    request.modelEffort = { id: edit.id, effort: edit.effort };
    if (!isDataOwnerPushStamp(value.ownerStamp)) return null;
  }
  if (Object.keys(request).length === 1) return null;
  if (value.ownerStamp !== undefined) {
    if (!isDataOwnerPushStamp(value.ownerStamp)) return null;
    request.ownerStamp = value.ownerStamp;
  }
  return request;
}

// Same continuation allowed by the official Antigravity CLI adapter.
const GOOGLE_VERIFICATION_CONTINUE = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';

function googleVerificationUrl(raw: string | undefined): string | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://accounts.google.com' || url.username || url.password || url.hash ||
        url.pathname !== '/v3/signin/continue' || url.searchParams.getAll('plt').length !== 1 ||
        !url.searchParams.get('plt') || url.searchParams.getAll('continue').length !== 1 ||
        url.searchParams.get('continue') !== GOOGLE_VERIFICATION_CONTINUE) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Main-only account operations for the engine's existing local login. */
export function registerLocalPluginEngineIpc(deps: LocalEngineIpcDeps): () => void {
  const requireEngine = (raw: unknown): PluginEngineView => {
    const engine = typeof raw === 'string' && raw.length <= 256
      ? standaloneLocalEngines(getPluginHarnessRegistry().list(), deps.isApprovedAntigravity).find(item => item.key === raw)
      : undefined;
    if (!engine) throwIpcError('NOT_FOUND', 'Plugin engine is not available');
    return engine;
  };
  const assertOwner = (stillCurrent: () => boolean) => {
    if (!stillCurrent()) throwIpcError('PRECONDITION_FAILED', 'The active account changed');
  };
  deps.register(PLUGIN_ENGINES_INVOKE.LIST, event => {
    deps.assertTrustedSender(event);
    assertOwner(deps.captureOwner());
    return standaloneLocalEngines(getPluginHarnessRegistry().list(), deps.isApprovedAntigravity);
  });
  deps.register(PLUGIN_ENGINES_INVOKE.SET_PREFS, async (event, input) => {
    deps.assertTrustedSender(event);
    const request = parsePluginEnginePrefsInput(input);
    if (!request?.ownerStamp) throwIpcError('INVALID_PARAMS', 'Invalid plugin engine settings request');
    const { key, ownerStamp, ...patch } = request;
    const current = deps.captureOwner(ownerStamp);
    const check = () => {
      assertOwner(current);
      const engine = requireEngine(key);
      const listed = [...engine.models, ...(engine.disabledModels ?? [])];
      if (patch.models?.disabled && patch.models.ids.some(id => !listed.some(model => model.id === id))) {
        throwIpcError('INVALID_PARAMS', 'Unknown plugin engine model');
      }
      if (patch.modelEffort?.effort) {
        const { id, effort } = patch.modelEffort;
        if (!listed.find(model => model.id === id)?.efforts?.includes(effort)) {
          throwIpcError('INVALID_PARAMS', 'The plugin does not offer this level for the model');
        }
      }
      return engine;
    };
    const engine = check();
    if (patch.name === (engine.declaredName ?? engine.name)) patch.name = null;
    await updatePluginEnginePrefs(key, patch, check);
    assertOwner(current);
    // As in pluginEnginesIpc, return the current view to the caller. Never reuse stale details.
    const updated = standaloneLocalEngines(getPluginHarnessRegistry().list(), deps.isApprovedAntigravity)
      .find(view => view.key === key);
    assertOwner(current);
    return updated ?? null;
  });
  deps.register(PLUGIN_ENGINES_INVOKE.REFRESH, (event, ghostId) => {
    deps.assertTrustedSender(event);
    assertOwner(deps.captureOwner());
    if (ghostId !== undefined && (typeof ghostId !== 'string' || ghostId.length > 200)) {
      throwIpcError('INVALID_PARAMS', 'Invalid plugin instance');
    }
    requestPluginHarnessRefresh(Date.now(), ghostId);
  });
  deps.register(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_STATUS, async (event, key): Promise<LocalPluginEngineAccountView | null> => {
    deps.assertTrustedSender(event);
    const current = deps.captureOwner();
    assertOwner(current);
    const engine = requireEngine(key);
    const account = await readPluginHarnessAccountStatus(engine.key);
    assertOwner(current);
    if (!account) return null;
    return {
      state: account.state,
      name: account.identity?.name,
      email: account.identity?.email,
      ...(googleVerificationUrl(account.verification?.url) ? { verificationRequired: true } : {}),
    };
  });
  deps.register(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_LOGIN, async (event, key) => {
    deps.assertTrustedSender(event);
    const current = deps.captureOwner();
    assertOwner(current);
    const engine = requireEngine(key);
    if (engine.availability.state !== 'available' ||
        !engine.accounts?.methods.some(method => method.kind === 'browser' && method.id === 'oauth-personal')) {
      throwIpcError('UNSUPPORTED_CAPABILITY', 'The available engine must support Google sign-in');
    }
    const answer = await loginPluginHarnessAccount(engine.key, undefined, 'oauth-personal');
    assertOwner(current);
    return answer;
  });
  deps.register(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_CANCEL, async (event, key) => {
    deps.assertTrustedSender(event);
    const current = deps.captureOwner();
    assertOwner(current);
    await cancelPluginHarnessAccountLogin(requireEngine(key).key, undefined);
    assertOwner(current);
  });
  deps.register(PLUGIN_ENGINES_INVOKE.LOCAL_ACCOUNT_VERIFY, async (event, key) => {
    deps.assertTrustedSender(event);
    const current = deps.captureOwner();
    assertOwner(current);
    const engine = requireEngine(key);
    const account = await readPluginHarnessAccountStatus(engine.key);
    assertOwner(current);
    const url = googleVerificationUrl(account?.verification?.url);
    if (!url) return false;
    await deps.openExternal(url);
    return true;
  });
  const registry = getPluginHarnessRegistry();
  const publish = (engines = registry.list()) => {
    const current = deps.captureOwner();
    if (!current()) return;
    const views = standaloneLocalEngines(engines, deps.isApprovedAntigravity);
    if (current()) deps.broadcast(PLUGIN_ENGINES_PUSH.CHANGED, views);
  };
  const offRegistry = registry.onChange(publish);
  const offPrefs = onPluginEnginePrefsChanged(publish);
  return () => { offRegistry(); offPrefs(); };
}
