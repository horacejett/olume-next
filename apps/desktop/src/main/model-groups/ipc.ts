import type { ModelGroupSwitchOffer } from '../../shared/modelGroups.js';
import { applyModelGroupSwitchOffer, type SwitchOfferApplier } from './switchOfferCore.js';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { MODEL_GROUPS_IPC, normalizeModelGroupsConfig, sanitizeLocalCustomModelGroupSelection } from '../../shared/modelGroups.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { isDeviceLinkInvoke } from '../device-link/invoke-context.js';
import { previewLocalBotModelGroup } from '../maker-host/bot-model-chain-settings-store.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { withSendToSessionLock } from '../maker-ipc/sendToSessionLock.js';
import { peekModelGroupSessionBinding, projectModelGroupSessionBinding, unbindModelGroupSession } from './sessionBindings.js';
import { confirmLocalGroupSession, localRoute, type ReadLocalGroupSession } from './localSession.js';
import { requireObject, requireString, throwIpcError } from '../utils/ipcValidate.js';
import { modelGroupsStore, readStoredModelGroupsConfig } from './store.js';

function assertLocal(event: IpcMainInvokeEvent, owner: string): void {
  assertTrustedAppRendererEvent(event);
  if (isDeviceLinkInvoke() || !getActiveAppSession().dataOwnerId || isAppSessionBoundaryPending()
    || activeOwnerScopeKey() !== owner) {
    throwIpcError('PRECONDITION_FAILED', '请在当前电脑重新打开模型组设置。');
  }
}

/** 仅接入本机配置。来源合并、远端绑定及配额编辑仍由完整的模型组运行时处理。 */
export function registerModelGroupsIpc(readSession: ReadLocalGroupSession): void {
  const sessionHandler = (channel: string, handle: (
    sessionId: string, input: Record<string, unknown>, row: Awaited<ReturnType<ReadLocalGroupSession>>,
  ) => unknown) => ipcMain.handle(channel, async (event, raw: unknown) => {
    const owner = activeOwnerScopeKey();
    assertLocal(event, owner);
    const input = requireObject(raw);
    const sessionId = requireString(input.sessionId, 'sessionId');
    return withSendToSessionLock(sessionId, async () => {
      assertLocal(event, owner);
      const row = await readSession(sessionId);
      assertLocal(event, owner);
      return handle(sessionId, input, row);
    });
  });
  sessionHandler(MODEL_GROUPS_IPC.BIND_SESSION, confirmLocalGroupSession);
  sessionHandler(MODEL_GROUPS_IPC.GET_SESSION_BINDING, (sessionId, _, row) => {
    const current = localRoute(row);
    return current ? projectModelGroupSessionBinding({
      binding: peekModelGroupSessionBinding(sessionId), config: readStoredModelGroupsConfig(),
      current, readTaskAccount: () => undefined, includeAlignment: false,
    }) : null;
  });
  sessionHandler(MODEL_GROUPS_IPC.UNBIND_SESSION, (sessionId, _, row) => {
    if (!localRoute(row)) throwIpcError('PRECONDITION_FAILED', '请选择本机普通任务。');
    if (peekModelGroupSessionBinding(sessionId)) {
      unbindModelGroupSession(sessionId, Date.now(), { throwOnFailure: true });
    }
    return { unbound: true };
  });
  ipcMain.handle(MODEL_GROUPS_IPC.GET, (event) => {
    assertLocal(event, activeOwnerScopeKey());
    return readStoredModelGroupsConfig();
  });
  ipcMain.handle(MODEL_GROUPS_IPC.RESOLVE, async (event, raw: unknown) => {
    const owner = activeOwnerScopeKey();
    assertLocal(event, owner);
    const input = requireObject(raw);
    const selection = sanitizeLocalCustomModelGroupSelection(input.selection);
    if (!selection || input.dryRun !== true || input.context || input.location || input.remoteInvocableOnly || input.sshHostId) {
      throwIpcError('INVALID_PARAMS', '请选择本机的模型组。');
    }
    const result = await previewLocalBotModelGroup(selection.id);
    assertLocal(event, owner);
    return result;
  });
  ipcMain.handle(MODEL_GROUPS_IPC.SET, async (event, raw: unknown) => {
    const owner = activeOwnerScopeKey();
    assertLocal(event, owner);
    const value = requireObject(raw);
    if (!Array.isArray(value.routes) || (value.sourceRouteEdits !== undefined
      && (!Array.isArray(value.sourceRouteEdits) || value.sourceRouteEdits.length > 0))) {
      throwIpcError('INVALID_PARAMS', '请检查模型组设置。');
    }
    const { routes } = normalizeModelGroupsConfig(value);
    if (routes.length !== value.routes.length) throwIpcError('INVALID_PARAMS', '请检查模型组的名称和标识。');
    const saved = await modelGroupsStore().updateAtomic(() => {
      assertLocal(event, owner);
      return { routes };
    });
    assertLocal(event, owner);
    return saved;
  });
}

export function registerLocalGroupSwitchOffers(
  readOffer: (sessionId: string) => Promise<ModelGroupSwitchOffer | null>,
  apply: SwitchOfferApplier,
): void {
  ipcMain.handle(MODEL_GROUPS_IPC.SWITCH_OFFER, async (event, raw: unknown) => {
    const owner = activeOwnerScopeKey();
    assertLocal(event, owner);
    const input = requireObject(raw);
    if (input.excludeCurrentModel || input.providerGroupExhausted) return null;
    const offer = await readOffer(requireString(input.sessionId, 'sessionId'));
    assertLocal(event, owner);
    return offer;
  });
  ipcMain.handle(MODEL_GROUPS_IPC.APPLY_SWITCH_OFFER, async (event, raw: unknown) => {
    const owner = activeOwnerScopeKey();
    assertLocal(event, owner);
    const result = await applyModelGroupSwitchOffer(raw, isDeviceLinkInvoke(), () => apply);
    assertLocal(event, owner);
    return result;
  });
}
