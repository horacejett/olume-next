import { isDeepStrictEqual } from "node:util";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { requireMarket } from "./errors.ts";
import { validateState, type MarketState } from "./state.ts";
import { packageHash } from "./package.ts";

export interface MarketSnapshotIdentity {
  authority: string;
  region: CloudPrincipal["region"];
}

function securityState(state: MarketState) {
  return {
    subjects: state.subjects,
    plugins: state.plugins.map(
      ({ id, ghostId, authorId, submitters, status, currentReleaseId }) => ({
        id,
        ghostId,
        authorId,
        submitters,
        status,
        currentReleaseId,
      }),
    ),
    releases: state.releases.map(
      ({
        id,
        pluginId,
        ownerId,
        revision,
        reviewStatus,
        revokedAt,
        listedAt,
      }) => ({
        id,
        pluginId,
        ownerId,
        revision,
        reviewStatus,
        revokedAt,
        listedAt,
      }),
    ),
  };
}

/** 已有目标先比较安全决策，任何差异拒绝；不猜测随机修订先后，也不静默拼接状态。 */
export function assertPluginMarketRestorePreservesSecurity(
  current: unknown | undefined,
  restored: unknown,
  identity: MarketSnapshotIdentity,
): void {
  validateState(restored, identity.authority, identity.region);
  // 空目标不可能推断快照之后的撤回或撤权；根恢复流程仍须清空账户会话并人工核对这些决策。
  if (current === undefined) return;
  validateState(current, identity.authority, identity.region);
  requireMarket(
    isDeepStrictEqual(securityState(current), securityState(restored)),
    409,
    "RESTORE_WOULD_WEAKEN_PLUGIN_MARKET_SECURITY",
  );
}

/** 停机快照：成功回执的包/图标必须齐全；未提交操作允许尚未上传，有对象时仍核验大小和 SHA。 */
export function validatePluginMarketBackup(
  snapshot: unknown,
  identity: MarketSnapshotIdentity,
  readObject: (operationId: string, kind: "package" | "icon") => Buffer | null,
): void {
  validateState(snapshot, identity.authority, identity.region);
  function verify(
    operationId: string,
    kind: "package" | "icon",
    expected: { sizeBytes: number; sha256: string },
    required: boolean,
  ) {
    const bytes = readObject(operationId, kind);
    requireMarket(
      !required || bytes !== null,
      500,
      "MARKET_BACKUP_OBJECT_MISSING",
    );
    if (bytes !== null)
      requireMarket(
        bytes.length === expected.sizeBytes &&
          packageHash(bytes) === expected.sha256,
        500,
        "MARKET_BACKUP_OBJECT_MISMATCH",
      );
  }
  for (const operation of snapshot.operations) {
    if (operation.status === "failed" || operation.status === "expired")
      continue;
    verify(
      operation.id,
      "package",
      operation.request,
      operation.status === "succeeded",
    );
  }
  for (const release of snapshot.releases)
    if (release.icon) verify(release.operationId, "icon", release.icon, true);
}
