import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { openStore } from "./store.ts";
import type { SkillHubState, SkillRelease } from "./state.ts";
import { requireSkillHub } from "./errors.ts";
import { semverCompare } from "./upstream/skillhub/versionUtils.ts";

const reviewInput = z
  .object({
    releaseId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    decision: z.enum(["approved", "rejected", "revoked"]),
    actor: z.string().min(1).max(256),
    reason: z.string().trim().min(1).max(4096),
  })
  .strict();

export function receipt(release: SkillRelease) {
  return {
    slug: release.slug,
    version: release.version,
    status: release.status,
    releaseId: release.id,
  };
}

/** 只供本地审核控制面；普通 HTTP 调用方不能获得该入口。 */
export function createSkillReview(
  store: ReturnType<typeof openStore<SkillHubState>>,
  now: () => number,
  active: () => void,
) {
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
      requireSkillHub(
        command.decision !== "approved" ||
          (skill.deletedAt === null && skill.unpublishedAt === null),
        409,
        "REVIEW_CONFLICT",
      );
      release.status = command.decision;
      const decidedAt = now();
      release.decidedAt = decidedAt;
      release.reason = command.reason;
      if (
        command.decision === "approved" &&
        !draft.visibilityRequests.some(
          (row) => row.slug === skill.slug && row.status === "pending",
        ) &&
        (skill.visibility === "public" ||
          (skill.requestedVisibility === "public" &&
            !draft.visibilityRequests.some((row) => row.slug === skill.slug)))
      ) {
        const current = draft.releases.find(
          (row) => row.id === skill.marketReleaseId,
        );
        skill.visibility = "public";
        skill.requestedVisibility = null;
        if (!current || semverCompare(release.version, current.version) > 0) {
          skill.marketReleaseId = release.id;
          skill.publicMetadata = null;
        }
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
        at: decidedAt,
        reason: command.reason,
      });
      skill.updatedAt = now();
      draft.revision++;
      return receipt(release);
    });
  }
  return review;
}
