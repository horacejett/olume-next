import { isDeepStrictEqual } from 'node:util';
import { ACCOUNT_STATE_VERSION, ServiceError, type ServiceState, type StoredState } from './contracts.ts';

/** 原地恢复只接受相同密码凭据，不猜测随机revision的新旧或静默合并快照；与原停用/代次守卫共同调用。 */
export function assertRestorePreservesPasswordCredentials(current: StoredState | undefined, restored: ServiceState): void {
  // 空目录无法知道快照后的变更；V1–V3尚无独立密码合同，继续遵循原显式迁移策略。
  if (current?.version !== 4 && current?.version !== 5 && current?.version !== ACCOUNT_STATE_VERSION) return;
  for (const [id, account] of Object.entries(current.accounts)) {
    const candidate = restored.accounts[id];
    if (!candidate || candidate.region !== account.region ||
        !isDeepStrictEqual(candidate.passwordCredential, account.passwordCredential))
      throw new ServiceError('RESTORE_WOULD_WEAKEN_ACCOUNT_SECURITY', 409);
  }
}
