/** 设置页仅获取绑定摘要；凭据和服务地址始终留在主进程。 */
export interface GatewayBindingSnapshot {
  deploymentId: string;
  binding: { id: string; gatewayUserId: number; username: string } | null;
}
export interface GatewayBindingView extends GatewayBindingSnapshot {
  viewId: string;
  outcomeUnknown: boolean;
  connectionReady?: boolean;
}
export type GatewayBindingErrorCode =
  | 'UNAUTHENTICATED'
  | 'UNAVAILABLE'
  | 'INVALID_INPUT'
  | 'STALE_VIEW'
  | 'BUSY'
  | 'CONFLICT'
  | 'INVALID_CREDENTIALS'
  | 'MFA_REQUIRED'
  | 'ACCOUNT_DISABLED'
  | 'RATE_LIMITED'
  | 'CANCELLED'
  | 'OFFLINE'
  | 'RESULT_UNKNOWN'
  | 'ROTATION_PENDING'
  | 'ROTATION_RESULT_UNKNOWN'
  | 'STORAGE_UNAVAILABLE'
  | 'SERVICE_ERROR';
export type GatewayBindingResult =
  { ok: true; view: GatewayBindingView } | { ok: false; code: GatewayBindingErrorCode };
export interface GatewayBindingSubmission {
  viewId: string;
  intent: 'reauthorize' | 'replace';
  username: string;
  password: string;
}
export interface GatewayBindingApi {
  read(options?: { recover?: boolean }): Promise<GatewayBindingResult>;
  submit(input: GatewayBindingSubmission): Promise<GatewayBindingResult>;
  cancel(): Promise<void>;
}
export const GATEWAY_BINDING_IPC = {
  read: 'gateway-binding:read',
  submit: 'gateway-binding:submit',
  cancel: 'gateway-binding:cancel',
} as const;
