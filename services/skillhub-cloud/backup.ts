import { isDeepStrictEqual } from "node:util";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { validateSkillHubState, type SkillHubState } from "./state.ts";
import { requireSkillHub } from "./errors.ts";
import { inspectSkillPackage, skillPackageHash } from "./package.ts";
import { SKILL_PACKAGE_LIMITS } from "./packageLimits.ts";

export interface SkillHubSnapshotIdentity {
  authority: string;
  region: CloudPrincipal["region"];
}
export interface SkillHubBackupMetadata {
  sizeBytes: number;
  sha256: string;
}

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const temporaryState = new RegExp(`^state\\.json\\.${uuid}\\.tmp$`);
const temporaryObject = new RegExp(`^objects/${uuid}\\.tmp$`);

/** 仅辨识瞬时文件；false 不代表可备份，最终路径必须通过 contract 白名单。 */
export function isSkillHubTransientPath(relative: string): boolean {
  return (
    relative === ".writer.lock" ||
    relative === "review.sock" ||
    temporaryState.test(relative) ||
    temporaryObject.test(relative)
  );
}

export function skillHubBackupContract(
  snapshot: unknown,
  identity: SkillHubSnapshotIdentity,
) {
  validateSkillHubState(snapshot, identity.authority, identity.region);
  const required = [
    "state.json",
    ...snapshot.uploads
      .filter((row) => row.releaseId !== null)
      .map((row) => `objects/${row.id}.zip`),
  ];
  const optional = snapshot.uploads
    .filter((row) => row.releaseId === null)
    .map((row) => `objects/${row.id}.zip`);
  return { schemaVersion: 2 as const, required, optional };
}

/** 根完成瞬时文件排除后，逐一核对实际清单；未知对象/路径/重复项全部拒绝。 */
export function validateSkillHubBackupInventory(
  snapshot: unknown,
  identity: SkillHubSnapshotIdentity,
  paths: readonly string[],
): void {
  const contract = skillHubBackupContract(snapshot, identity);
  const allowed = new Set([...contract.required, ...contract.optional]);
  const actual = new Set(paths);
  requireSkillHub(
    actual.size === paths.length &&
      paths.every(
        (name) => allowed.has(name) && !isSkillHubTransientPath(name),
      ),
    500,
    "INVALID_SKILLHUB_BACKUP_PATHS",
  );
  requireSkillHub(
    contract.required.every((name) => actual.has(name)),
    500,
    "SKILLHUB_BACKUP_OBJECT_MISSING",
  );
}

function securityProjection(state: SkillHubState) {
  return {
    subjects: state.subjects,
    skills: state.skills.map(
      ({
        slug,
        ownerId,
        membershipId,
        visibility,
        requestedVisibility,
        deletedAt,
        unpublishedAt,
        marketReleaseId,
      }) => ({
        slug,
        ownerId,
        membershipId,
        visibility,
        requestedVisibility,
        deletedAt,
        unpublishedAt,
        marketReleaseId,
      }),
    ),
    releases: state.releases.map(
      ({
        id,
        uploadId,
        slug,
        ownerId,
        membershipId,
        version,
        package: content,
        presentation,
        status,
        decidedAt,
        reason,
      }) => ({
        id,
        uploadId,
        slug,
        ownerId,
        membershipId,
        version,
        content,
        presentation,
        status,
        decidedAt,
        reason,
      }),
    ),
    audit: state.audit,
  };
}

/** 已有目标不自动回滚/合并安全决策；空目标不能推断备份之后发生的撤回。 */
export function assertSkillHubRestorePreservesSecurity(
  current: unknown | undefined,
  restored: unknown,
  identity: SkillHubSnapshotIdentity,
): void {
  validateSkillHubState(restored, identity.authority, identity.region);
  if (current === undefined) return;
  validateSkillHubState(current, identity.authority, identity.region);
  requireSkillHub(
    isDeepStrictEqual(
      securityProjection(current),
      securityProjection(restored),
    ),
    409,
    "RESTORE_WOULD_WEAKEN_SKILLHUB_SECURITY",
  );
}

/** metadata 必须来自根已认证解密且实际验证文件 hash 的清单，不可信任随包声明。 */
export function validateSkillHubBackupEntries(
  snapshot: unknown,
  identity: SkillHubSnapshotIdentity,
  readMetadata: (uploadId: string) => SkillHubBackupMetadata | null,
): void {
  validateSkillHubState(snapshot, identity.authority, identity.region);
  for (const upload of snapshot.uploads) {
    const metadata = readMetadata(upload.id);
    const release = snapshot.releases.find(
      (row) => row.id === upload.releaseId,
    );
    requireSkillHub(
      !release || metadata !== null,
      500,
      "SKILLHUB_BACKUP_OBJECT_MISSING",
    );
    if (!metadata) continue;
    requireSkillHub(
      Number.isSafeInteger(metadata.sizeBytes) &&
        metadata.sizeBytes > 0 &&
        metadata.sizeBytes <= SKILL_PACKAGE_LIMITS.zipBytes &&
        /^[a-f0-9]{64}$/.test(metadata.sha256),
      500,
      "SKILLHUB_BACKUP_OBJECT_MISMATCH",
    );
    if (release)
      requireSkillHub(
        metadata.sizeBytes === release.package.sizeBytes &&
          metadata.sha256 === release.package.zipSha256,
        500,
        "SKILLHUB_BACKUP_OBJECT_MISMATCH",
      );
  }
}

/** 严格字节 validator：逐包验证真实 ZIP，并比对文件清单/folderHash，整批不驻留内存。 */
export async function validateSkillHubBackup(
  snapshot: unknown,
  identity: SkillHubSnapshotIdentity,
  readObject: (uploadId: string) => Buffer | null | Promise<Buffer | null>,
): Promise<void> {
  validateSkillHubState(snapshot, identity.authority, identity.region);
  const verified = new Map<string, SkillHubBackupMetadata>();
  for (const upload of snapshot.uploads) {
    const bytes = await readObject(upload.id);
    if (!bytes) continue;
    const metadata = {
      sizeBytes: bytes.length,
      sha256: skillPackageHash(bytes),
    };
    verified.set(upload.id, metadata);
    const release = snapshot.releases.find(
      (row) => row.id === upload.releaseId,
    );
    if (!release) continue;
    requireSkillHub(
      bytes.length === release.package.sizeBytes &&
        metadata.sha256 === release.package.zipSha256,
      500,
      "SKILLHUB_BACKUP_OBJECT_MISMATCH",
    );
    const {
      name: _name,
      description: _description,
      skillMarkdown: _markdown,
      ...inspected
    } = await inspectSkillPackage(bytes);
    requireSkillHub(
      isDeepStrictEqual(inspected, release.package),
      500,
      "SKILLHUB_BACKUP_MANIFEST_MISMATCH",
    );
  }
  validateSkillHubBackupEntries(
    snapshot,
    identity,
    (id) => verified.get(id) ?? null,
  );
}
