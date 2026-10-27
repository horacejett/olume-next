import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { GATEWAY_BINDING_IPC } from '../../shared/gatewayBinding.js';
import type { GatewayBindingService } from './service.js';

/** sender 身份由 Electron 提供，不能从 payload 自报。 */
export function registerGatewayBindingIpc(
  ipc: Pick<IpcMain, 'handle'>,
  service: GatewayBindingService,
  assertTrusted: (event: IpcMainInvokeEvent) => void,
): void {
  ipc.handle(GATEWAY_BINDING_IPC.read, (event, input: unknown) => {
    assertTrusted(event);
    return service.read(event.sender.id, input);
  });
  ipc.handle(GATEWAY_BINDING_IPC.submit, (event, input: unknown) => {
    assertTrusted(event);
    return service.submit(event.sender.id, input);
  });
  ipc.handle(GATEWAY_BINDING_IPC.cancel, (event) => {
    assertTrusted(event);
    service.cancel(event.sender.id);
  });
}
