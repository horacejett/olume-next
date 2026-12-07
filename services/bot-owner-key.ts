import { createHash } from "node:crypto";
import type { CloudPrincipal } from "./cloud-contract.ts";

/** 与 BOT 存储的账号分桶同形，跨进程只传分桶键。 */
export function botOwnerKey({ region, ownerId }: Pick<CloudPrincipal, "region" | "ownerId">): string {
  return createHash("sha256").update(`${region}\0${ownerId}`).digest("hex");
}
