import { randomUUID } from "node:crypto";
import { z } from "zod";
import { openStore, canonical } from "./store.ts";
import { createSkillObjects } from "./objects.ts";
import {
  inspectSkillPackage,
  skillPackageHash,
  type InspectedSkillPackage,
} from "./package.ts";
import { requireSkillHub, SkillHubError } from "./errors.ts";
import {
  createSkillHubIdentity,
  type SkillHubIdentity,
  type SkillHubIdentityOptions,
} from "./identity.ts";
import {
  validateSkillHubState,
  skillSlug,
  skillVersion,
  type SkillHubState,
  type SkillRelease,
  type SkillUpload,
} from "./state.ts";
import {
  pickDefaultVersion,
  semverCompare,
} from "./upstream/skillhub/versionUtils.ts";

export interface SkillHubRepositoryOptions extends SkillHubIdentityOptions {
  dataDir: string;
  authority: string;
}

const initInput = z
  .object({ slug: skillSlug, version: skillVersion.optional() })
  .strict();
const commitInput = z
  .object({
    ossKey: z.string().uuid(),
    slug: skillSlug,
    version: skillVersion,
    displayName: z.string().trim().min(1).max(256).optional(),
    summary: z.string().max(4096).optional(),
    description: z.string().max(65536).optional(),
    changelog: z.string().max(16384).optional(),
    visibility: z.enum(["private", "public"]).optional(),
    tags: z.array(z.string()).max(0).optional(),
  })
  .strict();
const reviewInput = z
  .object({
    releaseId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    decision: z.enum(["approved", "rejected", "revoked"]),
    actor: z.string().min(1).max(256),
    reason: z.string().trim().min(1).max(4096),
  })
  .strict();

/** 仅可信宿主可调用；HTTP/签名上传票据与本地审核入口在下一层接线。 */
export function createSkillHubRepository(options: SkillHubRepositoryOptions) {
  const now = options.now ?? Date.now;
  const identity = createSkillHubIdentity(options);
  const store = openStore<SkillHubState>(
    options.dataDir,
    () => ({
      schemaVersion: 1,
      authority: options.authority,
      region: options.region,
      revision: 0,
      subjects: [],
      uploads: [],
      skills: [],
      releases: [],
      audit: [],
    }),
    (value) => validateSkillHubState(value, options.authority, options.region),
  );
  let objects: ReturnType<typeof createSkillObjects>;
  try {
    objects = createSkillObjects(options.dataDir);
    for (const release of store.read().releases) verifiedObject(release);
    objects.sweep(
      new Set(
        store
          .read()
          .uploads.filter(
            (upload) => upload.releaseId || upload.expiresAt > now(),
          )
          .map((upload) => upload.id),
      ),
    );
  } catch (error) {
    store.close();
    throw error;
  }
  let closed = false;
  const writing = new Set<string>();
  const committing = new Set<string>();
  const work = new Set<Promise<unknown>>();

  function active() {
    requireSkillHub(!closed, 503, "SERVICE_UNAVAILABLE");
  }
  function knownOwner(actor: SkillHubIdentity, state = store.read()) {
    identity.assertPrincipal(actor.principal);
    const subject = state.subjects.find(
      (row) => row.ownerId === actor.principal.ownerId,
    );
    requireSkillHub(
      !subject || subject.membershipId === actor.membership.id,
      403,
      "PERMISSION_DENIED",
    );
    requireSkillHub(
      !state.subjects.some(
        (row) =>
          row.membershipId === actor.membership.id &&
          row.ownerId !== actor.principal.ownerId,
      ),
      403,
      "PERMISSION_DENIED",
    );
  }
  async function authenticate(token: string) {
    active();
    const actor = await identity.authenticate(token);
    active();
    knownOwner(actor);
    return actor;
  }
  async function current(original: SkillHubIdentity) {
    const actor = await identity.fromPrincipal(original.principal);
    active();
    knownOwner(actor);
    requireSkillHub(
      actor.membership.id === original.membership.id,
      403,
      "PERMISSION_DENIED",
    );
    return actor;
  }
  function uploadFor(id: string, actor: SkillHubIdentity): SkillUpload {
    active();
    knownOwner(actor);
    const upload = store
      .read()
      .uploads.find(
        (row) =>
          row.id === id &&
          row.ownerId === actor.principal.ownerId &&
          row.membershipId === actor.membership.id,
      );
    requireSkillHub(upload, 404, "OSS_OBJECT_NOT_FOUND");
    return upload;
  }
  function writableUpload(id: string, actor: SkillHubIdentity) {
    const upload = uploadFor(id, actor);
    requireSkillHub(
      !upload.releaseId && upload.expiresAt > now(),
      403,
      "OSS_PUT_EXPIRED",
    );
    requireSkillHub(
      canonical(upload.principal) === canonical(actor.principal),
      403,
      "PERMISSION_DENIED",
    );
    return upload;
  }
  function writableSkill(
    slug: string,
    actor: SkillHubIdentity,
    state = store.read(),
  ) {
    const skill = state.skills.find((row) => row.slug === slug);
    requireSkillHub(
      !skill ||
        (skill.ownerId === actor.principal.ownerId &&
          skill.membershipId === actor.membership.id),
      409,
      "NAME_TAKEN",
    );
    requireSkillHub(!skill || skill.deletedAt === null, 409, "SKILL_DELETED");
    requireSkillHub(
      !skill || skill.unpublishedAt === null,
      409,
      "SKILL_UNPUBLISHED",
    );
    return skill;
  }
  function verifiedObject(release: SkillRelease): Buffer {
    const bytes = objects.read(release.uploadId);
    requireSkillHub(
      bytes.length === release.package.sizeBytes &&
        skillPackageHash(bytes) === release.package.zipSha256,
      503,
      "STORAGE_UNAVAILABLE",
    );
    return bytes;
  }
  function run<T>(fn: () => Promise<T>): Promise<T> {
    const pending = fn();
    work.add(pending);
    void pending.finally(() => work.delete(pending)).catch(() => {});
    return pending;
  }
  function receipt(release: SkillRelease) {
    return {
      slug: release.slug,
      version: release.version,
      status: release.status,
      releaseId: release.id,
    };
  }
  function init(token: string, raw: unknown) {
    return run(async () => {
      const input = initInput.parse(raw);
      const actor = await authenticate(token);
      writableSkill(input.slug, actor);
      const releases = store
        .read()
        .releases.filter((row) => row.slug === input.slug);
      const ordered = [...releases].sort((a, b) =>
        semverCompare(a.version, b.version),
      );
      const latest = ordered.at(-1);
      const occupied = ordered
        .filter((row) => row.status !== "rejected")
        .at(-1);
      const version = skillVersion.parse(
        input.version ??
          pickDefaultVersion(
            undefined,
            latest?.version,
            occupied,
            latest?.status,
          ),
      );
      requireSkillHub(
        !releases.some(
          (row) => row.version === version && row.status !== "rejected",
        ),
        409,
        "VERSION_RACE",
      );
      const existing = store
        .read()
        .uploads.find(
          (row) =>
            row.slug === input.slug &&
            row.version === version &&
            !row.releaseId &&
            row.expiresAt > now() &&
            row.ownerId === actor.principal.ownerId &&
            canonical(row.principal) === canonical(actor.principal),
        );
      if (existing) return { upload: structuredClone(existing), actor };
      const upload: SkillUpload = {
        id: randomUUID(),
        ownerId: actor.principal.ownerId,
        membershipId: actor.membership.id,
        principal: actor.principal,
        slug: input.slug,
        version,
        createdAt: now(),
        expiresAt: Math.min(now() + 15 * 60_000, actor.principal.expiresAt),
        releaseId: null,
      };
      store.transaction((draft) => {
        if (!draft.subjects.some((row) => row.ownerId === upload.ownerId))
          draft.subjects.push({
            ownerId: upload.ownerId,
            membershipId: upload.membershipId,
          });
        draft.uploads.push(upload);
        draft.revision++;
      });
      return { upload: structuredClone(upload), actor };
    });
  }
  function upload(
    id: string,
    actor: SkillHubIdentity,
    source: AsyncIterable<Uint8Array>,
  ) {
    return run(async () => {
      await current(actor);
      writableUpload(id, actor);
      requireSkillHub(
        !writing.has(id) && !committing.has(id),
        409,
        "PUBLISH_BUSY",
      );
      writing.add(id);
      try {
        return await objects.write(
          id,
          source,
          async () => {
            await current(actor);
          },
          () => {
            writableUpload(id, actor);
          },
        );
      } finally {
        writing.delete(id);
      }
    });
  }
  function commit(token: string, raw: unknown) {
    return run(async () => {
      const input = commitInput.parse(raw);
      const actor = await authenticate(token);
      const upload = uploadFor(input.ossKey, actor);
      requireSkillHub(
        upload.slug === input.slug && upload.version === input.version,
        409,
        "VERSION_RACE",
      );
      if (upload.releaseId)
        return receipt(
          store.read().releases.find((row) => row.id === upload.releaseId)!,
        );
      requireSkillHub(upload.expiresAt > now(), 403, "OSS_PUT_EXPIRED");
      requireSkillHub(
        !writing.has(upload.id) && !committing.has(upload.id),
        409,
        "PUBLISH_BUSY",
      );
      committing.add(upload.id);
      try {
        let bytes: Buffer;
        try {
          bytes = objects.read(upload.id);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            throw new SkillHubError(409, "OSS_OBJECT_NOT_FOUND");
          throw error;
        }
        let inspected: InspectedSkillPackage;
        try {
          inspected = await inspectSkillPackage(bytes);
        } catch {
          throw new SkillHubError(
            400,
            "MANIFEST_INVALID",
            "Skill 包结构、路径或元数据无效",
          );
        }
        const fresh = await current(actor);
        const ready = uploadFor(upload.id, fresh);
        requireSkillHub(
          !ready.releaseId && ready.expiresAt > now(),
          403,
          "OSS_PUT_EXPIRED",
        );
        const previous = writableSkill(input.slug, fresh);
        requireSkillHub(
          !store
            .read()
            .releases.some(
              (row) =>
                row.slug === input.slug &&
                row.version === input.version &&
                row.status !== "rejected",
            ),
          409,
          "VERSION_RACE",
        );
        requireSkillHub(
          !previous ||
            input.visibility === undefined ||
            input.visibility === previous.visibility ||
            input.visibility === previous.requestedVisibility,
          400,
          "INVALID_VISIBILITY",
        );
        const {
          skillMarkdown: _markdown,
          name: _name,
          description: _description,
          ...metadata
        } = inspected;
        const release: SkillRelease = {
          id: randomUUID(),
          uploadId: upload.id,
          slug: upload.slug,
          ownerId: upload.ownerId,
          membershipId: upload.membershipId,
          version: upload.version,
          package: metadata,
          status: "pending",
          displayName: fresh.displayName,
          changelog: input.changelog ?? "",
          createdAt: now(),
          decidedAt: null,
          reason: null,
        };
        store.transaction((draft) => {
          let skill = draft.skills.find((row) => row.slug === input.slug);
          if (!skill) {
            skill = {
              slug: input.slug,
              ownerId: upload.ownerId,
              membershipId: upload.membershipId,
              displayName: input.displayName ?? inspected.name,
              summary: input.summary ?? "",
              description: input.description ?? "",
              visibility: "private",
              requestedVisibility:
                input.visibility === "public" ? "public" : null,
              deletedAt: null,
              unpublishedAt: null,
              marketReleaseId: null,
              createdAt: now(),
              updatedAt: now(),
            };
            draft.skills.push(skill);
          } else {
            if (input.displayName !== undefined)
              skill.displayName = input.displayName;
            if (input.summary !== undefined) skill.summary = input.summary;
            if (input.description !== undefined)
              skill.description = input.description;
            skill.updatedAt = now();
          }
          draft.uploads.find((row) => row.id === upload.id)!.releaseId =
            release.id;
          draft.releases.push(release);
          draft.revision++;
        });
        return receipt(release);
      } finally {
        committing.delete(upload.id);
      }
    });
  }
  /** 只供本地审核控制面；HTTP 不得直接暴露。 */
  function review(raw: unknown) {
    active();
    const command = reviewInput.parse(raw);
    return store.transaction((draft) => {
      requireSkillHub(
        draft.revision === command.expectedRevision,
        409,
        "REVIEW_CONFLICT",
      );
      const release = draft.releases.find(
        (row) => row.id === command.releaseId,
      );
      requireSkillHub(release, 404, "NOT_FOUND");
      requireSkillHub(
        command.decision === "revoked"
          ? release.status === "approved"
          : release.status === "pending",
        409,
        "REVIEW_CONFLICT",
      );
      const skill = draft.skills.find((row) => row.slug === release.slug)!;
      release.status = command.decision;
      release.decidedAt = now();
      release.reason = command.reason;
      if (
        command.decision === "approved" &&
        (skill.requestedVisibility === "public" ||
          skill.visibility === "public")
      ) {
        const current = draft.releases.find(
          (row) => row.id === skill.marketReleaseId,
        );
        skill.visibility = "public";
        skill.requestedVisibility = null;
        if (!current || semverCompare(release.version, current.version) > 0)
          skill.marketReleaseId = release.id;
      }
      if (
        command.decision === "revoked" &&
        skill.marketReleaseId === release.id
      )
        skill.marketReleaseId = null;
      draft.audit.push({
        id: randomUUID(),
        actor: command.actor,
        action: command.decision,
        releaseId: release.id,
        at: now(),
        reason: command.reason,
      });
      skill.updatedAt = now();
      draft.revision++;
      return receipt(release);
    });
  }
  async function close() {
    if (closed) return;
    closed = true;
    await Promise.allSettled([...work]);
    store.close();
  }
  return {
    init,
    upload,
    commit,
    review,
    authenticate,
    verifiedObject,
    snapshot: () => structuredClone(store.read()),
    close,
  };
}
