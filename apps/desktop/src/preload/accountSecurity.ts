import {
  ACCOUNT_SECURITY_IPC,
  type AccountSecurityApi,
  type AccountSecurityView,
} from '../shared/accountSecurity';

/** 固定用途桥接，不允许窗口自选URL、账户或IPC通道。 */
export function createAccountSecurityBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
): AccountSecurityApi {
  return {
    prepare: () => invoke(ACCOUNT_SECURITY_IPC.prepare) as Promise<AccountSecurityView>,
    submit: async (input) => {
      const result = await invoke(ACCOUNT_SECURITY_IPC.submit, input);
      if (input.intent === 'recovery-issue' && typeof result === 'string') return result;
    },
    cancel: async () => {
      await invoke(ACCOUNT_SECURITY_IPC.cancel);
    },
    signOut: async (viewId) => {
      await invoke(ACCOUNT_SECURITY_IPC.signOut, viewId);
    },
  };
}
