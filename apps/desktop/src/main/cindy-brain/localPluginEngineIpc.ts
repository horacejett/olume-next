import type { IpcMainInvokeEvent } from 'electron';

import {
  PLUGIN_ENGINES_INVOKE,
  PLUGIN_ENGINES_PUSH,
  isPureHostRoutedPluginEngine,
  pluginEngineProviderId,
  type LocalPluginEngineAccountView,
  type PluginEngineView,
} from '../../shared/pluginEngines.js';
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
  captureOwner(): () => boolean;
  broadcast(channel: string, payload: PluginEngineView[]): void;
}

function standaloneLocalEngines(harnesses: readonly PluginHarness[]): PluginEngineView[] {
  return harnesses.flatMap((engine): PluginEngineView[] => {
    const models = engine.models ?? [];
    if (isPureHostRoutedPluginEngine({ ...engine, models })) return [];
    return [{
      key: engine.key,
      providerId: pluginEngineProviderId(engine.key),
      ghostId: engine.ghostId,
      harnessId: engine.harnessId,
      name: engine.name,
      description: engine.description,
      iconDataUrl: engine.iconDataUrl,
      availability: engine.availability,
      models: models.map(({ name, ...model }) => ({ ...model, displayName: name })),
      accounts: engine.accounts,
      permissionModes: [],
      defaultPermissionMode: 'ask',
    }];
  });
}

/** Main-only account operations for the engine's existing local login. */
export function registerLocalPluginEngineIpc(deps: LocalEngineIpcDeps): () => void {
  const requireEngine = (raw: unknown): PluginEngineView => {
    const engine = typeof raw === 'string' && raw.length <= 256
      ? standaloneLocalEngines(getPluginHarnessRegistry().list()).find(item => item.key === raw)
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
    return standaloneLocalEngines(getPluginHarnessRegistry().list());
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
      ...(account.verification ? { verificationRequired: true } : {}),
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
  return getPluginHarnessRegistry().onChange(engines => {
    deps.broadcast(PLUGIN_ENGINES_PUSH.CHANGED, standaloneLocalEngines(engines));
  });
}
