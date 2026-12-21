import type { AgentInputQueuedMessage } from '../../shared/agentInputQueue.js';
import type { SessionRowSnapshot } from '../localDb/ipc/sessions.js';
import { isDesktopPluginEngineTaskRow } from '../maker-host/localPluginEngineRuntime.js';
import { throwIpcError } from '../utils/ipcValidate.js';

/** 只从当前桌面任务行重建 ACP 路由。入队和恢复共用，均不信任客户端指定的模式。 */
export function pinLocalAcpRoute(item: AgentInputQueuedMessage, row: SessionRowSnapshot | null): void {
  if (!row || !isDesktopPluginEngineTaskRow(row) || !row.providerId || !row.model || !row.workingDir
    || item.createOpts.remoteHostId || item.createOpts.orcaRole) {
    throwIpcError('PRECONDITION_FAILED', '请从本机桌面打开插件引擎任务。');
  }
  const { providerId, workingDir, model } = row;
  item.createOpts = { agentKind: 'acp', providerId, workingDir, model, permissionMode: 'ask' };
  item.workingDir = workingDir;
  item.model = model;
  item.permissionMode = 'ask';
}
