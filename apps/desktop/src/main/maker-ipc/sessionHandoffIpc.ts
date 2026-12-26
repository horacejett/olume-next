import { ipcMain } from 'electron';
import { onAppSessionInvalidated } from '../appSessionState.js';
import { clearRemoteTaskActionReceipts } from './remoteTaskActionReceipt.js';
import { registerSessionHandoffHandlers } from './sessionHandoffCore.js';

export { captureSessionHandoffAccess, createSessionHandoffHandler } from './sessionHandoffCore.js';
export type { SessionHandoffSendParams, SessionHandoffSendResult } from './sessionHandoffCore.js';

export function registerSessionHandoffIpc(
  deps: Parameters<typeof registerSessionHandoffHandlers>[1],
): () => void {
  const clearReceiver = registerSessionHandoffHandlers(ipcMain, deps);
  return onAppSessionInvalidated(() => {
    clearReceiver();
    clearRemoteTaskActionReceipts();
  });
}
