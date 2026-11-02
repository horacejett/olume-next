import type { CloudPrincipal } from "../cloud-contract.ts";
import { record, text } from "./protocol.ts";

export interface ProviderAccountStatus {
  active: boolean;
  /** 持久安全代次：停用及恢复均须变化，普通会话到期不能改变它。 */
  generation: string;
}
export type ReadProviderAccountStatus = (
  owner: Readonly<Pick<CloudPrincipal, "ownerId" | "region">>,
) => ProviderAccountStatus | null;

/** 未知账户、异常、异步回查都拒绝；不读取或缓存账户私有数据。 */
export function readProviderAccountStatus(
  read: ReadProviderAccountStatus,
  owner: Pick<CloudPrincipal, "ownerId" | "region">,
): ProviderAccountStatus | null {
  try {
    const value: unknown = read({
      ownerId: owner.ownerId,
      region: owner.region,
    });
    if (value instanceof Promise) {
      void value.catch(() => undefined);
      return null;
    }
    return record(value) &&
      typeof value.active === "boolean" &&
      text(value.generation)
      ? { active: value.active, generation: value.generation }
      : null;
  } catch {
    return null;
  }
}
