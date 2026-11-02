import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { openStore } from "./store.ts";
import type { SkillHubIdentity } from "./identity.ts";
import {
  skillPresentation,
  skillSlug,
  type SkillHubState,
  type SkillRecord,
  type SkillManagementEvent,
} from "./state.ts";
import { requireSkillHub } from "./errors.ts";
import { semverCompare } from "./upstream/skillhub/versionUtils.ts";

const visibilityInput = z
  .object({
    visibility: z.enum(["private", "public", "shared"]),
    teamSlug: z.string().nullable().optional(),
    visibleSlugs: z.array(z.string()).optional(),
  })
  .strict();
const metadataInput = skillPresentation
  .partial()
  .extend({
    displayName: z.string().trim().min(1).max(256).optional(),
    tags: z.array(z.string()).optional(),
    contentLocale: z.enum(["zh-CN", "zh-TW", "en", "ja", "ko"]).optional(),
    visibility: z.enum(["private", "public", "shared"]).optional(),
    teamSlug: z.string().nullable().optional(),
  })
  .strict();
const reviewInput = z
  .object({
    requestId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    decision: z.enum(["approved", "rejected"]),
    actor: z.string().min(1).max(256),
    reason: z.string().trim().min(1).max(4096),
  })
  .strict();

interface ManagementOptions {
  store: ReturnType<typeof openStore<SkillHubState>>;
  authenticate(token: string): Promise<SkillHubIdentity>;
  run<T>(work: () => Promise<T>): Promise<T>;
  active(): void;
  now(): number;
}

/** 用户管理动作与版本发布独立；公开请求的审核快照不跟随后续资料变化。 */
export function createSkillManagement({
  store,
  authenticate,
  run,
  active,
  now,
}: ManagementOptions) {
  function owned(
    state: SkillHubState,
    slug: string,
    actor: SkillHubIdentity,
    deleted = false,
  ) {
    const skill = state.skills.find((row) => row.slug === slug);
    requireSkillHub(
      skill &&
        skill.ownerId === actor.principal.ownerId &&
        skill.membershipId === actor.membership.id &&
        (deleted || skill.deletedAt === null),
      404,
      "NOT_FOUND",
    );
    return skill;
  }
  function event(
    state: SkillHubState,
    slug: string,
    actor: string,
    action: SkillManagementEvent["action"],
    fields: SkillManagementEvent["fields"] = null,
    reviewId: string | null = null,
    reason: string | null = null,
  ) {
    const record: SkillManagementEvent = {
      id: randomUUID(),
      slug,
      actor,
      action,
      at: now(),
      fields,
      reviewId,
      reason,
    };
    state.managementAudit.push(record);
    return record.at;
  }
  function cancelPublicRequest(
    state: SkillHubState,
    skill: SkillRecord,
    actor: string,
    reason: string,
  ) {
    for (const request of state.visibilityRequests.filter(
      (row) => row.slug === skill.slug && row.status === "pending",
    )) {
      request.status = "cancelled";
      request.decisionActor = actor;
      request.reason = reason;
      request.decidedAt = event(
        state,
        skill.slug,
        actor,
        "public-cancelled",
        null,
        request.id,
        reason,
      );
    }
    skill.requestedVisibility = null;
  }
  function visibilityResult(skill: SkillRecord) {
    return {
      slug: skill.slug,
      visibility: skill.visibility,
      ...(skill.requestedVisibility
        ? { requestedVisibility: "public", reviewStatus: "pending" }
        : {}),
    };
  }
  function setVisibility(
    state: SkillHubState,
    skill: SkillRecord,
    visibility: "private" | "public",
    actor: string,
  ) {
    if (visibility === "private") {
      cancelPublicRequest(state, skill, actor, "用户改为私有");
      skill.visibility = "private";
      skill.marketReleaseId = null;
      skill.publicMetadata = null;
      skill.unpublishedAt = null;
      event(state, skill.slug, actor, "private");
      return visibilityResult(skill);
    }
    if (
      skill.visibility === "public" &&
      skill.marketReleaseId &&
      skill.unpublishedAt === null
    )
      return visibilityResult(skill);
    const pending = state.visibilityRequests.find(
      (row) => row.slug === skill.slug && row.status === "pending",
    );
    if (pending) return visibilityResult(skill);
    const release = state.releases
      .filter(
        (row) =>
          row.slug === skill.slug &&
          (row.status === "approved" || row.status === "pending"),
      )
      .sort((a, b) => semverCompare(a.version, b.version))
      .at(-1);
    requireSkillHub(release, 409, "NO_PUBLISHABLE_VERSION");
    const request = {
      id: randomUUID(),
      slug: skill.slug,
      releaseId: release.id,
      ownerId: skill.ownerId,
      membershipId: skill.membershipId,
      presentation: {
        displayName: skill.displayName,
        summary: skill.summary,
        description: skill.description,
      },
      status: "pending" as const,
      createdAt: now(),
      decidedAt: null,
      decisionActor: null,
      reason: null,
    };
    state.visibilityRequests.push(request);
    request.createdAt = event(
      state,
      skill.slug,
      actor,
      "public-request",
      null,
      request.id,
    );
    skill.requestedVisibility = "public";
    skill.visibility = "private";
    skill.marketReleaseId = null;
    skill.publicMetadata = null;
    skill.unpublishedAt = null;
    return visibilityResult(skill);
  }
  function personalScope(input: {
    visibility?: string;
    teamSlug?: string | null;
    visibleSlugs?: string[];
  }) {
    requireSkillHub(
      input.visibility !== "shared" &&
        !input.teamSlug &&
        !input.visibleSlugs?.length,
      403,
      "UNSUPPORTED_CAPABILITY",
    );
  }
  function mutate<T>(
    token: string,
    slug: string,
    operation: (
      state: SkillHubState,
      skill: SkillRecord,
      actor: SkillHubIdentity,
    ) => T,
    includeDeleted = false,
  ) {
    skillSlug.parse(slug);
    return run(async () => {
      const actor = await authenticate(token);
      return store.transaction((draft) => {
        const skill = owned(draft, slug, actor, includeDeleted);
        const result = operation(draft, skill, actor);
        skill.updatedAt = now();
        draft.revision++;
        return result;
      });
    });
  }
  function update(token: string, slug: string, raw: unknown) {
    const input = metadataInput.parse(raw);
    personalScope(input);
    requireSkillHub(!input.tags?.length, 400, "INVALID_TAGS");
    return mutate(token, slug, (draft, skill, actor) => {
      const fields = skillPresentation
        .partial()
        .parse(
          Object.fromEntries(
            Object.entries(input).filter(([key]) =>
              ["displayName", "summary", "description"].includes(key),
            ),
          ),
        );
      const changed = Object.keys(fields).length > 0;
      Object.assign(skill, fields);
      if (input.contentLocale) skill.contentLocale = input.contentLocale;
      if (changed) {
        // 只合并用户显式 PATCH 的字段；不得把其他待审 native 字段夹带进公共目录。
        if (skill.visibility === "public")
          skill.publicMetadata = {
            ...skill.publicMetadata,
            ...fields,
            updatedAt: now(),
          };
        cancelPublicRequest(
          draft,
          skill,
          actor.membership.id,
          "资料已修改，请重新提交公开审核",
        );
        event(draft, slug, actor.membership.id, "metadata", fields);
      }
      if (input.visibility)
        setVisibility(
          draft,
          skill,
          input.visibility as "private" | "public",
          actor.membership.id,
        );
      return { updated: true };
    });
  }
  function changeVisibility(token: string, slug: string, raw: unknown) {
    const input = visibilityInput.parse(raw);
    personalScope(input);
    return mutate(token, slug, (draft, skill, actor) =>
      setVisibility(
        draft,
        skill,
        input.visibility as "private" | "public",
        actor.membership.id,
      ),
    );
  }
  function hide(
    token: string,
    slug: string,
    action: "deleted" | "unpublished",
  ) {
    return mutate(
      token,
      slug,
      (draft, skill, actor) => {
        cancelPublicRequest(
          draft,
          skill,
          actor.membership.id,
          action === "deleted" ? "用户删除技能" : "用户下架技能",
        );
        skill.marketReleaseId = null;
        skill.publicMetadata = null;
        skill.visibility = "private";
        if (action === "deleted") skill.deletedAt ??= now();
        else skill.unpublishedAt ??= now();
        event(draft, slug, actor.membership.id, action);
        return { [action]: true };
      },
      action === "deleted",
    );
  }
  async function visibility(token: string, slug: string) {
    skillSlug.parse(slug);
    const actor = await authenticate(token);
    owned(store.read(), slug, actor);
    return { sharedTeams: [], visibleDepts: [] };
  }
  function reviewVisibility(raw: unknown) {
    active();
    const input = reviewInput.parse(raw);
    return store.transaction((draft) => {
      requireSkillHub(
        draft.revision === input.expectedRevision,
        409,
        "REVIEW_CONFLICT",
      );
      const request = draft.visibilityRequests.find(
        (row) => row.id === input.requestId,
      );
      requireSkillHub(request?.status === "pending", 409, "REVIEW_CONFLICT");
      const skill = draft.skills.find((row) => row.slug === request.slug)!;
      const release = draft.releases.find(
        (row) => row.id === request.releaseId,
      )!;
      requireSkillHub(
        skill.deletedAt === null &&
          skill.unpublishedAt === null &&
          skill.requestedVisibility === "public",
        409,
        "REVIEW_CONFLICT",
      );
      if (input.decision === "approved") {
        requireSkillHub(
          release.status === "approved",
          409,
          "VERSION_NOT_APPROVED",
        );
        skill.visibility = "public";
        skill.requestedVisibility = null;
        skill.marketReleaseId = release.id;
        skill.publicMetadata = { ...request.presentation, updatedAt: now() };
      }
      request.status = input.decision;
      request.reason = input.reason;
      request.decisionActor = input.actor;
      request.decidedAt = event(
        draft,
        skill.slug,
        input.actor,
        input.decision === "approved" ? "public-approved" : "public-rejected",
        null,
        request.id,
        input.reason,
      );
      skill.updatedAt = now();
      draft.revision++;
      return {
        slug: skill.slug,
        visibility: skill.visibility,
        reviewStatus: request.status,
      };
    });
  }
  return { update, changeVisibility, visibility, hide, reviewVisibility };
}
