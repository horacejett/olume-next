import path from "node:path";
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import type {
  CloudAuthenticate,
  CloudPrincipal,
  CloudReadAccountProfile,
} from "../cloud-contract.ts";
import * as wire from "./upstream/pluginContributionContract.js";
import { isUserInstallReservedGhostId } from "./upstream/package/reservedId.js";
import { isValidGhostId } from "./upstream/protocol/src/manifest.js";
import { openStore, canonical } from "./store.ts";
import { MarketError, requireMarket } from "./errors.ts";
import {
  type MarketState,
  type Plugin,
  type Release,
  type Operation,
  type RequestIdentity,
  validateState,
} from "./state.ts";
import { createPackageObjects } from "./objects.ts";
import { inspectPackage, packageHash } from "./package.ts";
import {
  canManage,
  operationView,
  submissionView,
  marketAvailable,
} from "./views.ts";

export interface PluginMarketOptions {
  dataDir: string;
  region: CloudPrincipal["region"];
  /** 与注入的 Access JWT 验证器使用完全相同的可信 issuer，不能从请求推断。 */
  authority: string;
  publicBaseUrl: string;
  authenticate: CloudAuthenticate;
  readAccountProfile: CloudReadAccountProfile;
  /** 只读账户正本的 membership.id；不能从 JWT sub 或内部 accountId 推断。 */
  readSubject: (principal: CloudPrincipal) => string | Promise<string>;
  allowLoopbackHttp?: boolean;
  now?: () => number;
}
const terminal = (status: Operation["status"]) =>
  ["succeeded", "failed", "expired"].includes(status);
const revisionInput = z
  .object({ expectedRelease: wire.releaseRevision })
  .strict();

export function createMarketModel(options: PluginMarketOptions) {
  const origin = new URL(options.publicBaseUrl);
  requireMarket(
    origin.pathname === "/" &&
      !origin.search &&
      !origin.hash &&
      !origin.username &&
      !origin.password,
    500,
    "INVALID_PUBLIC_URL",
  );
  requireMarket(
    origin.protocol === "https:" ||
      (options.allowLoopbackHttp === true &&
        origin.protocol === "http:" &&
        ["127.0.0.1", "[::1]"].includes(origin.hostname)),
    500,
    "INVALID_PUBLIC_URL",
  );
  requireMarket(
    new URL(options.authority).protocol === "https:" ||
      options.allowLoopbackHttp === true,
    500,
    "INVALID_AUTHORITY",
  );
  const now = options.now ?? Date.now;
  const stamp = () => new Date(now()).toISOString();
  // 票据只属于本次进程；正常重启和快照恢复均须重新申请。
  const bootId = randomUUID();
  const store = openStore<MarketState>(
    options.dataDir,
    () => ({
      schemaVersion: 1,
      authority: options.authority,
      region: options.region,
      secret: randomBytes(32).toString("hex"),
      revision: 0,
      subjects: [],
      plugins: [],
      releases: [],
      operations: [],
      history: [],
      audit: [],
    }),
    (state) => validateState(state, options.authority, options.region),
  );
  let closed = false;
  let objects: ReturnType<typeof createPackageObjects>;
  try {
    objects = createPackageObjects(options.dataDir);
    sweep();
  } catch (error) {
    store.close();
    throw error;
  }
  const uploads = new Set<string>();
  const commits = new Set<string>();
  const activeWork = new Set<Promise<unknown>>();
  const envelope = (identity: RequestIdentity) => ({
    subject: identity.subject,
    queriedAt: stamp(),
  });
  async function readSubject(principal: CloudPrincipal) {
    const subject = wire.contributionSubject.parse({
      authority: options.authority,
      membershipId: await options.readSubject(principal),
    });
    const bound = store
      .read()
      .subjects.find((row) => row.ownerId === principal.ownerId);
    requireMarket(
      !bound || canonical(bound.subject) === canonical(subject),
      403,
      "CONTRIBUTION_NOT_AUTHORIZED",
    );
    return subject;
  }
  function sweep() {
    const keep = new Set(
      store
        .read()
        .operations.filter(
          (op) =>
            op.status === "succeeded" ||
            (!terminal(op.status) && Date.parse(op.expiresAt) > now()),
        )
        .map((op) => op.id),
    );
    objects?.sweep(keep);
  }
  async function authenticate(token: string): Promise<RequestIdentity> {
    requireMarket(!closed, 503, "SERVICE_CLOSED");
    let principal: CloudPrincipal;
    try {
      principal = await options.authenticate(token);
    } catch (error) {
      if ((error as { status?: number }).status === 503)
        throw new MarketError(503, "JWKS_UNAVAILABLE");
      throw new MarketError(401, "UNAUTHORIZED");
    }
    requireMarket(!closed, 503, "SERVICE_CLOSED");
    requireMarket(
      principal.region === options.region &&
        principal.expiresAt > now() &&
        principal.ownerId &&
        principal.sessionId &&
        principal.deviceId,
      401,
      "UNAUTHORIZED",
    );
    const subject = await readSubject(principal);
    requireMarket(!closed && principal.expiresAt > now(), 401, "UNAUTHORIZED");
    return { token, principal, subject };
  }
  async function reauthenticate(identity: RequestIdentity) {
    const current = await authenticate(identity.token);
    requireMarket(
      current.principal.ownerId === identity.principal.ownerId &&
        current.principal.sessionId === identity.principal.sessionId &&
        current.principal.deviceId === identity.principal.deviceId &&
        canonical(current.subject) === canonical(identity.subject),
      401,
      "UNAUTHORIZED",
    );
  }
  async function profile(principal: CloudPrincipal) {
    requireMarket(
      !closed &&
        principal.region === options.region &&
        principal.expiresAt > now(),
      401,
      "UNAUTHORIZED",
    );
    const result = await options.readAccountProfile(principal);
    requireMarket(
      result.ownerId === principal.ownerId &&
        result.region === principal.region &&
        typeof result.displayName === "string" &&
        result.displayName.length <= 100,
      503,
      "JWKS_UNAVAILABLE",
    );
    await readSubject(principal);
    requireMarket(!closed && principal.expiresAt > now(), 401, "UNAUTHORIZED");
    return result;
  }
  function operation(id: string, ownerId: string) {
    const found = store
      .read()
      .operations.find((op) => op.id === id && op.ownerId === ownerId);
    requireMarket(found, 404, "CONTRIBUTION_OPERATION_NOT_FOUND");
    return found;
  }
  function ownPlugin(id: string, ownerId: string) {
    const state = store.read();
    const plugin = state.plugins.find((item) => item.id === id);
    requireMarket(
      plugin &&
        (canManage(plugin, ownerId) ||
          plugin.authorId === ownerId ||
          state.releases.some(
            (item) => item.pluginId === id && item.ownerId === ownerId,
          )),
      404,
      "PLUGIN_NOT_FOUND",
    );
    return plugin;
  }
  function preflight(
    ownerId: string,
    input: {
      pluginId: string | null;
      ghostId: string;
      version: string;
      hasReleaseNotes: boolean;
    },
    state = store.read(),
  ): Omit<wire.ContributionPreflight, "subject" | "queriedAt"> {
    requireMarket(
      isValidGhostId(input.ghostId) &&
        input.version.trim().length > 0 &&
        input.version.length <= 32,
    );
    const named = state.plugins.find((item) => item.ghostId === input.ghostId);
    const plugin = input.pluginId
      ? state.plugins.find((item) => item.id === input.pluginId)
      : named && canManage(named, ownerId)
        ? named
        : undefined;
    const blockers: Array<{ code: string; message: string }> = [];
    const block = (code: string) => blockers.push({ code, message: code });
    if (isUserInstallReservedGhostId(input.ghostId))
      block("CONTRIBUTION_NOT_AUTHORIZED");
    if (input.pluginId && !plugin) block("PLUGIN_NOT_FOUND");
    if (plugin && !canManage(plugin, ownerId))
      block("CONTRIBUTION_NOT_AUTHORIZED");
    if (
      (named && plugin?.id !== named.id) ||
      (plugin && plugin.ghostId !== input.ghostId)
    )
      block("PLUGIN_GHOST_ID_CONFLICT");
    if (plugin?.status === "archived") block("PLUGIN_ARCHIVED");
    const permitted = plugin && canManage(plugin, ownerId);
    const releases = permitted
      ? state.releases.filter((item) => item.pluginId === plugin.id)
      : [];
    const existing = releases.find((item) => item.version === input.version);
    const pending = releases.find((item) => item.reviewStatus === "pending");
    if (existing) block("VERSION_ALREADY_SUBMITTED");
    if (pending) block("PLUGIN_PENDING_RELEASE_EXISTS");
    if (permitted && plugin.listedAt && !input.hasReleaseNotes)
      block("RELEASE_NOTES_REQUIRED");
    return {
      policyVersion: 2,
      target: {
        pluginId: permitted ? plugin.id : input.pluginId,
        ghostId: input.ghostId,
        version: input.version,
        expectedRelease: existing?.revision ?? null,
      },
      pendingRelease: pending
        ? { releaseId: pending.id, version: pending.version }
        : null,
      blockers,
      actions: { canSubmit: blockers.length === 0 },
    };
  }
  function assertTarget(
    ownerId: string,
    request: wire.ContributionRequest,
    hasReleaseNotes: boolean,
    state = store.read(),
  ) {
    const result = preflight(
      ownerId,
      { ...request.target, hasReleaseNotes },
      state,
    );
    if (result.blockers.length)
      throw new MarketError(409, result.blockers[0].code);
    requireMarket(
      canonical(result.target.expectedRelease) ===
        canonical(request.target.expectedRelease),
      409,
      "CONTRIBUTION_REVISION_STALE",
    );
    return result.target.pluginId;
  }
  function seal(value: unknown): string {
    const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
    return (
      payload +
      "." +
      createHmac("sha256", store.read().secret)
        .update(payload)
        .digest("base64url")
    );
  }
  function unseal(raw: string): unknown {
    requireMarket(raw.length <= 4096, 400, "INVALID_TICKET");
    const [payload, signature, extra] = raw.split(".");
    requireMarket(payload && signature && !extra, 400, "INVALID_TICKET");
    const expected = createHmac("sha256", store.read().secret)
      .update(payload)
      .digest();
    const actual = Buffer.from(signature, "base64url");
    requireMarket(
      actual.length === expected.length && timingSafeEqual(actual, expected),
      403,
      "INVALID_TICKET",
    );
    try {
      return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      throw new MarketError(400, "INVALID_TICKET");
    }
  }
  function uploadView(op: Operation) {
    const view = operationView(store.read(), op, now());
    if (view.status !== "awaiting_upload") return { ...view, upload: null };
    const expiresAt = Math.min(
      Date.parse(op.expiresAt),
      op.principal.expiresAt,
      now() + 10 * 60_000,
    );
    const ticket = seal({
      kind: "upload",
      bootId,
      operationId: op.id,
      sessionId: op.principal.sessionId,
      expiresAt,
    });
    return {
      ...view,
      upload: {
        putUrl: `${origin.origin}${origin.protocol === "https:" ? "/api/plugin-uploads" : "/dev-local/member-upload"}?ticket=${encodeURIComponent(ticket)}`,
        headers: {},
        expiresAt: new Date(expiresAt).toISOString(),
      },
    };
  }
  async function prepare(identity: RequestIdentity, raw: unknown, key: string) {
    requireMarket(z.string().uuid().safeParse(key).success);
    const request = wire.contributionRequest.parse(raw);
    const ownerId = identity.principal.ownerId;
    await reauthenticate(identity);
    const existing = store
      .read()
      .operations.find((op) => op.ownerId === ownerId && op.key === key);
    if (existing) {
      requireMarket(
        canonical(existing.request) === canonical(request),
        409,
        "CONTRIBUTION_IDEMPOTENCY_CONFLICT",
      );
      if (
        operationView(store.read(), existing, now()).status ===
        "awaiting_upload"
      ) {
        assertTarget(ownerId, request, true);
        store.transaction((state) => {
          state.operations.find((op) => op.id === existing.id)!.principal =
            identity.principal;
        });
      }
      return { status: 200, body: uploadView(operation(existing.id, ownerId)) };
    }
    assertTarget(ownerId, request, true);
    sweep();
    const current = store
      .read()
      .operations.filter(
        (op) => !terminal(op.status) && Date.parse(op.expiresAt) > now(),
      );
    requireMarket(
      current.filter((op) => op.ownerId === ownerId).length < 32,
      429,
      "RATE_LIMITED",
    );
    const reserved = store
      .read()
      .operations.filter(
        (op) =>
          op.status === "succeeded" ||
          (!terminal(op.status) && Date.parse(op.expiresAt) > now()),
      );
    requireMarket(
      reserved
        .filter((op) => op.ownerId === ownerId)
        .reduce((sum, op) => sum + op.request.sizeBytes, request.sizeBytes) <=
        512 * 1024 * 1024,
      429,
      "RATE_LIMITED",
    );
    requireMarket(
      reserved.reduce(
        (sum, op) => sum + op.request.sizeBytes,
        request.sizeBytes,
      ) <=
        4 * 1024 * 1024 * 1024,
      503,
      "STORAGE_UNAVAILABLE",
    );
    const at = stamp();
    const op: Operation = {
      id: randomUUID(),
      key,
      ownerId,
      principal: identity.principal,
      subject: identity.subject,
      request,
      createdAt: at,
      updatedAt: at,
      expiresAt: new Date(now() + 24 * 3600_000).toISOString(),
      status: "awaiting_upload",
      retryAt: 0,
      receipt: null,
      failure: null,
    };
    store.transaction((state) => {
      const sameSubject = state.subjects.find(
        (row) => canonical(row.subject) === canonical(identity.subject),
      );
      requireMarket(
        !sameSubject || sameSubject.ownerId === ownerId,
        403,
        "CONTRIBUTION_NOT_AUTHORIZED",
      );
      if (!state.subjects.some((row) => row.ownerId === ownerId))
        state.subjects.push({ ownerId, subject: identity.subject });
      state.operations.push(op);
    });
    return { status: 201, body: uploadView(op) };
  }
  async function upload(rawTicket: string, request: IncomingMessage) {
    const ticket = z
      .object({
        kind: z.literal("upload"),
        bootId: z.string().uuid(),
        operationId: z.string().uuid(),
        sessionId: z.string(),
        expiresAt: z.number(),
      })
      .strict()
      .parse(unseal(rawTicket));
    const op = store
      .read()
      .operations.find((item) => item.id === ticket.operationId);
    requireMarket(
      op &&
        ticket.bootId === bootId &&
        ticket.expiresAt > now() &&
        ticket.sessionId === op.principal.sessionId,
      403,
      "UPLOAD_EXPIRED",
    );
    const assertReady = () => {
      const latest = operation(op.id, op.ownerId);
      requireMarket(
        !closed &&
          ticket.expiresAt > now() &&
          ticket.sessionId === latest.principal.sessionId &&
          latest.principal.expiresAt > now(),
        403,
        "UPLOAD_EXPIRED",
      );
      requireMarket(
        operationView(store.read(), latest, now()).status === "awaiting_upload",
        409,
        "CONTRIBUTION_OPERATION_CLOSED",
      );
      assertTarget(latest.ownerId, latest.request, true);
      return latest;
    };
    const assertCurrent = async () => {
      const latest = assertReady();
      await profile(latest.principal);
      assertReady();
    };
    await assertCurrent();
    requireMarket(
      uploads.size + commits.size < 4 && !uploads.has(op.id),
      429,
      "RATE_LIMITED",
    );
    uploads.add(op.id);
    try {
      await objects.upload(op, request, assertCurrent, assertReady);
    } finally {
      uploads.delete(op.id);
    }
  }
  async function commit(identity: RequestIdentity, id: string) {
    const ownerId = identity.principal.ownerId;
    const op = operation(id, ownerId);
    const current = operationView(store.read(), op, now());
    if (terminal(current.status) || commits.has(id))
      return {
        subject: identity.subject,
        operationId: id,
        status: current.status,
      };
    requireMarket(
      !uploads.has(id) && commits.size + uploads.size < 4,
      429,
      "RATE_LIMITED",
    );
    requireMarket(op.retryAt <= now(), 503, "PUBLISH_STORAGE_UNAVAILABLE");
    await reauthenticate(identity);
    // 异步验签期间另一请求可能已提交；再查一次，避免同操作重复生产回执。
    if (commits.has(id) || terminal(operation(id, ownerId).status))
      return {
        subject: identity.subject,
        operationId: id,
        status: operation(id, ownerId).status,
      };
    requireMarket(commits.size + uploads.size < 4, 429, "RATE_LIMITED");
    commits.add(id);
    try {
      store.transaction((state) => {
        const item = state.operations.find((item) => item.id === id)!;
        item.status = "validating";
        item.updatedAt = stamp();
      });
      let bytes: Buffer;
      try {
        bytes = objects.read(id);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          throw new MarketError(409, "UPLOAD_OBJECT_MISSING");
        throw error;
      }
      requireMarket(
        bytes.length === op.request.sizeBytes,
        400,
        "UPLOAD_SIZE_MISMATCH",
      );
      requireMarket(
        packageHash(bytes) === op.request.sha256,
        400,
        "UPLOAD_SHA256_MISMATCH",
      );
      let inspected;
      try {
        inspected = await inspectPackage(bytes);
      } catch (error) {
        throw new MarketError(
          400,
          "PLUGIN_PACKAGE_INVALID",
          error instanceof Error ? error.message : "插件包无效",
        );
      }
      requireMarket(
        inspected.manifest.id === op.request.target.ghostId &&
          inspected.manifest.version === op.request.target.version,
        400,
        "CONTRIBUTION_TARGET_MISMATCH",
      );
      const author = await profile(identity.principal);
      if (inspected.icon)
        await objects.writeIcon(
          op,
          inspected.icon.bytes,
          inspected.icon.sha256,
          () => reauthenticate(identity),
        );
      await reauthenticate(identity);
      store.transaction((state) => {
        const item = state.operations.find((item) => item.id === id)!;
        requireMarket(
          Date.parse(item.expiresAt) > now(),
          409,
          "CONTRIBUTION_OPERATION_EXPIRED",
        );
        const targetId = assertTarget(
          ownerId,
          item.request,
          !!inspected.manifest.releaseNotes?.trim(),
          state,
        );
        const at = stamp();
        let plugin = state.plugins.find((item) => item.id === targetId);
        if (!plugin) {
          plugin = {
            id: "c" + randomBytes(12).toString("hex"),
            ghostId: inspected.manifest.id,
            authorId: ownerId,
            submitters: [ownerId],
            anonymous: true,
            status: "active",
            currentReleaseId: null,
            listedAt: null,
            updatedAt: at,
          };
          state.plugins.push(plugin);
        }
        const releaseId = randomUUID();
        const revision = {
          releaseId,
          sha256: inspected.sha256,
          displayUpdatedAt: at,
        };
        const receipt: wire.ContributionOperation["receipt"] = {
          operationId: id,
          submissionId: randomUUID(),
          pluginId: plugin.id,
          releaseId,
          ghostId: plugin.ghostId,
          version: inspected.manifest.version,
          source: item.request.source,
          submittedAt: at,
          uploadedPackage: {
            sha256: inspected.sha256,
            sizeBytes: inspected.sizeBytes,
          },
          releaseRevision: revision,
          outcome: "submitted_for_review",
        };
        const originalAuthor =
          state.releases.filter((row) => row.pluginId === plugin!.id).at(-1)
            ?.displayAuthor ?? "";
        const release: Release = {
          id: releaseId,
          pluginId: plugin.id,
          operationId: id,
          ownerId,
          version: inspected.manifest.version,
          sha256: inspected.sha256,
          sizeBytes: inspected.sizeBytes,
          manifest: inspected.manifest,
          displayAuthor:
            plugin.authorId === ownerId ? author.displayName : originalAuthor,
          revision,
          receipt,
          reviewStatus: "pending",
          decidedAt: null,
          approvedAt: null,
          cancelledAt: null,
          revokedAt: null,
          listedAt: null,
          reason: null,
          icon: inspected.icon
            ? {
                sha256: inspected.icon.sha256,
                sizeBytes: inspected.icon.bytes.length,
                mimeType: inspected.icon.mimeType,
              }
            : null,
        };
        state.releases.push(release);
        plugin.updatedAt = at;
        item.status = "succeeded";
        item.receipt = receipt;
        item.failure = null;
        item.updatedAt = at;
        item.retryAt = 0;
        event(
          state,
          plugin,
          release,
          "submitted",
          null,
          ownerId,
          "review.submit",
        );
      });
    } catch (error) {
      const retryable =
        !(error instanceof MarketError) ||
        error.status >= 500 ||
        error.status === 401 ||
        error.code === "UPLOAD_OBJECT_MISSING";
      store.transaction((state) => {
        const item = state.operations.find((item) => item.id === id)!;
        if (item.status === "succeeded") return;
        item.status = retryable ? "awaiting_upload" : "failed";
        item.retryAt = retryable ? now() + 5000 : 0;
        item.updatedAt = stamp();
        item.failure = retryable
          ? null
          : { code: error.code, message: error.message };
      });
      if (retryable) throw error;
    } finally {
      commits.delete(id);
    }
    return {
      subject: identity.subject,
      operationId: id,
      status: operation(id, ownerId).status,
    };
  }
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
  async function cancelReview(
    identity: RequestIdentity,
    pluginId: string,
    releaseId: string,
    raw: unknown,
  ) {
    const expected = revisionInput.parse(raw).expectedRelease;
    await reauthenticate(identity);
    store.transaction((state) => {
      const plugin = state.plugins.find((row) => row.id === pluginId);
      const release = state.releases.find(
        (row) => row.id === releaseId && row.pluginId === pluginId,
      );
      requireMarket(
        plugin &&
          release &&
          canManage(plugin, identity.principal.ownerId) &&
          release.ownerId === identity.principal.ownerId,
        403,
        "CONTRIBUTION_NOT_AUTHORIZED",
      );
      requireMarket(
        canonical(expected) === canonical(release.revision),
        409,
        "CONTRIBUTION_REVISION_STALE",
      );
      if (release.reviewStatus !== "pending") return;
      release.reviewStatus = "cancelled";
      release.cancelledAt = stamp();
      release.decidedAt = stamp();
      event(
        state,
        plugin,
        release,
        "cancelled",
        null,
        identity.principal.ownerId,
      );
    });
    return {
      ...envelope(identity),
      pluginId,
      submission: submissionView(
        store.read().releases.find((row) => row.id === releaseId)!,
        true,
        identity.principal.ownerId,
      ),
    };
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
    actor: string;
    reason: string | null;
  }) {
    requireMarket(
      input.actor.length > 0 &&
        input.actor.length <= 256 &&
        (input.reason === null || input.reason.length <= 10000),
    );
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
      packageFile: path.join(
        options.dataDir,
        "objects",
        `${release.operationId}.cindy`,
      ),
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
  function objectTicket(
    release: Release,
    identity: RequestIdentity,
    kind: "package" | "icon",
  ) {
    const expiresAt = Math.min(
      identity.principal.expiresAt,
      now() + 5 * 60_000,
    );
    const ticket = seal({
      kind,
      bootId,
      releaseId: release.id,
      principal: identity.principal,
      subject: identity.subject,
      expiresAt,
    });
    return {
      url: `${origin.origin}${origin.protocol === "http:" ? "/dev-local/object" : "/api/plugin-objects"}?ticket=${encodeURIComponent(ticket)}`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }
  async function download(raw: string) {
    const ticket = z
      .object({
        kind: z.enum(["package", "icon"]),
        bootId: z.string().uuid(),
        releaseId: z.string().uuid(),
        expiresAt: z.number(),
        subject: wire.contributionSubject,
        principal: z
          .object({
            ownerId: z.string(),
            region: z.enum(["cn", "global"]),
            sessionId: z.string(),
            deviceId: z.string(),
            expiresAt: z.number(),
          })
          .strict(),
      })
      .strict()
      .parse(unseal(raw));
    const assertLiveTicket = () =>
      requireMarket(
        !closed &&
          ticket.bootId === bootId &&
          ticket.expiresAt > now() &&
          ticket.principal.expiresAt > now(),
        403,
        "DOWNLOAD_EXPIRED",
      );
    assertLiveTicket();
    await profile(ticket.principal);
    requireMarket(
      canonical(await readSubject(ticket.principal)) ===
        canonical(ticket.subject),
      403,
      "INVALID_TICKET",
    );
    const assertDeliverable = () => {
      assertLiveTicket();
      const state = store.read();
      const release = state.releases.find((row) => row.id === ticket.releaseId);
      const plugin =
        release && state.plugins.find((row) => row.id === release.pluginId);
      const own =
        plugin &&
        (canManage(plugin, ticket.principal.ownerId) ||
          release?.ownerId === ticket.principal.ownerId);
      requireMarket(
        plugin &&
          release &&
          (marketAvailable(plugin, release) || (ticket.kind === "icon" && own)),
        404,
        "RELEASE_UNAVAILABLE",
      );
      return release;
    };
    const release = assertDeliverable();
    const metadata = ticket.kind === "icon" ? release.icon : release;
    requireMarket(metadata, 404, "OBJECT_NOT_FOUND");
    const bytes = objects.read(release.operationId, ticket.kind);
    requireMarket(
      bytes.length === metadata.sizeBytes &&
        packageHash(bytes) === metadata.sha256,
      503,
      "STORAGE_UNAVAILABLE",
    );
    assertDeliverable();
    return {
      bytes,
      assertDeliverable,
      mimeType:
        ticket.kind === "icon"
          ? release.icon!.mimeType
          : "application/octet-stream",
    };
  }
  function track<T>(task: Promise<T>): Promise<T> {
    activeWork.add(task);
    return task.finally(() => activeWork.delete(task));
  }
  return {
    options,
    now,
    stamp,
    store,
    envelope,
    authenticate,
    reauthenticate,
    ownPlugin,
    operation,
    preflight,
    prepare,
    upload,
    commit,
    cancelReview,
    review,
    setListing,
    setSubmitPermission,
    inspectReview,
    pendingReviews,
    revoke,
    seal,
    unseal,
    objectTicket,
    download,
    track,
    operationView: (id: string, ownerId: string) =>
      operationView(store.read(), operation(id, ownerId), now()),
    async close() {
      closed = true;
      await Promise.allSettled([...activeWork]);
      store.close();
    },
  };
}
export type MarketModel = ReturnType<typeof createMarketModel>;
