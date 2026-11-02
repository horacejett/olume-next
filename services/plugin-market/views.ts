import type {
  ContributionOperation,
  SubmissionView,
  MyPluginSummary,
  AuthorHistoryEvent,
} from "./upstream/pluginContributionContract.js";
import type { MarketState, Plugin, Release, Operation } from "./state.ts";
import type { GhostManifest } from "./upstream/protocol/src/manifest.js";

export function submissionView(
  release: Release,
  canSubmit: boolean,
  ownerId: string,
): SubmissionView {
  return {
    submissionId: release.receipt.submissionId,
    releaseId: release.id,
    version: release.version,
    submittedAt: release.receipt.submittedAt,
    approvedAt: release.approvedAt,
    cancelledAt: release.cancelledAt,
    actions: {
      canCancelReview:
        canSubmit &&
        release.ownerId === ownerId &&
        release.reviewStatus === "pending",
    },
    publishSource: "community_upload",
    source: release.receipt.source,
    revision: release.revision,
    revisionState: "current",
    reviewStatus: release.reviewStatus,
    decidedAt: release.decidedAt,
    reason: release.reason,
  };
}
export function operationView(
  state: MarketState,
  op: Operation,
  now: number,
): ContributionOperation {
  const release = state.releases.find((item) => item.operationId === op.id);
  const plugin =
    release && state.plugins.find((item) => item.id === release.pluginId);
  return {
    subject: op.subject,
    operationId: op.id,
    status:
      !["succeeded", "failed", "expired"].includes(op.status) &&
      Date.parse(op.expiresAt) <= now
        ? "expired"
        : op.status,
    createdAt: op.createdAt,
    updatedAt: op.updatedAt,
    expiresAt: op.expiresAt,
    receipt: op.receipt,
    failure: op.failure,
    submission: release
      ? submissionView(
          release,
          plugin?.submitters.includes(op.ownerId) === true,
          op.ownerId,
        )
      : null,
  };
}
/** 隐私只改读取投影；原始下载字节、作者绑定及昵称快照保持。 */
export function displayManifest(manifest: GhostManifest): GhostManifest {
  const result = { ...manifest };
  delete result.author;
  return result;
}
export function canManage(plugin: Plugin, ownerId: string) {
  return plugin.submitters.includes(ownerId);
}
export function ownReleases(
  state: MarketState,
  plugin: Plugin,
  ownerId: string,
): Release[] {
  return state.releases
    .filter(
      (item) =>
        item.pluginId === plugin.id &&
        (canManage(plugin, ownerId) || item.ownerId === ownerId),
    )
    .reverse();
}
export function historyView(
  state: MarketState,
  plugin: Plugin,
  ownerId: string,
): AuthorHistoryEvent[] {
  const visible = new Set(
    ownReleases(state, plugin, ownerId).map((item) => item.id),
  );
  return state.history
    .filter(
      (item) =>
        item.pluginId === plugin.id &&
        (canManage(plugin, ownerId) ||
          (item.releaseId && visible.has(item.releaseId))),
    )
    .reverse()
    .map(({ pluginId: _pluginId, ...item }) => item);
}
export function marketAvailable(
  plugin: Plugin,
  release: Release | undefined,
): release is Release {
  return (
    plugin.status === "active" &&
    !!release &&
    release.reviewStatus === "approved" &&
    release.revokedAt === null &&
    release.listedAt !== null
  );
}
export function pluginView(
  state: MarketState,
  plugin: Plugin,
  ownerId: string,
  icon: (release: Release) => MyPluginSummary["icon"],
): MyPluginSummary {
  const latest = ownReleases(state, plugin, ownerId)[0];
  const current = state.releases.find(
    (item) => item.id === plugin.currentReleaseId,
  );
  const available = marketAvailable(plugin, current);
  const shown = latest ?? (available ? current : undefined);
  return {
    pluginId: plugin.id,
    ghostId: plugin.ghostId,
    scope: "public",
    namespace: null,
    name: shown?.manifest.name ?? plugin.ghostId,
    description: shown?.manifest.description ?? null,
    displayAuthor: null,
    publisherKind: "personal",
    authorSettings: {
      anonymous: plugin.anonymous,
      canEdit: plugin.authorId === ownerId,
    },
    icon: shown ? icon(shown) : null,
    market: {
      pluginStatus: plugin.status,
      currentRelease:
        current && current.listedAt
          ? {
              releaseId: current.id,
              version: current.version,
              sha256: current.sha256,
              reviewStatus: current.reviewStatus,
              revokedAt: current.revokedAt,
            }
          : null,
      available,
      unavailableReason: available
        ? null
        : plugin.status === "active"
          ? current
            ? "release_unavailable"
            : "not_listed"
          : plugin.status,
    },
    latestSubmission: latest
      ? submissionView(latest, canManage(plugin, ownerId), ownerId)
      : null,
    updatedAt: canManage(plugin, ownerId)
      ? plugin.updatedAt
      : ([shown?.receipt.submittedAt, shown?.decidedAt]
          .filter((value): value is string => !!value)
          .sort()
          .at(-1) ?? plugin.updatedAt),
    actions: {
      canSubmit: canManage(plugin, ownerId) && plugin.status !== "archived",
      canViewMarket: available,
    },
  };
}
