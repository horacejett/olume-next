import { z } from "zod";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { requireSkillHub } from "./errors.ts";
import { SKILL_PACKAGE_LIMITS } from "./packageLimits.ts";

export const skillSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/);
export const skillVersion = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/);
const id = z.string().min(1).max(256);
const uuid = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().nonnegative();
const principal = z
  .object({
    ownerId: id,
    sessionId: id,
    deviceId: id,
    region: z.enum(["cn", "global"]),
    expiresAt: time,
  })
  .strict();
const packageMetadata = z
  .object({
    zipSha256: digest,
    folderHash: digest,
    sizeBytes: z.number().int().positive().max(SKILL_PACKAGE_LIMITS.zipBytes),
    expandedBytes: z
      .number()
      .int()
      .positive()
      .max(SKILL_PACKAGE_LIMITS.expandedBytes),
    files: z
      .array(
        z
          .object({
            path: z.string().min(1).max(1024),
            sizeBytes: z.number().int().nonnegative(),
            sha256: digest,
          })
          .strict(),
      )
      .min(1)
      .max(SKILL_PACKAGE_LIMITS.entries),
  })
  .strict();
const upload = z
  .object({
    id: uuid,
    ownerId: id,
    membershipId: id,
    principal,
    slug: skillSlug,
    version: skillVersion,
    createdAt: time,
    expiresAt: time,
    releaseId: uuid.nullable(),
  })
  .strict();
export const skillPresentation = z
  .object({
    displayName: z.string().max(256),
    summary: z.string().max(4096),
    description: z.string().max(65536),
  })
  .strict();
const skill = z
  .object({
    slug: skillSlug,
    ownerId: id,
    membershipId: id,
    displayName: z.string().max(256),
    summary: z.string().max(4096),
    description: z.string().max(65536),
    contentLocale: z.enum(["zh-CN", "zh-TW", "en", "ja", "ko"]).nullable(),
    publicMetadata: skillPresentation
      .partial()
      .extend({ updatedAt: time })
      .strict()
      .nullable(),
    visibility: z.enum(["private", "public"]),
    requestedVisibility: z.literal("public").nullable(),
    deletedAt: time.nullable(),
    unpublishedAt: time.nullable(),
    marketReleaseId: uuid.nullable(),
    createdAt: time,
    updatedAt: time,
  })
  .strict();
const release = z
  .object({
    id: uuid,
    uploadId: uuid,
    slug: skillSlug,
    ownerId: id,
    membershipId: id,
    version: skillVersion,
    package: packageMetadata,
    status: z.enum(["pending", "approved", "rejected", "revoked"]),
    displayName: z.string().max(100),
    presentation: skillPresentation,
    changelog: z.string().max(16384),
    createdAt: time,
    decidedAt: time.nullable(),
    reason: z.string().max(4096).nullable(),
  })
  .strict();
const visibilityRequest = z
  .object({
    id: uuid,
    slug: skillSlug,
    releaseId: uuid,
    ownerId: id,
    membershipId: id,
    presentation: skillPresentation,
    status: z.enum(["pending", "approved", "rejected", "cancelled"]),
    createdAt: time,
    decidedAt: time.nullable(),
    decisionActor: id.nullable(),
    reason: z.string().max(4096).nullable(),
  })
  .strict();
const managementEvent = z
  .object({
    id: uuid,
    slug: skillSlug,
    actor: id,
    at: time,
    action: z.enum([
      "metadata",
      "private",
      "public-request",
      "public-approved",
      "public-rejected",
      "public-cancelled",
      "unpublished",
      "deleted",
    ]),
    reviewId: uuid.nullable(),
    fields: skillPresentation.partial().nullable(),
    reason: z.string().max(4096).nullable(),
  })
  .strict();
const schema = z
  .object({
    schemaVersion: z.literal(3),
    authority: z.string().url(),
    region: z.enum(["cn", "global"]),
    revision: z.number().int().nonnegative(),
    subjects: z.array(z.object({ ownerId: id, membershipId: id }).strict()),
    uploads: z.array(upload),
    skills: z.array(skill),
    releases: z.array(release),
    visibilityRequests: z.array(visibilityRequest),
    managementAudit: z.array(managementEvent),
    audit: z.array(
      z
        .object({
          id: uuid,
          actor: id,
          action: z.enum(["approved", "rejected", "revoked"]),
          releaseId: uuid,
          at: time,
          reason: z.string().max(4096),
        })
        .strict(),
    ),
  })
  .strict();
export interface SkillHubState extends z.infer<typeof schema> {}
export interface SkillUpload extends z.infer<typeof upload> {}
export interface SkillRecord extends z.infer<typeof skill> {}
export interface SkillRelease extends z.infer<typeof release> {}
export interface SkillVisibilityRequest extends z.infer<
  typeof visibilityRequest
> {}
export interface SkillManagementEvent extends z.infer<typeof managementEvent> {}

/** 启动及恢复必须同时核对结构、身份和对象引用，不能把矛盾状态猜成成功。 */
export function validateSkillHubState(
  value: unknown,
  authority: string,
  region: CloudPrincipal["region"],
): asserts value is SkillHubState {
  const state = schema.parse(value);
  const valid = (condition: unknown) =>
    requireSkillHub(condition, 500, "INVALID_SKILLHUB_STORE");
  valid(state.authority === authority && state.region === region);
  for (const rows of [
    state.uploads,
    state.releases,
    state.audit,
    state.visibilityRequests,
    state.managementAudit,
  ])
    valid(new Set(rows.map((row) => row.id)).size === rows.length);
  valid(
    new Set(state.skills.map((row) => row.slug)).size === state.skills.length,
  );
  valid(
    new Set(state.subjects.map((row) => row.ownerId)).size ===
      state.subjects.length,
  );
  valid(
    new Set(state.subjects.map((row) => row.membershipId)).size ===
      state.subjects.length,
  );
  const owners = new Map(
    state.subjects.map((row) => [row.ownerId, row.membershipId]),
  );
  const uploads = new Map(state.uploads.map((row) => [row.id, row]));
  const releases = new Map(state.releases.map((row) => [row.id, row]));
  const skills = new Map(state.skills.map((row) => [row.slug, row]));
  const occupied = new Set<string>();
  for (const event of state.audit) valid(releases.has(event.releaseId));
  for (const upload of state.uploads) {
    valid(
      owners.get(upload.ownerId) === upload.membershipId &&
        upload.principal.ownerId === upload.ownerId &&
        upload.principal.region === region,
    );
    valid(upload.expiresAt > upload.createdAt);
    if (upload.releaseId)
      valid(releases.get(upload.releaseId)?.uploadId === upload.id);
  }
  for (const release of state.releases) {
    const upload = uploads.get(release.uploadId);
    const skill = skills.get(release.slug);
    valid(
      upload?.releaseId === release.id &&
        upload?.slug === release.slug &&
        upload?.version === release.version,
    );
    valid(
      upload?.ownerId === release.ownerId &&
        upload?.membershipId === release.membershipId,
    );
    valid(
      skill?.ownerId === release.ownerId &&
        skill?.membershipId === release.membershipId,
    );
    valid(
      new Set(release.package.files.map((file) => file.path)).size ===
        release.package.files.length,
    );
    valid(
      release.package.files.reduce(
        (total, file) => total + file.sizeBytes,
        0,
      ) === release.package.expandedBytes,
    );
    valid((release.status === "pending") === (release.decidedAt === null));
    const decisions = state.audit.filter(
      (event) => event.releaseId === release.id,
    );
    if (release.status === "pending") valid(decisions.length === 0);
    else {
      const latestDecision = decisions.at(-1);
      valid(
        latestDecision?.action === release.status &&
          latestDecision?.at === release.decidedAt &&
          latestDecision?.reason === release.reason,
      );
      valid(
        decisions[0]?.action === "approved" ||
          decisions[0]?.action === "rejected",
      );
      valid(
        decisions.length <= 2 &&
          (decisions.length < 2 ||
            (decisions[0]?.action === "approved" &&
              decisions[1]?.action === "revoked")),
      );
    }
    if (release.status !== "rejected") {
      const key = `${release.slug}\0${release.version}`;
      valid(!occupied.has(key));
      occupied.add(key);
    }
  }
  const pendingVisibility = new Set<string>();
  const visibilityRequests = new Map(
    state.visibilityRequests.map((row) => [row.id, row]),
  );
  for (const event of state.managementAudit) {
    valid(skills.has(event.slug));
    valid(event.action.startsWith("public-") === (event.reviewId !== null));
    if (event.reviewId)
      valid(visibilityRequests.get(event.reviewId)?.slug === event.slug);
  }
  for (const request of state.visibilityRequests) {
    const release = releases.get(request.releaseId),
      skill = skills.get(request.slug);
    valid(
      release?.slug === request.slug &&
        release.ownerId === request.ownerId &&
        release.membershipId === request.membershipId,
    );
    const events = state.managementAudit.filter(
      (row) => row.reviewId === request.id,
    );
    valid(
      events[0]?.action === "public-request" &&
        events[0].at === request.createdAt &&
        events[0].actor === request.membershipId,
    );
    if (request.status === "pending") {
      valid(!pendingVisibility.has(request.slug));
      pendingVisibility.add(request.slug);
      valid(
        events.length === 1 &&
          request.decidedAt === null &&
          request.reason === null &&
          request.decisionActor === null,
      );
      valid(
        skill?.requestedVisibility === "public" &&
          skill.visibility === "private" &&
          skill.deletedAt === null &&
          skill.unpublishedAt === null,
      );
    } else {
      const decision = events.at(-1);
      valid(
        events.length === 2 &&
          decision?.action === `public-${request.status}` &&
          decision.at === request.decidedAt &&
          decision.actor === request.decisionActor &&
          decision.reason === request.reason,
      );
    }
  }
  for (const skill of state.skills) {
    valid(owners.get(skill.ownerId) === skill.membershipId);
    if (skill.marketReleaseId) {
      const release = releases.get(skill.marketReleaseId);
      valid(
        release?.slug === skill.slug &&
          release.status === "approved" &&
          skill.visibility === "public" &&
          skill.deletedAt === null &&
          skill.unpublishedAt === null,
      );
    }
    valid(!skill.requestedVisibility || skill.visibility === "private");
    valid(!skill.publicMetadata || skill.visibility === "public");
    if (skill.deletedAt !== null || skill.unpublishedAt !== null)
      valid(!skill.marketReleaseId && !skill.requestedVisibility);
  }
}
