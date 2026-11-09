import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { ACCOUNT_SECURITY_IPC } from '../../shared/accountSecurity.js';
import type { AccountSecurityService } from './service.js';

export function registerAccountSecurityIpc(
  ipc: Pick<IpcMain, 'handle'>,
  service: AccountSecurityService,
  assertTrusted: (event: IpcMainInvokeEvent) => void,
): void {
  ipc.handle(ACCOUNT_SECURITY_IPC.prepare, (event) => {
    assertTrusted(event);
    return service.prepare(event.sender.id);
  });
  ipc.handle(ACCOUNT_SECURITY_IPC.submit, async (event, input: unknown) => {
    assertTrusted(event);
    const result = await service.submit(event.sender.id, input);
    if (typeof result === 'string') assertTrusted(event);
    return result;
  });
  ipc.handle(ACCOUNT_SECURITY_IPC.cancel, (event) => {
    assertTrusted(event);
    service.cancel(event.sender.id);
  });
  ipc.handle(ACCOUNT_SECURITY_IPC.signOut, (event, viewId: unknown) => {
    assertTrusted(event);
    return service.signOut(event.sender.id, viewId);
  });
}
