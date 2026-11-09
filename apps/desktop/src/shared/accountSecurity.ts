/** 只返回一次性视图和操作状态；账户凭据、服务地址始终留在Main。 */
export interface AccountSecurityView {
  viewId: string;
  outcome: 'ready' | 'unknown' | 'changed';
  retryAt?: number;
  recoveryAvailable?: true;
}
export type AccountSecurityInput =
  | { viewId: string; intent: 'password'; currentPassword: string; newPassword: string }
  | { viewId: string; intent: 'sessions' | 'recovery-issue' | 'recovery-revoke'; currentPassword: string };
export interface AccountSecurityApi {
  prepare(): Promise<AccountSecurityView>;
  /** 只有签发恢复码成功时返回一次明文。 */
  submit(input: AccountSecurityInput): Promise<string | void>;
  cancel(): Promise<void>;
  signOut(viewId: string): Promise<void>;
}
export const ACCOUNT_SECURITY_IPC = {
  prepare: 'account-security:prepare',
  submit: 'account-security:submit',
  cancel: 'account-security:cancel',
  signOut: 'account-security:sign-out',
} as const;
export const ACCOUNT_SECURITY_ERROR_CODES = [
  'ACCOUNT_SECURITY_UNAUTHENTICATED',
  'ACCOUNT_SECURITY_UNAVAILABLE',
  'ACCOUNT_SECURITY_CURRENT_PASSWORD_WRONG',
  'ACCOUNT_SECURITY_NEW_PASSWORD_INVALID',
  'ACCOUNT_SECURITY_PASSWORD_NOT_ENROLLED',
  'ACCOUNT_SECURITY_CONFLICT',
  'ACCOUNT_SECURITY_RATE_LIMITED',
  'ACCOUNT_SECURITY_RESULT_UNKNOWN',
  'ACCOUNT_SECURITY_RECOVERY_RESULT_UNKNOWN',
  'ACCOUNT_SECURITY_SIGNOUT_FAILED',
] as const;
