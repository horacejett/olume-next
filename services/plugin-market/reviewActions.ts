import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type * as wire from "./upstream/pluginContributionContract.js";
import { canonical, type openStore } from "./store.ts";
import { requireMarket } from "./errors.ts";
import type { MarketState, Plugin, Release } from "./state.ts";
import { submissionView } from "./views.ts";
import { marketCategory, marketCategoryAction } from "./marketCategory.ts";

/** 审核与运营动作共用原子存储；HTTP 投稿流程只调用事件记录，不提升请求方权限。 */
export function createReviewActions(
  store: ReturnType<typeof openStore<MarketState>>,
  stamp: () => string,
  packagePath: (id: string) => string,
) {
  function event(
    state: MarketState,
    plugin: Plugin,
    release: Release | null,
    type: wire.AuthorHistoryEvent["type"],
    reason: string | null,
    actor: string,
    action: string = type,
  ) {
    const at = stamp();
    state.history.push({
      eventId: randomUUID(),
      pluginId: plugin.id,
      type,
      at,
      releaseId: release?.id ?? null,
      version: release?.version ?? null,
      submissionId: release?.receipt.submissionId ?? null,
      revision: release?.revision ?? null,
      reason,
    });
    state.audit.push({
      id: randomUUID(),
      at,
      actor,
      action,
      pluginId: plugin.id,
      releaseId: release?.id ?? null,
      reason,
    });
    plugin.updatedAt = at;
    state.revision++;
  }

  /** 仅宿主内部调用；不注册公开管理路由，不把普通用户 token 升格成审核者。 */
  function review(input: {
    pluginId: string;
    releaseId: string;
    expectedRelease: z.infer<typeof wire.releaseRevision>;
    decision: "approved" | "rejected";
    reason: string | null;
    actor: string;
  }) {
    requireMarket(
      input.actor.length > 0 &&
        input.actor.length <= 256 &&
        (input.reason === null || input.reason.length <= 10000),
    );
    requireMarket(
      input.decision === "approved" || input.decision === "rejected",
    );
    requireMarket(input.decision !== "rejected" || !!input.reason?.trim());
    return store.transaction((state) => {
      const plugin = state.plugins.find((row) => row.id === input.pluginId);
      const release = state.releases.find(
        (row) => row.id === input.releaseId && row.pluginId === input.pluginId,
      );
      requireMarket(plugin && release, 404, "PLUGIN_NOT_FOUND");
      requireMarket(
        canonical(input.expectedRelease) === canonical(release.revision),
        409,
        "PLUGIN_REVIEW_STALE",
      );
      requireMarket(
        release.reviewStatus === "pending",
        409,
        "PLUGIN_REVIEW_DECIDED",
      );
      release.reviewStatus = input.decision;
      release.reason = input.reason;
      release.decidedAt = stamp();
      if (input.decision === "approved") release.approvedAt = stamp();
      event(state, plugin, release, input.decision, input.reason, input.actor);
      return submissionView(release, false, input.actor);
    });
  }

  function setListing(input: {
    pluginId: string;
    releaseId: string | null;
    marketCategory?: z.infer<typeof marketCategory>;
    actor: string;
    reason: string | null;
  }) {
    requireMarket(
      input.actor.length > 0 &&
        input.actor.length <= 256 &&
        (input.reason === null || input.reason.length <= 10000),
    );
    const category = marketCategory.optional().parse(input.marketCategory);
    requireMarket(category === undefined || input.releaseId !== null);
    store.transaction((state) => {
      const plugin = state.plugins.find((row) => row.id === input.pluginId);
      requireMarket(
        plugin && plugin.status !== "archived",
        404,
        "PLUGIN_NOT_FOUND",
      );
      const release = state.releases.find(
        (row) => row.id === input.releaseId && row.pluginId === plugin.id,
      );
      if (input.releaseId)
        requireMarket(
          release?.reviewStatus === "approved" && !release.revokedAt,
          409,
          "RELEASE_UNAVAILABLE",
        );
      if (release) {
        release.listedAt ??= stamp();
        plugin.listedAt ??= stamp();
        plugin.status = "active";
        plugin.currentReleaseId = release.id;
        event(
          state,
          plugin,
          release,
          "current_changed",
          input.reason,
          input.actor,
        );
        if (category !== undefined) {
          state.audit.push({
            id: randomUUID(),
            at: stamp(),
            actor: input.actor,
            action: marketCategoryAction,
            pluginId: plugin.id,
            releaseId: release.id,
            reason: category,
          });
        }
      } else {
        plugin.status = "disabled";
        event(state, plugin, null, "disabled", input.reason, input.actor);
      }
    });
  }

  function setSubmitPermission(input: {
    pluginId: string;
    ownerId: string;
    allowed: boolean;
    actor: string;
  }) {
    requireMarket(
      input.actor.length > 0 &&
        input.actor.length <= 256 &&
        input.ownerId.length > 0 &&
        input.ownerId.length <= 256,
    );
    store.transaction((state) => {
      const plugin = state.plugins.find((row) => row.id === input.pluginId);
      requireMarket(plugin, 404, "PLUGIN_NOT_FOUND");
      plugin.submitters = plugin.submitters.filter(
        (ownerId) => ownerId !== input.ownerId,
      );
      if (input.allowed) plugin.submitters.push(input.ownerId);
      state.audit.push({
        id: randomUUID(),
        at: stamp(),
        actor: input.actor,
        action: input.allowed ? "submit.grant" : "submit.revoke",
        pluginId: plugin.id,
        releaseId: null,
        reason: null,
      });
      state.revision++;
    });
  }

  function inspectReview(pluginId: string, releaseId: string) {
    const state = store.read();
    const release = state.releases.find(
      (row) => row.id === releaseId && row.pluginId === pluginId,
    );
    requireMarket(release, 404, "RELEASE_UNAVAILABLE");
    return {
      pluginId,
      releaseId,
      revision: release.revision,
      submittedAt: release.receipt.submittedAt,
      subject: state.subjects.find((row) => row.ownerId === release.ownerId)!
        .subject,
      accountId: release.ownerId,
      source: release.receipt.source,
      manifest: structuredClone(release.manifest),
      displayAuthorSnapshot: release.displayAuthor,
      reviewStatus: release.reviewStatus,
      reason: release.reason,
      sha256: release.sha256,
      sizeBytes: release.sizeBytes,
      packageFile: packagePath(release.operationId),
    };
  }

  function pendingReviews(input: { after?: string; limit?: number } = {}) {
    const pending = store
      .read()
      .releases.filter((row) => row.reviewStatus === "pending");
    const limit = input.limit ?? 10;
    requireMarket(Number.isInteger(limit) && limit >= 1 && limit <= 10);
    const offset = input.after
      ? pending.findIndex((row) => row.id === input.after) + 1
      : 0;
    requireMarket(!input.after || offset > 0, 409, "REVIEW_LIST_CHANGED");
    const rows = pending.slice(offset, offset + limit);
    return {
      releases: rows.map((row) => inspectReview(row.pluginId, row.id)),
      nextCursor: offset + limit < pending.length ? rows.at(-1)!.id : null,
    };
  }

  function revoke(input: {
    pluginId: string;
    releaseId: string;
    expectedRelease: z.infer<typeof wire.releaseRevision>;
    reason: string;
    actor: string;
  }) {
    requireMarket(
      input.actor.length > 0 &&
        input.actor.length <= 256 &&
        input.reason.trim().length > 0 &&
        input.reason.length <= 10000,
    );
    store.transaction((state) => {
      const plugin = state.plugins.find((row) => row.id === input.pluginId);
      const release = state.releases.find(
        (row) => row.id === input.releaseId && row.pluginId === input.pluginId,
      );
      requireMarket(plugin && release, 404, "RELEASE_UNAVAILABLE");
      requireMarket(
        canonical(input.expectedRelease) === canonical(release.revision),
        409,
        "PLUGIN_REVIEW_STALE",
      );
      if (release.revokedAt) return;
      release.revokedAt = stamp();
      event(state, plugin, release, "revoked", input.reason, input.actor);
    });
  }
  return {
    event,
    review,
    setListing,
    setSubmitPermission,
    inspectReview,
    pendingReviews,
    revoke,
  };
}
