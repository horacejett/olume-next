import { ACCOUNT_STATE_VERSION, ServiceError, type AccountRecord, type ServiceState, type StoredState } from "./contracts.ts";

export function supportsRecovery(account: AccountRecord): boolean {
  return account.status === "active" && account.membership.kind === "personal" &&
    account.loginIdentities.length === 0 && !!account.passwordCredential;
}

/** 只有离线维护入口调用；状态变化与全会话撤销在同一个持久化提交中完成。 */
export function changeAccountStatus(state: ServiceState, accountId: string, status: "active" | "disabled", now: number) {
  const account = Object.hasOwn(state.accounts, accountId) ? state.accounts[accountId] : undefined;
  if (!account) throw new ServiceError("ACCOUNT_NOT_FOUND", 404);
  const changed = account.status !== status;
  if (changed) {
    const generation = Math.max(now, account.statusChangedAt + 1);
    if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(generation))
      throw new ServiceError("INVALID_ACCOUNT_STATUS_GENERATION", 409);
    account.status = status;
    account.statusChangedAt = generation;
  }
  const recoveryCodeRevoked = account.recoveryCodeHash !== undefined;
  delete account.recoveryCodeHash;
  let revokedSessionCount = 0;
  for (const [id, session] of Object.entries(state.sessions)) {
    if (session.accountId !== accountId) continue;
    delete state.sessions[id];
    revokedSessionCount++;
  }
  return { changed, revokedSessionCount, recoveryCodeRevoked };
}

/** 原地恢复不能释放停用身份或回退授权代次；空目录仅保留快照时点，后续决策须另行核对。 */
export function assertRestorePreservesDisabledAccounts(current: StoredState | undefined, restored: ServiceState): void {
  if (current?.version !== 5 && current?.version !== ACCOUNT_STATE_VERSION) return;
  for (const [id, account] of Object.entries(current.accounts)) {
    const candidate = restored.accounts[id];
    // 账户重新启用后也不能回退代次，否则保留在业务模块中的旧授权会重新有效。
    if (!candidate || candidate.statusChangedAt < account.statusChangedAt)
      throw new ServiceError("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS", 409);
    if (account.status !== "disabled") continue;
    if (candidate?.status !== "disabled" || candidate.region !== account.region ||
        candidate.passwordCredential?.login !== account.passwordCredential?.login ||
        !account.loginIdentities.every((identity) => candidate.loginIdentities.some((value) =>
          value.deploymentId === identity.deploymentId && value.gatewayUserId === identity.gatewayUserId) &&
          restored.deployments[identity.deploymentId]?.url === current.deployments[identity.deploymentId]?.url))
      throw new ServiceError("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS", 409);
  }
}
