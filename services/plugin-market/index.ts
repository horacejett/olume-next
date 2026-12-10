import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { startReviewControl } from "./review-control.ts";
import {
  createMarketModel,
  type PluginMarketOptions,
  type MarketModel,
} from "./model.ts";
import { MarketError, requireMarket } from "./errors.ts";
import {
  displayManifest,
  historyView,
  ownReleases,
  pluginView,
  submissionView,
  canManage,
  marketAvailable,
} from "./views.ts";
import {
  LEGACY_DESKTOP_PLUGIN_FEATURE,
  marketClientCompatibility,
  supportsMarketRelease,
  type MarketClientCompatibility,
} from "./clientCompatibility.ts";
import type { Release, RequestIdentity } from "./state.ts";
import { listedMarketCategory } from "./marketCategory.ts";
export type { PluginMarketOptions } from "./model.ts";

async function jsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    requireMarket(length <= 64 * 1024, 413, "PAYLOAD_TOO_LARGE");
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new MarketError(400, "INVALID_JSON");
  }
}
function paginate<T>(
  model: MarketModel,
  rows: T[],
  url: URL,
  ownerId: string,
  publicList = false,
) {
  const rawLimit = url.searchParams.get("limit") ?? "50";
  requireMarket(/^\d+$/.test(rawLimit));
  const limit = Number(rawLimit);
  requireMarket(limit >= 1 && limit <= 100);
  const params = new URLSearchParams(url.searchParams);
  params.delete("cursor");
  params.sort();
  const scope = `${ownerId}\0${url.pathname}?${params}`;
  let offset = 0;
  const raw = url.searchParams.get("cursor");
  if (raw) {
    const cursor = z
      .object({
        scope: z.string(),
        revision: z.number(),
        offset: z.number().int().nonnegative(),
        expiresAt: z.number(),
      })
      .strict()
      .parse(model.unseal(raw));
    requireMarket(
      cursor.scope === scope && cursor.expiresAt > model.now(),
      400,
      "INVALID_CURSOR",
    );
    requireMarket(
      cursor.revision === model.store.read().revision,
      409,
      publicList ? "PLUGIN_LIST_CHANGED" : "CONTRIBUTION_LIST_CHANGED",
    );
    offset = cursor.offset;
  }
  const page = rows.slice(offset, offset + limit);
  const nextCursor =
    offset + limit < rows.length
      ? model.seal({
          scope,
          revision: model.store.read().revision,
          offset: offset + limit,
          expiresAt: model.now() + 300_000,
        })
      : null;
  return { page, nextCursor };
}
export function isPluginMarketHttpPath(pathname: string): boolean {
  return /^\/api\/(plugin-contributions|plugins)(\/|$)/.test(pathname) ||
    pathname === "/api/plugin-objects" || pathname === "/api/plugin-uploads" ||
    pathname === "/dev-local/object" || pathname === "/dev-local/member-upload";
}

export function createPluginMarket(options: PluginMarketOptions) {
  const model = createMarketModel(options);
  let closing: Promise<void> | undefined;
  let control: Awaited<ReturnType<typeof startReviewControl>> | undefined;
  let controlStarting:
    Promise<Awaited<ReturnType<typeof startReviewControl>>> | undefined;
  function icon(release: Release, identity: RequestIdentity) {
    return release.icon
      ? { ...release.icon, ...model.objectTicket(release, identity, "icon") }
      : null;
  }
  function content(release: Release, identity: RequestIdentity) {
    const manifest = displayManifest(release.manifest);
    return {
      manifest,
      manifestView: { ...manifest },
      icon: icon(release, identity),
    };
  }
  function ownHistoryPage(pluginId: string, ownerId: string) {
    const historyUrl = new URL(
      `/api/plugin-contributions/plugins/${pluginId}/history?limit=20`,
      options.publicBaseUrl,
    );
    const plugin = model.ownPlugin(pluginId, ownerId);
    const page = paginate(
      model,
      historyView(model.store.read(), plugin, ownerId),
      historyUrl,
      ownerId,
    );
    return { events: page.page, nextCursor: page.nextCursor };
  }
  function marketRelease(
    pluginId: string,
    client: MarketClientCompatibility,
  ) {
    const state = model.store.read();
    const plugin = state.plugins.find((row) => row.id === pluginId);
    if (!plugin) return null;
    const current = state.releases.find(
      (row) => row.id === plugin.currentReleaseId,
    );
    if (!marketAvailable(plugin, current)) return null;
    const candidates = [
      current,
      ...state.releases
        .filter((row) => row.pluginId === pluginId && row.id !== current.id)
        .reverse(),
    ];
    const release = candidates.find(
      (row) =>
        marketAvailable(plugin, row) &&
        supportsMarketRelease(client, row),
    );
    return release ? { plugin, release } : null;
  }
  function visible(
    release: Release,
    identity: RequestIdentity,
    detail: boolean,
  ) {
    const state = model.store.read();
    const plugin = state.plugins.find((row) => row.id === release.pluginId)!;
    const marketCategory = listedMarketCategory(state, release.id);
    return {
      id: plugin.id,
      ghostId: plugin.ghostId,
      name: release.manifest.name,
      description: release.manifest.description ?? null,
      author: null,
      displayAuthor: null,
      publisherKind: "personal",
      scope: "public",
      ...(marketCategory && { marketCategory }),
      namespace: null,
      organizationId: null,
      defaultInstall: false,
      currentRelease: {
        id: release.id,
        version: release.version,
        sha256: release.sha256,
        sizeBytes: release.sizeBytes,
        publishedAt: release.listedAt,
        icon: icon(release, identity),
        ...(detail
          ? {
              manifest: {
                ...displayManifest(release.manifest),
                namespace: null,
              },
            }
          : {}),
      },
    };
  }
  async function route(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ) {
    const json = (status: number, body: unknown) => {
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(JSON.stringify(body));
    };
    try {
      if (
        ["/api/plugin-uploads", "/dev-local/member-upload"].includes(
          url.pathname,
        ) &&
        request.method === "PUT"
      ) {
        await model.upload(url.searchParams.get("ticket") ?? "", request);
        response.writeHead(200, { "Cache-Control": "no-store" });
        response.end();
        return;
      }
      if (
        ["/api/plugin-objects", "/dev-local/object"].includes(url.pathname) &&
        request.method === "GET"
      ) {
        const object = await model.download(
          url.searchParams.get("ticket") ?? "",
        );
        object.assertDeliverable();
        response.writeHead(200, {
          "Content-Type": object.mimeType,
          "Content-Length": object.bytes.length,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        });
        response.end(object.bytes);
        return;
      }
      const bearer = request.headers.authorization;
      requireMarket(
        typeof bearer === "string" && bearer.startsWith("Bearer "),
        401,
        "UNAUTHORIZED",
      );
      const identity = await model.authenticate(bearer.slice(7));
      const ownerId = identity.principal.ownerId;
      const parts = url.pathname
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);
      if (parts[1] === "plugin-contributions") {
        const action = parts[2];
        if (
          action === "preflight" &&
          parts.length === 3 &&
          request.method === "GET"
        ) {
          const hasReleaseNotes = url.searchParams.get("hasReleaseNotes");
          requireMarket(
            hasReleaseNotes === null ||
              hasReleaseNotes === "true" ||
              hasReleaseNotes === "false",
          );
          return json(200, {
            ...model.envelope(identity),
            ...model.preflight(ownerId, {
              ghostId: url.searchParams.get("ghostId") ?? "",
              version: url.searchParams.get("version") ?? "",
              pluginId: url.searchParams.get("pluginId"),
              hasReleaseNotes: hasReleaseNotes === "true",
            }),
          });
        }
        if (
          action === "prepare" &&
          parts.length === 3 &&
          request.method === "POST"
        ) {
          const key = request.headers["idempotency-key"];
          requireMarket(typeof key === "string");
          const result = await model.prepare(
            identity,
            await jsonBody(request),
            key,
          );
          return json(result.status, result.body);
        }
        if (
          action === "operations" &&
          parts.length === 4 &&
          request.method === "GET"
        )
          return json(200, model.operationView(parts[3], ownerId));
        if (
          action === "operations" &&
          parts.length === 5 &&
          parts[4] === "commit" &&
          request.method === "POST"
        ) {
          z.object({})
            .strict()
            .parse(await jsonBody(request));
          return json(202, await model.commit(identity, parts[3]));
        }
        if (action === "plugins") {
          const state = model.store.read();
          const ownView = (plugin: ReturnType<typeof model.ownPlugin>) =>
            pluginView(state, plugin, ownerId, (release) =>
              icon(release, identity),
            );
          if (parts.length === 3 && request.method === "GET") {
            const filter = url.searchParams.get("filter") ?? "all";
            requireMarket(
              ["all", "pending", "action_required", "listed"].includes(filter),
            );
            const query = (url.searchParams.get("query") ?? "").toLowerCase();
            requireMarket(query.length <= 200);
            const plugins = state.plugins
              .filter(
                (row) =>
                  row.authorId === ownerId ||
                  canManage(row, ownerId) ||
                  state.releases.some(
                    (release) =>
                      release.pluginId === row.id &&
                      release.ownerId === ownerId,
                  ),
              )
              .map(ownView)
              .filter((row) =>
                `${row.name}\n${row.description ?? ""}\n${row.ghostId}`
                  .toLowerCase()
                  .includes(query),
              )
              .filter(
                (row) =>
                  filter === "all" ||
                  (filter === "pending" &&
                    row.latestSubmission?.reviewStatus === "pending") ||
                  (filter === "action_required" &&
                    ["rejected", "cancelled"].includes(
                      row.latestSubmission?.reviewStatus ?? "",
                    )) ||
                  (filter === "listed" && row.market.available),
              )
              .sort(
                (a, b) =>
                  b.updatedAt.localeCompare(a.updatedAt) ||
                  a.pluginId.localeCompare(b.pluginId),
              );
            const page = paginate(model, plugins, url, ownerId);
            return json(200, {
              ...model.envelope(identity),
              plugins: page.page,
              nextCursor: page.nextCursor,
            });
          }
          if (parts.length >= 4) {
            const plugin = model.ownPlugin(parts[3], ownerId);
            const releases = ownReleases(state, plugin, ownerId);
            const latest = releases[0];
            if (parts.length === 4 && request.method === "GET") {
              return json(200, {
                ...model.envelope(identity),
                plugin: ownView(plugin),
                latestSubmissionContent: latest
                  ? content(latest, identity)
                  : null,
                history: ownHistoryPage(plugin.id, ownerId),
              });
            }
            if (
              parts[4] === "history" &&
              parts.length === 5 &&
              request.method === "GET"
            ) {
              const page = paginate(
                model,
                historyView(state, plugin, ownerId),
                url,
                ownerId,
              );
              return json(200, {
                ...model.envelope(identity),
                events: page.page,
                nextCursor: page.nextCursor,
              });
            }
            if (
              parts[4] === "releases" &&
              parts.length === 5 &&
              request.method === "GET"
            ) {
              const version = url.searchParams.get("version");
              const page = paginate(
                model,
                releases
                  .filter((row) => version === null || row.version === version)
                  .map((row) =>
                    submissionView(row, canManage(plugin, ownerId), ownerId),
                  ),
                url,
                ownerId,
              );
              return json(200, {
                ...model.envelope(identity),
                releases: page.page,
                nextCursor: page.nextCursor,
              });
            }
            if (
              parts[4] === "submissions" &&
              parts.length === 6 &&
              request.method === "GET"
            ) {
              const release = releases.find(
                (row) => row.receipt.submissionId === parts[5],
              );
              requireMarket(release, 404, "CONTRIBUTION_SUBMISSION_NOT_FOUND");
              return json(200, {
                ...model.envelope(identity),
                receipt: release.receipt,
                submission: submissionView(
                  release,
                  canManage(plugin, ownerId),
                  ownerId,
                ),
                content: content(release, identity),
              });
            }
            if (
              parts[4] === "author-settings" &&
              parts.length === 5 &&
              request.method === "PATCH"
            ) {
              const input = z
                .object({ anonymous: z.boolean() })
                .strict()
                .parse(await jsonBody(request));
              await model.reauthenticate(identity);
              requireMarket(
                plugin.authorId === ownerId,
                403,
                "CONTRIBUTION_NOT_AUTHORIZED",
              );
              model.store.transaction((draft) => {
                draft.plugins.find((row) => row.id === plugin.id)!.anonymous =
                  input.anonymous;
                draft.revision++;
              });
              return json(200, {
                ...model.envelope(identity),
                plugin: pluginView(
                  model.store.read(),
                  model.ownPlugin(plugin.id, ownerId),
                  ownerId,
                  (release) => icon(release, identity),
                ),
                latestSubmissionContent: latest
                  ? content(latest, identity)
                  : null,
                history: ownHistoryPage(plugin.id, ownerId),
              });
            }
            if (
              parts[4] === "releases" &&
              parts.length === 7 &&
              parts[6] === "cancel-review" &&
              request.method === "POST"
            )
              return json(
                200,
                await model.cancelReview(
                  identity,
                  plugin.id,
                  parts[5],
                  await jsonBody(request),
                ),
              );
          }
        }
      }
      if (parts[1] === "plugins" && request.method === "GET") {
        const client = marketClientCompatibility(request.headers);
        if (parts.length === 2) {
          const scope = url.searchParams.get("scope") ?? "all";
          requireMarket(
            ["all", "public", "personal", "organization"].includes(scope),
          );
          const query = (url.searchParams.get("query") ?? "").toLowerCase();
          requireMarket(query.length <= 200);
          const plugins = ["all", "public"].includes(scope)
            ? model.store
                .read()
                .plugins.map((plugin) => marketRelease(plugin.id, client))
                .filter((row) => row !== null)
                .map((row) => visible(row.release, identity, false))
                .filter((row) =>
                  `${row.name}\n${row.description ?? ""}\n${row.ghostId}`
                    .toLowerCase()
                    .includes(query),
                )
                .sort((a, b) => a.id.localeCompare(b.id))
            : [];
          // 游标绑定版本与影响目录的能力。旧客户端仍使用原作用域。
          const page = paginate(
            model,
            plugins,
            url,
            ownerId +
              "\0" +
              client.version +
              (client.legacyDesktopPlugins
                ? "\0" + LEGACY_DESKTOP_PLUGIN_FEATURE
                : ""),
            true,
          );
          return json(200, {
            schemaVersion: 2,
            plugins: page.page,
            removals: [],
            currentOrganization: null,
            nextCursor: page.nextCursor,
          });
        }
        const selected = marketRelease(parts[2], client);
        requireMarket(selected, 404, "PLUGIN_NOT_FOUND");
        if (parts.length === 3)
          return json(200, {
            schemaVersion: 2,
            plugin: visible(selected.release, identity, true),
          });
        if (
          parts.length === 6 &&
          parts[3] === "releases" &&
          parts[5] === "download"
        ) {
          const release = model.store
            .read()
            .releases.find(
              (row) =>
                row.id === parts[4] && row.pluginId === selected.plugin.id,
            );
          requireMarket(
            release &&
              marketAvailable(selected.plugin, release) &&
              supportsMarketRelease(client, release),
            404,
            "RELEASE_UNAVAILABLE",
          );
          return json(200, {
            pluginId: selected.plugin.id,
            releaseId: release.id,
            ghostId: selected.plugin.ghostId,
            namespace: null,
            sha256: release.sha256,
            sizeBytes: release.sizeBytes,
            ...model.objectTicket(release, identity, "package"),
          });
        }
      }
      throw new MarketError(404, "NOT_FOUND");
    } catch (error) {
      const e =
        error instanceof MarketError
          ? error
          : error instanceof z.ZodError || error instanceof URIError
            ? new MarketError(400, "INVALID_INPUT")
            : (error as { status?: number })?.status === 401
              ? new MarketError(401, "UNAUTHORIZED")
              : new MarketError(503, "STORAGE_UNAVAILABLE");
      if (!response.headersSent)
        json(e.status, { error: { code: e.code, message: e.message } });
      else response.destroy();
    }
  }
  return {
    handle(
      request: IncomingMessage,
      response: ServerResponse,
    ): Promise<boolean> {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (!isPluginMarketHttpPath(url.pathname))
        return Promise.resolve(false);
      return model.track(route(request, response, url).then(() => true));
    },
    async startReviewControl() {
      requireMarket(!closing, 503, "SERVICE_CLOSED");
      if (control) return control.socketPath;
      controlStarting ??= startReviewControl(options.dataDir, model);
      try {
        control = await controlStarting;
        return control.socketPath;
      } finally {
        controlStarting = undefined;
      }
    },
    pendingReviews: model.pendingReviews,
    inspectReview: model.inspectReview,
    revoke: model.revoke,
    review: model.review,
    setListing: model.setListing,
    setSubmitPermission: model.setSubmitPermission,
    close() {
      return (closing ??= (async () => {
        try {
          if (controlStarting) await controlStarting.catch(() => undefined);
          await control?.close();
        } finally {
          await model.close();
        }
      })());
    },
  };
}

export {
  assertPluginMarketRestorePreservesSecurity,
  validatePluginMarketBackup,
  validatePluginMarketBackupEntries,
} from "./backup.ts";
