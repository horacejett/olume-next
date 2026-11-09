import { randomUUID } from 'node:crypto';
import type { CloudPrincipal } from '../../../services/cloud-contract.ts';
import { createCloudAuthenticate } from './cloud-authenticate.ts';
import { ServiceError, type AccountRecord, type PasswordCredential, type ServiceState } from './contracts.ts';
import { createPasswordCredential, normalizeLogin, verifyPassword } from './passwords.ts';
import { createSessions, digest, equalSecret, secret } from './sessions.ts';
import { supportsRecovery } from './account-status.ts';

interface PasswordProof {
  actor: CloudPrincipal;
  credential: PasswordCredential;
  recoveryCodeHash?: string;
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

function replacePassword(state: ServiceState, ownerId: string, credential: PasswordCredential): void {
  const account = state.accounts[ownerId]!;
  account.passwordCredential = credential;
  delete account.recoveryCodeHash;
  for (const [id, session] of Object.entries(state.sessions)) {
    if (session.accountId === ownerId) delete state.sessions[id];
  }
}

const hashRecoveryCode = (code: string) => digest('olume-password-recovery-v1:' + code);
const dummyRecoveryHash = hashRecoveryCode(secret());

/** OLUME 自有个人账户操作；不使用网关凭据，不接受请求自报的owner或登录名。 */
export function createAccountSecurity(options: Parameters<typeof createSessions>[0]) {
  const sessions = createSessions(options);
  const authenticate = createCloudAuthenticate(sessions);
  const now = options.now ?? Date.now;

  async function provePassword(token: string, currentPassword: string, signal?: AbortSignal): Promise<PasswordProof> {
    checkCancellation(signal);
    const actor = await authenticate(token);
    const state = options.store.read();
    const credential = credentialOf(state, actor.ownerId);
    const recoveryCodeHash = state.accounts[actor.ownerId]!.recoveryCodeHash;
    checkCancellation(signal);
    if (!await verifyPassword(currentPassword, credential))
      throw new ServiceError('INVALID_CURRENT_PASSWORD', 400);
    checkCancellation(signal);
    return { actor, credential, recoveryCodeHash };
  }

  async function recheckPassword(state: ServiceState, proof: PasswordProof, signal?: AbortSignal): Promise<AccountRecord> {
    // 队列前的JWT/密码证明不能代替当前授权。原只读校验在事务内读取尚未修改的同一已发布状态。
    await sessions.readAccountProfile(proof.actor);
    checkCancellation(signal);
    const current = credentialOf(state, proof.actor.ownerId);
    if (current.revision !== proof.credential.revision)
      throw new ServiceError('PASSWORD_CREDENTIAL_CHANGED', 409);
    return state.accounts[proof.actor.ownerId]!;
  }

  async function commit(proof: PasswordProof, replacement: PasswordCredential, signal?: AbortSignal) {
    checkCancellation(signal);
    return options.store.transaction(async state => {
      await recheckPassword(state, proof, signal);
      replacePassword(state, proof.actor.ownerId, replacement);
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
    async manageRecoveryCode(token: string, currentPassword: string, action: 'rotate' | 'revoke', signal?: AbortSignal) {
      const proof = await provePassword(token, currentPassword, signal);
      return options.store.transaction(async state => {
        const account = await recheckPassword(state, proof, signal);
        if (!supportsRecovery(account)) throw new ServiceError('ACCOUNT_RECOVERY_NOT_SUPPORTED', 403);
        if (account.recoveryCodeHash !== proof.recoveryCodeHash)
          throw new ServiceError('RECOVERY_CODE_CHANGED', 409);
        if (action === 'revoke') {
          delete account.recoveryCodeHash;
          return { status: 'ok' as const };
        }
        const recoveryCode = secret();
        account.recoveryCodeHash = hashRecoveryCode(recoveryCode);
        // 只随首次成功响应返回明文。并发请求或响应丢失不得取回已有明文。
        return { status: 'ok' as const, recoveryCode };
      });
    },
    async recoverPassword(login: string, code: string, newPassword: string, expiresAt: number, signal?: AbortSignal) {
      const invalid = () => new ServiceError('INVALID_RECOVERY_PROOF', 401);
      const checkExpiry = () => {
        if (signal?.aborted || expiresAt <= now()) throw new ServiceError('AUTHORIZATION_EXPIRED', 403);
      };
      checkExpiry();
      try { login = normalizeLogin(login); }
      catch { login = ''; }
      const existing = Object.entries(options.store.read().accounts).find(([, account]) =>
        account.region === options.region && account.passwordCredential?.login === login && supportsRecovery(account),
      );
      const proofHash = hashRecoveryCode(code);
      const expected = existing?.[1].recoveryCodeHash;
      if (!equalSecret(proofHash, expected ?? dummyRecoveryHash) || !existing || !expected) throw invalid();
      const [ownerId, account] = existing;
      const revision = account.passwordCredential!.revision;
      const replacement = await createPasswordCredential(login, newPassword, now());
      await options.store.transaction(state => {
        checkExpiry();
        const current = state.accounts[ownerId];
        if (!current || !supportsRecovery(current) || current.region !== options.region ||
            current.passwordCredential?.revision !== revision || current.recoveryCodeHash !== expected)
          throw invalid();
        replacePassword(state, ownerId, replacement);
      });
    },
  };
}
