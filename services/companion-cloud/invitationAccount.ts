import type { CloudPrincipal } from "../cloud-contract.ts";
import { requireValue } from "./store.ts";

/** 宿主从账户正本读取；输入由服务已保存的发行人归属生成，不能使用请求自报值。 */
export interface InvitationAccountRef {
  ownerId: string;
  region: CloudPrincipal["region"];
}
export interface InvitationAccountAccess {
  active: boolean;
  /** 持久、非复用的授权代次；停用时推进，恢复不得回退。 */
  generation: number;
}
export type ReadAccountAuthorization = (
  account: InvitationAccountRef,
) => InvitationAccountAccess | null;
export interface InvitationAccountProof extends InvitationAccountRef {
  generation: number;
}

/** 最终会话鉴权后同步读取账户正本，返回仅供当前邀请事务使用的证明。 */
export function readInvitationAccountProof(
  read: ReadAccountAuthorization | undefined,
  account: InvitationAccountRef,
): InvitationAccountProof {
  requireValue(read, 503, "INVITATION_ACCOUNT_CHECK_UNAVAILABLE");
  const access = read(account);
  requireValue(access && access.active === true, 409, "INVITATION_UNAVAILABLE");
  const proof = { ...account, generation: access.generation };
  accountGeneration(proof, account);
  return proof;
}

export function accountGeneration(
  proof: InvitationAccountProof | undefined,
  account: InvitationAccountRef,
  issuedGeneration?: number,
) {
  requireValue(proof, 503, "INVITATION_ACCOUNT_CHECK_UNAVAILABLE");
  requireValue(
    proof.ownerId === account.ownerId && proof.region === account.region,
    409,
    "INVITATION_UNAVAILABLE",
  );
  requireValue(
    Number.isSafeInteger(proof.generation) && proof.generation >= 0,
    503,
    "INVITATION_ACCOUNT_CHECK_UNAVAILABLE",
  );
  if (issuedGeneration !== undefined)
    requireValue(
      proof.generation === issuedGeneration,
      409,
      "INVITATION_UNAVAILABLE",
    );
  return proof.generation;
}
