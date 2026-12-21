import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { MODEL_GROUPS_IPC, normalizeModelGroupsConfig, sanitizeLocalCustomModelGroupSelection } from '../../shared/modelGroups.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { isDeviceLinkInvoke } from '../device-link/invoke-context.js';
import { previewLocalBotModelGroup } from '../maker-host/bot-model-chain-settings-store.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { withSendToSessionLock } from '../maker-ipc/sendToSessionLock.js';
import { confirmLocalGroupSession, type ReadLocalGroupSession } from './localSession.js';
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
  ipcMain.handle(MODEL_GROUPS_IPC.BIND_SESSION, async (event, raw: unknown) => {
    const owner = activeOwnerScopeKey();
    assertLocal(event, owner);
    const input = requireObject(raw);
    const sessionId = requireString(input.sessionId, 'sessionId');
    return withSendToSessionLock(sessionId, async () => {
      assertLocal(event, owner);
      const row = await readSession(sessionId);
      assertLocal(event, owner);
      return confirmLocalGroupSession(sessionId, input, row);
    });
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
