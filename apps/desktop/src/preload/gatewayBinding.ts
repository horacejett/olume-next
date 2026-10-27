import {
  GATEWAY_BINDING_IPC,
  type GatewayBindingApi,
  type GatewayBindingResult,
} from '../shared/gatewayBinding';

/** 仅暴露三个固定用途方法，不允许 Renderer 选择 channel 或服务 URL。 */
export function createGatewayBindingBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
): GatewayBindingApi {
  return {
    read: (options) => invoke(GATEWAY_BINDING_IPC.read, options) as Promise<GatewayBindingResult>,
    submit: (input) => invoke(GATEWAY_BINDING_IPC.submit, input) as Promise<GatewayBindingResult>,
    cancel: async () => {
      await invoke(GATEWAY_BINDING_IPC.cancel);
    },
  };
}
