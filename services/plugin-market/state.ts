import { z } from "zod";
import * as wire from "./upstream/pluginContributionContract.js";
import {
  validateGhostManifest,
  type GhostManifest,
} from "./upstream/protocol/src/manifest.js";
import { requireMarket } from "./errors.ts";
import { canonical } from "./store.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { marketCategory, marketCategoryAction } from "./marketCategory.ts";

const identity = z.string().min(1).max(256);
const uuid = z.string().uuid();
const pluginId = z.string().regex(/^c[a-z0-9]{24}$/);
const timestamp = z.string().datetime();
const principal = z
  .object({
    ownerId: identity,
    sessionId: identity,
    deviceId: identity,
    region: z.enum(["cn", "global"]),
    expiresAt: z.number().finite(),
  })
  .strict();
const receipt = wire.contributionReceipt;
const operation = z
  .object({
    id: uuid,
    ownerId: identity,
    principal,
    subject: wire.contributionSubject,
    key: uuid,
    request: wire.contributionRequest,
    createdAt: timestamp,
    updatedAt: timestamp,
    expiresAt: timestamp,
    status: wire.operationStatus,
    retryAt: z.number().finite(),
    receipt: receipt.nullable(),
    failure: z.object({ code: z.string(), message: z.string() }).nullable(),
  })
  .strict();
const release = z
  .object({
    id: uuid,
    pluginId,
    operationId: uuid,
    ownerId: identity,
    version: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sizeBytes: z.number().int().positive().max(134217728),
    manifest: z.custom<GhostManifest>(
      (value) => validateGhostManifest(value).ok,
    ),
    displayAuthor: z.string().max(100),
    revision: wire.releaseRevision,
    receipt,
    reviewStatus: z.enum(["pending", "approved", "rejected", "cancelled"]),
    decidedAt: timestamp.nullable(),
    approvedAt: timestamp.nullable(),
    cancelledAt: timestamp.nullable(),
    revokedAt: timestamp.nullable(),
    listedAt: timestamp.nullable(),
    reason: z.string().nullable(),
    icon: z
      .object({
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        sizeBytes: z.number().int().positive().max(524288),
        mimeType: z.string(),
      })
      .nullable(),
  })
  .strict();
const plugin = z
  .object({
    id: pluginId,
    ghostId: identity,
    authorId: identity,
    submitters: z.array(identity),
    anonymous: z.boolean(),
    status: z.enum(["active", "disabled", "archived"]),
    currentReleaseId: uuid.nullable(),
    listedAt: timestamp.nullable(),
    updatedAt: timestamp,
  })
  .strict();
const history = wire.authorHistoryEvent.extend({ pluginId });
const schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: z.string().url(),
    region: z.enum(["cn", "global"]),
    secret: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.number().int().nonnegative(),
    subjects: z.array(
      z
        .object({ ownerId: identity, subject: wire.contributionSubject })
        .strict(),
    ),
    operations: z.array(operation),
    plugins: z.array(plugin),
    releases: z.array(release),
    history: z.array(history),
    audit: z.array(
      z.object({
        id: uuid,
        at: timestamp,
        actor: identity,
        action: z.string(),
        pluginId,
        releaseId: uuid.nullable(),
        reason: z.string().nullable(),
      }),
    ),
  })
  .strict();
export interface MarketState extends z.infer<typeof schema> {}
export interface Operation extends z.infer<typeof operation> {}
export interface Release extends z.infer<typeof release> {}
export interface Plugin extends z.infer<typeof plugin> {}
export interface RequestIdentity {
  token: string;
  principal: CloudPrincipal;
  subject: wire.ContributionSubject;
}

/** 冷恢复核对引用及不可变回执；未知或矛盾状态拒绝启动，不能猜成成功。 */
export function validateState(
  value: unknown,
  authority: string,
  region: CloudPrincipal["region"],
): asserts value is MarketState {
  const state = schema.parse(value);
  requireMarket(
    state.authority === authority && state.region === region,
    500,
    "MARKET_STORE_IDENTITY_MISMATCH",
  );
  for (const rows of [
    state.operations,
    state.plugins,
    state.releases,
    state.audit,
  ])
    requireMarket(
      new Set(rows.map((row) => row.id)).size === rows.length,
      500,
      "INVALID_MARKET_STORE",
    );
  requireMarket(
    new Set(state.plugins.map((row) => row.ghostId)).size ===
      state.plugins.length,
    500,
    "INVALID_MARKET_STORE",
  );
  requireMarket(
    new Set(state.operations.map((row) => `${row.ownerId}\0${row.key}`))
      .size === state.operations.length,
    500,
    "INVALID_MARKET_STORE",
  );
  requireMarket(
    new Set(state.releases.map((row) => `${row.pluginId}\0${row.version}`))
      .size === state.releases.length,
    500,
    "INVALID_MARKET_STORE",
  );
  requireMarket(
    new Set(state.subjects.map((row) => row.ownerId)).size ===
      state.subjects.length,
    500,
    "INVALID_MARKET_STORE",
  );
  requireMarket(
    new Set(state.subjects.map((row) => canonical(row.subject))).size ===
      state.subjects.length,
    500,
    "INVALID_MARKET_STORE",
  );
  for (const op of state.operations) {
    requireMarket(
      op.subject.authority === authority &&
        canonical(
          state.subjects.find((row) => row.ownerId === op.ownerId)?.subject,
        ) === canonical(op.subject),
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      op.ownerId === op.principal.ownerId && op.principal.region === region,
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      (op.status === "succeeded") === (op.receipt !== null) &&
        (op.status === "failed") === (op.failure !== null),
      500,
      "INVALID_MARKET_STORE",
    );
    if (op.receipt) {
      const release = state.releases.find((row) => row.operationId === op.id);
      requireMarket(
        release && canonical(release.receipt) === canonical(op.receipt),
        500,
        "INVALID_MARKET_STORE",
      );
    }
  }
  for (const item of state.releases) {
    const parent = state.plugins.find((row) => row.id === item.pluginId);
    const op = state.operations.find((row) => row.id === item.operationId);
    requireMarket(
      parent && op?.status === "succeeded",
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      item.manifest.id === parent.ghostId &&
        item.manifest.version === item.version &&
        item.version === op.request.target.version,
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      item.sha256 === op.request.sha256 &&
        item.sizeBytes === op.request.sizeBytes &&
        item.ownerId === op.ownerId,
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      item.receipt.pluginId === parent.id &&
        item.receipt.releaseId === item.id &&
        item.receipt.operationId === op.id &&
        item.receipt.ghostId === parent.ghostId &&
        item.receipt.version === item.version,
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      canonical(item.receipt.releaseRevision) === canonical(item.revision),
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      item.revision.releaseId === item.id &&
        item.revision.sha256 === item.sha256,
      500,
      "INVALID_MARKET_STORE",
    );
  }
  for (const item of state.plugins) {
    const releases = state.releases.filter((row) => row.pluginId === item.id);
    requireMarket(
      releases.length > 0 &&
        releases.filter((row) => row.reviewStatus === "pending").length <= 1,
      500,
      "INVALID_MARKET_STORE",
    );
    requireMarket(
      item.currentReleaseId === null ||
        releases.some(
          (row) =>
            row.id === item.currentReleaseId &&
            row.reviewStatus === "approved" &&
            row.listedAt !== null,
        ),
      500,
      "INVALID_MARKET_STORE",
    );
  }
  const releasesById = new Map(state.releases.map((row) => [row.id, row]));
  for (const entry of state.audit) {
    if (entry.action !== marketCategoryAction) continue;
    const release = entry.releaseId ? releasesById.get(entry.releaseId) : undefined;
    requireMarket(
      release?.pluginId === entry.pluginId &&
        release.reviewStatus === "approved" &&
        release.listedAt !== null &&
        marketCategory.safeParse(entry.reason).success,
      500,
      "INVALID_MARKET_STORE",
    );
  }
}
