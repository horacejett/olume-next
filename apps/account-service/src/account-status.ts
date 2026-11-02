import { ServiceError, type ServiceState, type StoredState } from "./contracts.ts";

/** 只有离线维护入口调用；状态变化与全会话撤销在同一个持久化提交中完成。 */
export function changeAccountStatus(state: ServiceState, accountId: string, status: "active" | "disabled", now: number) {
  const account = Object.hasOwn(state.accounts, accountId) ? state.accounts[accountId] : undefined;
  if (!account) throw new ServiceError("ACCOUNT_NOT_FOUND", 404);
  const changed = account.status !== status;
  if (changed) {
    account.status = status;
    account.statusChangedAt = now;
  }
  let revokedSessionCount = 0;
  for (const [id, session] of Object.entries(state.sessions)) {
    if (session.accountId !== accountId) continue;
    delete state.sessions[id];
    revokedSessionCount++;
  }
  return { changed, revokedSessionCount };
}

/** 原地恢复不能释放已停用身份；隔离空目录只能保留快照时点，后续决策须另行核对。 */
export function assertRestorePreservesDisabledAccounts(current: StoredState | undefined, restored: ServiceState): void {
  if (current?.version !== 5) return;
  for (const [id, account] of Object.entries(current.accounts)) {
    if (account.status !== "disabled") continue;
    const candidate = restored.accounts[id];
    if (candidate?.status !== "disabled" || candidate.region !== account.region ||
        candidate.passwordCredential?.login !== account.passwordCredential?.login ||
        !account.loginIdentities.every((identity) => candidate.loginIdentities.some((value) =>
          value.deploymentId === identity.deploymentId && value.gatewayUserId === identity.gatewayUserId) &&
          restored.deployments[identity.deploymentId]?.url === current.deployments[identity.deploymentId]?.url))
      throw new ServiceError("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS", 409);
  }
}
