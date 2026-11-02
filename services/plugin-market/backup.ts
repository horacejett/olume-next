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

export interface MarketBackupObjectMetadata {
  sizeBytes: number;
  sha256: string;
}

/** 仅接受根已逐文件认证/验 hash 的清单元数据；不能直接信任未验证的快照清单。 */
export function validatePluginMarketBackupEntries(
  snapshot: unknown,
  identity: MarketSnapshotIdentity,
  readMetadata: (
    operationId: string,
    kind: "package" | "icon",
  ) => MarketBackupObjectMetadata | null,
): void {
  validateState(snapshot, identity.authority, identity.region);
  function verify(
    operationId: string,
    kind: "package" | "icon",
    expected: { sizeBytes: number; sha256: string },
    required: boolean,
  ) {
    const metadata = readMetadata(operationId, kind);
    requireMarket(
      !required || metadata !== null,
      500,
      "MARKET_BACKUP_OBJECT_MISSING",
    );
    if (metadata !== null)
      requireMarket(
        metadata.sizeBytes === expected.sizeBytes &&
          metadata.sha256 === expected.sha256,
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

/** 停机快照：逐个读取实际字节后复用同一状态/对象引用校验，不保留整批包。 */
export function validatePluginMarketBackup(
  snapshot: unknown,
  identity: MarketSnapshotIdentity,
  readObject: (operationId: string, kind: "package" | "icon") => Buffer | null,
): void {
  validatePluginMarketBackupEntries(snapshot, identity, (operationId, kind) => {
    const bytes = readObject(operationId, kind);
    return bytes === null
      ? null
      : { sizeBytes: bytes.length, sha256: packageHash(bytes) };
  });
}
