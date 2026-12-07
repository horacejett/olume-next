import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  createSkillHubRepository,
  type SkillHubRepositoryOptions,
} from "./repository.ts";
import {
  createSkillCatalog,
  selectSkill,
  type SkillCatalogScope,
} from "./catalog.ts";
import { createSkillTickets } from "./tickets.ts";
import { requireSkillHub, SkillHubError } from "./errors.ts";
import type { SkillHubIdentity } from "./identity.ts";

export {
  validateSkillHubBackup,
  validateSkillHubBackupEntries,
  validateSkillHubBackupInventory,
  skillHubBackupContract,
  isSkillHubTransientPath,
  assertSkillHubRestorePreservesSecurity,
} from "./backup.ts";

export interface SkillHubOptions extends SkillHubRepositoryOptions {
  publicBaseUrl: string;
  allowLoopbackHttp?: boolean;
}

function json(response: ServerResponse, status: number, body: unknown) {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}
async function jsonBody(request: IncomingMessage): Promise<unknown> {
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    request.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > 256 * 1024) {
        failed = true;
        reject(new SkillHubError(413, "INVALID_PARAMS"));
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => resolve(Buffer.concat(chunks)));
    request.once("error", reject);
    request.once("aborted", () => reject(new SkillHubError(400, "CANCELLED")));
  });
  try {
    return JSON.parse(bytes.toString("utf8") || "{}");
  } catch {
    throw new SkillHubError(400, "INVALID_PARAMS");
  }
}
function accessToken(request: IncomingMessage) {
  const header = request.headers.authorization;
  requireSkillHub(
    typeof header === "string" && /^Bearer [^\s]{1,16384}$/.test(header),
    401,
    "AUTH_REQUIRED",
  );
  return header.slice(7);
}
function catalogScope(url: URL): SkillCatalogScope | undefined {
  const raw = url.searchParams.get("scope");
  return raw === null
    ? undefined
    : z.enum(["native", "market", "team"]).parse(raw);
}
function listQuery(url: URL) {
  return {
    page: Number(url.searchParams.get("page") ?? 1),
    pageSize: Number(url.searchParams.get("pageSize") ?? 24),
    ...(url.searchParams.has("scope")
      ? { scope: url.searchParams.get("scope") }
      : {}),
    ...(url.searchParams.has("sort")
      ? { sort: url.searchParams.get("sort") }
      : {}),
    ...(url.searchParams.has("order")
      ? { order: url.searchParams.get("order") }
      : {}),
    ...(url.searchParams.has("q") ? { q: url.searchParams.get("q") } : {}),
    ...(url.searchParams.has("category")
      ? { category: url.searchParams.get("category") }
      : {}),
  };
}

export function isSkillHubHttpPath(pathname: string): boolean {
  return pathname.startsWith("/api/skills-hub/");
}

/** 单端口宿主的可组合路由；所有上传/对象仍在专用前缀且绝不执行包代码。 */
export function createSkillHub(options: SkillHubOptions) {
  const now = options.now ?? Date.now;
  const tickets = createSkillTickets(
    options.publicBaseUrl,
    now,
    options.allowLoopbackHttp,
  );
  const repository = createSkillHubRepository(options);
  const catalog = createSkillCatalog(repository);
  const activeRequests = new Set<IncomingMessage>();
  const pending = new Set<Promise<void>>();
  const limits = new Map<string, { count: number; expiresAt: number }>();
  let downloads = 0;
  let closing: Promise<void> | undefined;

  async function route(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ) {
    try {
      requireSkillHub(!closing, 503, "SERVICE_UNAVAILABLE");
      requireSkillHub(
        url.searchParams.size <= 16 &&
          [...url.searchParams.keys()].every(
            (key) => url.searchParams.getAll(key).length === 1,
          ),
      );
      const object =
        /^\/api\/skills-hub\/(uploads|objects)\/([a-f0-9-]{36})$/.exec(
          url.pathname,
        );
      if (object) {
        const kind = object[1] === "uploads" ? "upload" : "download";
        requireSkillHub(
          request.method === (kind === "upload" ? "PUT" : "GET"),
          405,
          "METHOD_NOT_ALLOWED",
        );
        const claim = tickets.read(
          url.searchParams.get("ticket") ?? "",
          kind,
          object[2],
        );
        const original: SkillHubIdentity = {
          principal: claim.principal,
          membership: claim.membership,
          displayName: "",
        };
        if (claim.kind === "upload") {
          try {
            await repository.upload(claim.id, original, request);
          } catch (error) {
            if (
              error instanceof SkillHubError &&
              ["AUTH_REQUIRED", "PERMISSION_DENIED"].includes(error.code)
            )
              throw new SkillHubError(403, "OSS_PUT_EXPIRED");
            throw error;
          }
          json(response, 200, {});
          return;
        }
        requireSkillHub(downloads < 2, 429, "RATE_LIMITED");
        downloads++;
        try {
          let actor = await repository.refreshIdentity(original);
          let selected = selectSkill(
            repository.snapshot(),
            actor,
            claim.slug,
            claim.scope,
            claim.version,
          );
          requireSkillHub(
            selected.release.id === claim.id,
            403,
            "DOWNLOAD_NOT_AUTHORIZED",
          );
          const bytes = repository.verifiedObject(selected.release);
          actor = await repository.refreshIdentity(original);
          // 最后一个 await 后重新读状态/时钟，响应写出前不再异步等待。
          repository.assertIdentity(actor);
          selected = selectSkill(
            repository.snapshot(),
            actor,
            claim.slug,
            claim.scope,
            claim.version,
          );
          requireSkillHub(
            !closing &&
              claim.expiresAt > now() &&
              selected.release.id === claim.id,
            403,
            "DOWNLOAD_NOT_AUTHORIZED",
          );
          response.writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Length": bytes.length,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Content-Disposition": `attachment; filename="${claim.slug}-${claim.version}.zip"`,
          });
          await new Promise<void>((resolve) => {
            response.once("finish", resolve);
            response.once("close", resolve);
            response.once("error", () => resolve());
            response.end(bytes);
          });
        } finally {
          downloads--;
        }
        return;
      }
      const token = accessToken(request);
      const actor = await repository.authenticate(token);
      for (const [key, value] of limits)
        if (value.expiresAt <= now()) limits.delete(key);
      const limit = limits.get(actor.principal.ownerId) ?? {
        count: 0,
        expiresAt: now() + 60_000,
      };
      requireSkillHub(
        limit.count++ < 240 &&
          (limits.has(actor.principal.ownerId) || limits.size < 10_000),
        429,
        "RATE_LIMITED",
      );
      limits.set(actor.principal.ownerId, limit);
      const method = request.method ?? "GET";
      const pathname = url.pathname;
      if (
        pathname === "/api/skills-hub/skills/publish/init" &&
        method === "POST"
      ) {
        const result = await repository.init(token, await jsonBody(request));
        json(response, 200, tickets.upload(result.upload, result.actor));
        return;
      }
      if (
        pathname === "/api/skills-hub/skills/publish/commit" &&
        method === "POST"
      ) {
        json(
          response,
          200,
          await repository.commit(token, await jsonBody(request)),
        );
        return;
      }
      if (pathname === "/api/skills-hub/skills" && method === "GET") {
        json(response, 200, await catalog.list(token, listQuery(url)));
        return;
      }
      if (pathname === "/api/skills-hub/users/published" && method === "GET") {
        json(
          response,
          200,
          await catalog.list(token, { ...listQuery(url), mine: true }),
        );
        return;
      }
      if (pathname === "/api/skills-hub/skills/list" && method === "POST") {
        const body = z
          .object({ installedSkills: z.array(z.unknown()) })
          .strict()
          .parse(await jsonBody(request));
        json(
          response,
          200,
          await catalog.list(token, {
            ...listQuery(url),
            ...body,
            available: true,
          }),
        );
        return;
      }
      if (
        pathname === "/api/skills-hub/skills/batch-detail" &&
        method === "POST"
      ) {
        json(
          response,
          200,
          await catalog.batch(
            token,
            await jsonBody(request),
            catalogScope(url),
          ),
        );
        return;
      }
      if (
        ["/api/skills-hub/categories", "/api/skills-hub/users/teams"].includes(
          pathname,
        ) &&
        method === "GET"
      ) {
        json(response, 200, []);
        return;
      }
      if (
        pathname === "/api/skills-hub/users/departments" &&
        method === "GET"
      ) {
        json(response, 200, {
          departments: [],
          firstLevelDepts: [],
          allDeptIds: [],
        });
        return;
      }
      const managed =
        /^\/api\/skills-hub\/skills\/([^/]+)(?:\/(set-visibility|visibility|unpublish))?$/.exec(
          pathname,
        );
      if (managed) {
        const slug = decodeURIComponent(managed[1]);
        if (!managed[2] && method === "PATCH") {
          json(
            response,
            200,
            await repository.management.update(
              token,
              slug,
              await jsonBody(request),
            ),
          );
          return;
        }
        if (!managed[2] && method === "DELETE") {
          json(
            response,
            200,
            await repository.management.hide(token, slug, "deleted"),
          );
          return;
        }
        if (managed[2] === "unpublish" && method === "POST") {
          json(
            response,
            200,
            await repository.management.hide(token, slug, "unpublished"),
          );
          return;
        }
        if (managed[2] === "set-visibility" && method === "POST") {
          json(
            response,
            200,
            await repository.management.changeVisibility(
              token,
              slug,
              await jsonBody(request),
            ),
          );
          return;
        }
        if (managed[2] === "visibility" && method === "GET") {
          json(
            response,
            200,
            await repository.management.visibility(token, slug),
          );
          return;
        }
      }
      const skill =
        /^\/api\/skills-hub\/skills\/([^/]+)(?:\/(files|file|versions|scan|download))?$/.exec(
          pathname,
        );
      if (skill && method === "GET") {
        const slug = decodeURIComponent(skill[1]);
        const scope = catalogScope(url);
        const version = url.searchParams.get("version") ?? undefined;
        switch (skill[2]) {
          case undefined:
            json(response, 200, await catalog.info(token, slug, scope));
            return;
          case "files":
            json(
              response,
              200,
              await catalog.files(
                token,
                slug,
                scope,
                version,
                url.searchParams.get("includeHashes") === "1",
              ),
            );
            return;
          case "file":
            json(
              response,
              200,
              await catalog.file(
                token,
                slug,
                url.searchParams.get("path") ?? "",
                scope,
                version,
              ),
            );
            return;
          case "versions":
            json(response, 200, await catalog.versions(token, slug, scope));
            return;
          case "scan":
            json(
              response,
              200,
              await catalog.scan(token, slug, scope, version),
            );
            return;
          case "download": {
            const value = await catalog.selection(token, slug, scope, version);
            json(
              response,
              200,
              tickets.download(value.selected, value.actor, value.scope),
            );
            return;
          }
        }
      }
      throw new SkillHubError(404, "NOT_FOUND");
    } catch (error) {
      if (!request.complete) request.resume();
      const known = error instanceof SkillHubError;
      json(
        response,
        known
          ? error.status
          : error instanceof z.ZodError || error instanceof URIError
            ? 400
            : 500,
        {
          error: {
            code: known
              ? error.code
              : error instanceof z.ZodError || error instanceof URIError
                ? "INVALID_PARAMS"
                : "INTERNAL_ERROR",
            message: known ? error.message : "SkillHub 请求失败",
          },
        },
      );
    }
  }
  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(request.url ?? "/", options.publicBaseUrl);
    if (!isSkillHubHttpPath(url.pathname)) return false;
    request.setTimeout(30_000, () => request.destroy());
    activeRequests.add(request);
    const operation = route(request, response, url);
    pending.add(operation);
    try {
      await operation;
    } finally {
      activeRequests.delete(request);
      pending.delete(operation);
    }
    return true;
  }
  function close() {
    return (closing ??= (async () => {
      for (const request of activeRequests) request.destroy();
      await Promise.allSettled([...pending]);
      await repository.close();
    })());
  }
  return { handle, close, repository };
}

export {
  startReviewControl as startSkillHubReviewControl,
  createReviewController as createSkillHubReviewController,
} from "./review-control.ts";
