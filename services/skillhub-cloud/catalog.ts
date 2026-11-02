import JSZip from "jszip";
import { z } from "zod";
import type { createSkillHubRepository } from "./repository.ts";
import type { SkillHubIdentity } from "./identity.ts";
import type { SkillHubState, SkillRecord, SkillRelease } from "./state.ts";
import { skillSlug, skillVersion } from "./state.ts";
import { requireSkillHub, SkillHubError } from "./errors.ts";
import { semverCompare } from "./upstream/skillhub/versionUtils.ts";
import type { HubSkillInfoForDesktop } from "./upstream/skillhub/infoMapping.ts";

export type SkillCatalogScope = "native" | "market" | "team";
export interface SkillSelection {
  skill: SkillRecord;
  release: SkillRelease;
}
const scopeInput = z.enum(["native", "market", "team"]).default("native");
const listInput = z
  .object({
    page: z.number().int().min(1).max(100_000).default(1),
    pageSize: z.number().int().min(1).max(100).default(24),
    scope: z.enum(["all", "market", "team"]).default("all"),
    q: z.string().max(256).default(""),
    category: z.string().max(128).optional(),
    sort: z
      .enum(["trending", "downloads", "updated_at", "created_at"])
      .default("updated_at"),
    order: z.enum(["asc", "desc"]).default("desc"),
    mine: z.boolean().default(false),
    available: z.boolean().default(false),
    installedSkills: z
      .array(
        z.object({ slug: skillSlug, version: z.string().max(64) }).strict(),
      )
      .max(10_000)
      .default([]),
  })
  .strict();

function own(skill: SkillRecord, actor: SkillHubIdentity) {
  return (
    skill.ownerId === actor.principal.ownerId &&
    skill.membershipId === actor.membership.id
  );
}
function latest(releases: SkillRelease[]): SkillRelease | undefined {
  return [...releases]
    .sort((a, b) => semverCompare(a.version, b.version))
    .at(-1);
}

/** scope 是授权条件，不能只用于列表后在文件/下载入口丢弃。 */
export function selectSkill(
  state: SkillHubState,
  actor: SkillHubIdentity,
  slug: string,
  scope: SkillCatalogScope,
  version?: string,
): SkillSelection {
  const skill = state.skills.find(
    (row) => row.slug === slug && row.deletedAt === null,
  );
  requireSkillHub(skill && scope !== "team", 404, "NOT_FOUND");
  const releases = state.releases.filter((row) => row.slug === slug);
  if (scope === "native") {
    requireSkillHub(own(skill, actor), 404, "NOT_FOUND");
    const release = latest(
      releases.filter((row) => !version || row.version === version),
    );
    requireSkillHub(release, 404, "NOT_FOUND");
    return { skill, release };
  }
  requireSkillHub(
    skill.visibility === "public" &&
      skill.unpublishedAt === null &&
      skill.marketReleaseId,
    404,
    "NOT_FOUND",
  );
  const release = version
    ? releases.find(
        (row) => row.version === version && row.status === "approved",
      )
    : releases.find((row) => row.id === skill.marketReleaseId);
  requireSkillHub(release?.status === "approved", 404, "NOT_FOUND");
  return { skill, release };
}

function infoView(
  state: SkillHubState,
  actor: SkillHubIdentity,
  selection: SkillSelection,
  scope: SkillCatalogScope,
): HubSkillInfoForDesktop {
  const { skill, release } = selection;
  const presentation =
    scope === "market"
      ? { ...release.presentation, ...skill.publicMetadata }
      : skill;
  const isMine = own(skill, actor);
  const market = state.releases.find((row) => row.id === skill.marketReleaseId);
  const pending =
    scope === "native"
      ? latest(
          state.releases.filter(
            (row) => row.slug === skill.slug && row.status === "pending",
          ),
        )
      : undefined;
  const visibilityRequest = state.visibilityRequests
    .filter((row) => row.slug === skill.slug)
    .at(-1);
  return {
    slug: skill.slug,
    displayName: presentation.displayName,
    summary: presentation.summary,
    description: presentation.description,
    version: release.version,
    ...(market ? { marketVersion: market.version } : {}),
    ...(pending
      ? { pendingVersion: { version: pending.version, status: pending.status } }
      : {}),
    ...(scope === "native" && skill.requestedVisibility
      ? {
          visibilityReview: {
            requestedVisibility: "public" as const,
            status:
              visibilityRequest?.status === "rejected" ||
              release.status === "rejected"
                ? ("rejected" as const)
                : ("pending" as const),
            ...((visibilityRequest?.reason ?? release.reason)
              ? {
                  reason:
                    visibilityRequest?.reason ?? release.reason ?? undefined,
                }
              : {}),
          },
        }
      : {}),
    folderHash: release.package.folderHash,
    fileHash: release.package.zipSha256,
    owner: {
      type: "personal",
      slug: skill.membershipId,
      name: release.displayName,
    },
    publisher: { name: release.displayName },
    visibility: skill.visibility,
    moderationStatus: release.status,
    updatedAt: new Date(
      scope === "market"
        ? (skill.publicMetadata?.updatedAt ??
            release.decidedAt ??
            release.createdAt)
        : skill.updatedAt,
    ).toISOString(),
    isMine,
    isCreator: isMine,
    canManage: isMine,
    categories: [],
    tags: [],
  };
}

export function createSkillCatalog(
  repository: ReturnType<typeof createSkillHubRepository>,
) {
  async function selection(
    token: string,
    slug: string,
    rawScope?: SkillCatalogScope,
    version?: string,
  ) {
    skillSlug.parse(slug);
    if (version !== undefined) skillVersion.parse(version);
    const scope = scopeInput.parse(rawScope);
    const actor = await repository.authenticate(token);
    const state = repository.snapshot();
    return {
      state,
      actor,
      scope,
      selected: selectSkill(state, actor, slug, scope, version),
    };
  }
  async function info(token: string, slug: string, scope?: SkillCatalogScope) {
    skillSlug.parse(slug);
    const parsedScope = scopeInput.parse(scope);
    const actor = await repository.authenticate(token);
    const state = repository.snapshot();
    const skill = state.skills.find((row) => row.slug === slug);
    if (
      parsedScope === "native" &&
      skill?.deletedAt !== null &&
      skill &&
      own(skill, actor)
    )
      return { deleted: true as const };
    return infoView(
      state,
      actor,
      selectSkill(state, actor, slug, parsedScope),
      parsedScope,
    );
  }
  async function list(token: string, raw: unknown = {}) {
    const input = listInput.parse(raw);
    const actor = await repository.authenticate(token);
    const state = repository.snapshot();
    const scope = input.mine
      ? "native"
      : input.scope === "team"
        ? "team"
        : "market";
    const installed = new Set(input.installedSkills.map((row) => row.slug));
    const results: SkillSelection[] = [];
    const query = input.q.trim().toLowerCase();
    for (const skill of state.skills) {
      if (
        input.category ||
        (input.available && (own(skill, actor) || installed.has(skill.slug)))
      )
        continue;
      try {
        const selected = selectSkill(state, actor, skill.slug, scope);
        const presentation =
          scope === "market"
            ? { ...selected.release.presentation, ...skill.publicMetadata }
            : skill;
        if (
          query &&
          ![
            skill.slug,
            presentation.displayName,
            presentation.summary,
            presentation.description,
          ].some((field) => field.toLowerCase().includes(query))
        )
          continue;
        results.push(selected);
      } catch (error) {
        if (!(error instanceof SkillHubError && error.status === 404))
          throw error;
      }
    }
    const direction = input.order === "asc" ? 1 : -1;
    const updatedAt = (item: SkillSelection) =>
      scope === "market"
        ? (item.skill.publicMetadata?.updatedAt ??
          item.release.decidedAt ??
          item.release.createdAt)
        : item.skill.updatedAt;
    results.sort(
      (a, b) =>
        direction *
        ((input.sort === "created_at"
          ? a.skill.createdAt - b.skill.createdAt
          : updatedAt(a) - updatedAt(b)) ||
          a.skill.slug.localeCompare(b.skill.slug)),
    );
    const offset = (input.page - 1) * input.pageSize;
    return {
      items: results
        .slice(offset, offset + input.pageSize)
        .map((item) => infoView(state, actor, item, scope)),
      total: results.length,
    };
  }
  async function batch(token: string, raw: unknown, scope?: SkillCatalogScope) {
    const { slugs } = z
      .object({ slugs: z.array(skillSlug).max(100) })
      .strict()
      .parse(raw);
    const actor = await repository.authenticate(token);
    const state = repository.snapshot();
    const catalogScope = scopeInput.parse(scope);
    const items: HubSkillInfoForDesktop[] = [];
    for (const slug of new Set(slugs)) {
      try {
        items.push(
          infoView(
            state,
            actor,
            selectSkill(state, actor, slug, catalogScope),
            catalogScope,
          ),
        );
      } catch (error) {
        if (!(error instanceof SkillHubError && error.status === 404))
          throw error;
      }
    }
    return { items };
  }
  async function versions(
    token: string,
    slug: string,
    scope?: SkillCatalogScope,
  ) {
    const value = await selection(token, slug, scope);
    const releases = value.state.releases.filter(
      (row) =>
        row.slug === slug &&
        (value.scope === "native" || row.status === "approved"),
    );
    // 被拒后同版本重发仅投影最近一次；审核历史仍在独立 release 与 audit 中。
    const byVersion = new Map(releases.map((row) => [row.version, row]));
    return [...byVersion.values()]
      .sort((a, b) => semverCompare(b.version, a.version))
      .map((row) => ({
        version: row.version,
        status: row.status,
        moderationStatus: row.status,
        createdAt: new Date(row.createdAt).toISOString(),
        changelog: row.changelog,
      }));
  }
  async function scan(
    token: string,
    slug: string,
    scope?: SkillCatalogScope,
    version?: string,
  ) {
    const { selected } = await selection(token, slug, scope, version);
    return {
      status: selected.release.status,
      reviewType: "manual",
      ...(selected.release.status === "rejected"
        ? { rejectionReason: selected.release.reason ?? "人工审核未通过" }
        : {}),
    };
  }
  async function files(
    token: string,
    slug: string,
    scope?: SkillCatalogScope,
    version?: string,
    includeHashes = false,
  ) {
    const { selected } = await selection(token, slug, scope, version);
    return {
      slug,
      version: selected.release.version,
      files: selected.release.package.files.map((file) => ({
        path: file.path,
        size: file.sizeBytes,
        language: "plaintext",
        truncated: file.sizeBytes > 256 * 1024,
        ...(includeHashes ? { sha256: file.sha256 } : {}),
      })),
    };
  }
  async function file(
    token: string,
    slug: string,
    filePath: string,
    scope?: SkillCatalogScope,
    version?: string,
  ) {
    const before = await selection(token, slug, scope, version);
    const metadata = before.selected.release.package.files.find(
      (row) => row.path === filePath,
    );
    requireSkillHub(metadata, 404, "NOT_FOUND");
    const archive = await JSZip.loadAsync(
      repository.verifiedObject(before.selected.release),
    );
    const entry = archive.file(metadata.path);
    requireSkillHub(entry, 503, "STORAGE_UNAVAILABLE");
    // 文件大小已经在 commit 验过，但展示只收集前 256 KiB，避免大二进制占满内存。
    const chunks: Buffer[] = [];
    let remaining = 256 * 1024;
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream() as NodeJS.ReadableStream & {
        destroy(): void;
      };
      stream.on("error", reject);
      stream.on("data", (chunk: Buffer) => {
        if (!remaining) return;
        const part = chunk.subarray(0, remaining);
        chunks.push(part);
        remaining -= part.length;
        if (!remaining) {
          stream.destroy();
          resolve();
        }
      });
      stream.on("end", resolve);
    });
    const after = await selection(token, slug, scope, version);
    requireSkillHub(
      after.actor.principal.ownerId === before.actor.principal.ownerId &&
        after.actor.membership.id === before.actor.membership.id &&
        after.selected.release.id === before.selected.release.id,
      409,
      "RESOURCE_CHANGED",
    );
    return {
      path: metadata.path,
      size: metadata.sizeBytes,
      language: "plaintext",
      truncated: metadata.sizeBytes > 256 * 1024,
      content: Buffer.concat(chunks).toString("utf8"),
    };
  }
  return { info, list, batch, versions, scan, files, file, selection };
}
