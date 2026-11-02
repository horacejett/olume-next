import { randomUUID } from 'node:crypto';
import type { CloudPrincipal } from '../../../services/cloud-contract.ts';
import { createCloudAuthenticate } from './cloud-authenticate.ts';
import { ServiceError, type PasswordCredential, type ServiceState } from './contracts.ts';
import { createPasswordCredential, verifyPassword } from './passwords.ts';
import { createSessions } from './sessions.ts';

interface PasswordProof {
  actor: CloudPrincipal;
  credential: PasswordCredential;
}

function credentialOf(state: ServiceState, ownerId: string): PasswordCredential {
  const account = state.accounts[ownerId];
  if (!account) throw new ServiceError('UNAUTHORIZED', 401);
  if (account.membership.kind !== 'personal') throw new ServiceError('ACCOUNT_SECURITY_NOT_SUPPORTED', 403);
  if (!account.passwordCredential) throw new ServiceError('PASSWORD_NOT_ENROLLED', 409);
  return account.passwordCredential;
}

function checkCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ServiceError('USER_CANCELLED', 409);
}

/** OLUME 自有个人账户操作；不使用网关凭据，不接受请求自报的owner或登录名。 */
export function createAccountSecurity(options: Parameters<typeof createSessions>[0]) {
  const sessions = createSessions(options);
  const authenticate = createCloudAuthenticate(sessions);
  const now = options.now ?? Date.now;

  async function provePassword(token: string, currentPassword: string, signal?: AbortSignal): Promise<PasswordProof> {
    checkCancellation(signal);
    const actor = await authenticate(token);
    const credential = credentialOf(options.store.read(), actor.ownerId);
    checkCancellation(signal);
    if (!await verifyPassword(currentPassword, credential))
      throw new ServiceError('INVALID_CURRENT_PASSWORD', 400);
    checkCancellation(signal);
    return { actor, credential };
  }

  async function commit(proof: PasswordProof, replacement: PasswordCredential, signal?: AbortSignal) {
    checkCancellation(signal);
    return options.store.transaction(async state => {
      // 队列前的JWT/密码证明不能代替当前授权。原只读校验在事务内读取尚未修改的同一已发布状态。
      await sessions.readAccountProfile(proof.actor);
      checkCancellation(signal);
      const current = credentialOf(state, proof.actor.ownerId);
      if (current.revision !== proof.credential.revision)
        throw new ServiceError('PASSWORD_CREDENTIAL_CHANGED', 409);
      state.accounts[proof.actor.ownerId]!.passwordCredential = replacement;
      for (const [id, session] of Object.entries(state.sessions)) {
        if (session.accountId === proof.actor.ownerId) delete state.sessions[id];
      }
      // 持久化失败由原store回滚；成功不签发替代token，当前设备也必须重新登录。
      return { status: 'ok' as const, reauthenticationRequired: true as const };
    });
  }

  return {
    async changePassword(token: string, currentPassword: string, newPassword: string, signal?: AbortSignal) {
      const proof = await provePassword(token, currentPassword, signal);
      // 两次KDF均在写事务之外，复用进程级并发上限，不阻塞其他账户存储操作。
      const replacement = await createPasswordCredential(proof.credential.login, newPassword, now());
      return commit(proof, replacement, signal);
    },
    async revokeAllSessions(token: string, currentPassword: string, signal?: AbortSignal) {
      const proof = await provePassword(token, currentPassword, signal);
      // 同时失效旧密码验证产生的未兑换code；密码本身不变，用户可重新登录。
      return commit(proof, { ...proof.credential, revision: randomUUID() }, signal);
    },
  };
}
