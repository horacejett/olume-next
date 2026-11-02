import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createRealtime,
  sameIdentity,
  type RealtimeLimits,
} from "./realtime.ts";
import type {
  CloudAuthenticate,
  CloudPrincipal,
  CloudReadAccountProfile,
} from "../cloud-contract.ts";
import { createObjects, type ObjectOptions } from "./objects.ts";
import { handleInvitationPage } from "./invitationPage.ts";
import type { InvitationPolicy } from "./invitations.ts";
import {
  accountGeneration,
  type InvitationAccountProof,
  type ReadAccountAuthorization,
} from "./invitationAccount.ts";
import { createModel } from "./model.ts";
import { CloudError, object, requireValue, text } from "./store.ts";

export interface CompanionCloudOptions {
  dataDir: string;
  region: CloudPrincipal["region"];
  authenticate: CloudAuthenticate;
  now?: () => number;
  /** 逐项验收后由宿主显式启用；缺省保留旧群轮次，避免切换既有实例行为。 */
  groupSingleSpeaker?: boolean;
  invitations?: InvitationPolicy;
  /** 缺省拒绝创建/读取/接受邀请；不能把本地Actor状态当账户启用状态。 */
  readAccountAuthorization?: ReadAccountAuthorization;
  realtimeLimits?: Partial<RealtimeLimits>;
  objects?: ObjectOptions;
  readAccountProfile?: CloudReadAccountProfile;
  canUseHomeDevice?: (
    principal: CloudPrincipal,
    deviceId: string,
  ) => Promise<boolean>;
}
function errorPayload(error: unknown) {
  const e =
    error instanceof CloudError
      ? error
      : new CloudError(503, "SERVICE_UNAVAILABLE");
  return {
    status: e.status,
    body: {
      error: { code: e.code, ...(e.details ? { details: e.details } : {}) },
    },
  };
}
async function jsonBody(req: IncomingMessage) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const value of req) {
    const chunk = Buffer.from(value);
    length += chunk.length;
    requireValue(length <= 256 * 1024, 413, "BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  if (length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CloudError(400, "INVALID_JSON");
  }
}
export function createCompanionCloud(options: CompanionCloudOptions) {
  const now = options.now ?? Date.now;
  for (const value of Object.values(options.realtimeLimits ?? {}))
    requireValue(Number.isSafeInteger(value) && value > 0);
  const lifetime = options.invitations?.lifetimeMs;
  requireValue(
    lifetime === undefined ||
      lifetime === null ||
      (Number.isSafeInteger(lifetime) &&
        lifetime > 0 &&
        lifetime <= 365 * 86400000),
  );
  let objects: ReturnType<typeof createObjects> | undefined;
  const model = createModel(
    options.dataDir,
    now,
    options.objects
      ? {
          assertMedia: (principal, room, id) => {
            requireValue(objects, 503, "OBJECTS_UNAVAILABLE");
            objects.assertMedia(principal, room, id);
          },
          assertAvatar: (principal, url) => {
            requireValue(objects, 503, "OBJECTS_UNAVAILABLE");
            objects.assertAvatar(principal, url);
          },
        }
      : undefined,
    options.groupSingleSpeaker === true,
    options.invitations,
  );
  let closed = false;
  async function authenticate(token: string) {
    let p: CloudPrincipal;
    try {
      p = await options.authenticate(token);
    } catch {
      throw new CloudError(401, "UNAUTHENTICATED");
    }
    requireValue(!closed, 503, "SERVICE_CLOSED");
    requireValue(p.region === options.region, 403, "REGION_MISMATCH");
    requireValue(
      p.expiresAt > now() && p.ownerId && p.deviceId && p.sessionId,
      401,
      "UNAUTHENTICATED",
    );
    return p;
  }
  function respond(res: ServerResponse, status: number, body: unknown) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify(body));
  }
  const handleHttp = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (handleInvitationPage(req, res, url)) return true;
    const objectPath =
      url.pathname.startsWith("/objects/") ||
      url.pathname.startsWith("/public/avatars/");
    const presign = url.pathname === "/api/oss/presign-put";
    if (!url.pathname.startsWith("/v1/") && !objectPath && !presign)
      return false;
    try {
      requireValue(!closed, 503, "SERVICE_CLOSED");
      if (objectPath) {
        requireValue(objects, 501, "OBJECTS_UNAVAILABLE");
        return await objects.transfer(req, res, url);
      }
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      requireValue(token, 401, "UNAUTHENTICATED");
      const initial = await authenticate(token);
      const body = ["POST", "PATCH"].includes(req.method ?? "")
        ? await jsonBody(req)
        : undefined;
      let profile:
        | Awaited<
            ReturnType<NonNullable<CompanionCloudOptions["readAccountProfile"]>>
          >
        | undefined;
      if (
        (url.pathname === "/v1/profile/refresh" && req.method === "POST") ||
        (url.pathname === "/v1/me" &&
          req.method === "GET" &&
          options.readAccountProfile)
      ) {
        requireValue(
          options.readAccountProfile,
          501,
          "PROFILE_SYNC_UNAVAILABLE",
        );
        profile = await options.readAccountProfile(initial);
      }
      let approvedHomeDeviceId: string | undefined;
      if (
        req.method === "PATCH" &&
        /^\/v1\/actors\/[^/]+$/.test(url.pathname) &&
        object(body).homeDeviceId !== undefined &&
        object(body).homeDeviceId !== initial.deviceId
      ) {
        requireValue(
          options.canUseHomeDevice,
          501,
          "REMOTE_HOME_NOT_IMPLEMENTED",
        );
        const target = text(object(body).homeDeviceId);
        requireValue(
          await options.canUseHomeDevice(initial, target),
          403,
          "HOME_DEVICE_INELIGIBLE",
        );
        approvedHomeDeviceId = target;
      }
      const p = await authenticate(token);
      requireValue(sameIdentity(initial, p), 401, "UNAUTHENTICATED");
      const acting = req.headers["x-chat-actor"];
      requireValue(!acting || typeof acting === "string");
      const ctx = {
        principal: p,
        actorId: acting as string | undefined,
        approvedHomeDeviceId,
        invitationAccountProof: undefined as InvitationAccountProof | undefined,
      };
      const invitationAccount = model.invitationAccount(
        ctx,
        url.pathname.slice(3),
        req.method ?? "GET",
        body,
      );
      if (invitationAccount) {
        requireValue(
          options.readAccountAuthorization,
          503,
          "INVITATION_ACCOUNT_CHECK_UNAVAILABLE",
        );
        const access = options.readAccountAuthorization(invitationAccount);
        requireValue(
          access && access.active === true,
          409,
          "INVITATION_UNAVAILABLE",
        );
        ctx.invitationAccountProof = {
          ...invitationAccount,
          generation: access.generation,
        };
        accountGeneration(ctx.invitationAccountProof, invitationAccount);
      }
      const media =
        /^\/v1\/conversations\/([^/]+)\/media(?:\/([^/]+)(\/complete)?)?$/.exec(
          url.pathname,
        );
      let result: unknown;
      if (profile) model.refreshProfile(ctx, profile);
      if (profile && url.pathname === "/v1/profile/refresh")
        result = {
          actor: (
            model.request(
              ctx,
              "/me",
              "GET",
              undefined,
              new URLSearchParams(),
            ) as { actor: unknown }
          ).actor,
        };
      else if (presign && req.method === "POST") {
        requireValue(objects, 501, "OBJECTS_UNAVAILABLE");
        result = objects.prepare(p, token, body, null);
      } else if (media) {
        requireValue(objects, 501, "MEDIA_NOT_IMPLEMENTED");
        if (req.method === "POST" && !media[2])
          result = objects.prepare(p, token, body, media[1]!, ctx.actorId);
        else if (req.method === "POST" && media[3])
          result = objects.complete(p, media[1]!, media[2]!, ctx.actorId, body);
        else if (req.method === "GET" && media[2] && !media[3])
          result = objects.metadata(
            p,
            token,
            media[1]!,
            media[2]!,
            ctx.actorId,
          );
        else requireValue(false, 405, "METHOD_NOT_ALLOWED");
      } else
        result = model.request(
          ctx,
          url.pathname.slice(3),
          req.method ?? "GET",
          body,
          url.searchParams,
        );
      respond(res, 200, result);
    } catch (error) {
      const e = errorPayload(error);
      respond(res, e.status, e.body);
    }
    return true;
  };
  try {
    if (options.objects)
      objects = createObjects({
        dataDir: options.dataDir,
        options: options.objects,
        now,
        authenticate,
        authorize: model.authorizeMedia,
        published: model.publishedMedia,
        referenced: model.referencedMedia,
        referencedAvatars: model.referencedAvatars,
      });
  } catch (error) {
    model.close();
    throw error;
  }
  let realtime: ReturnType<typeof createRealtime>;
  try {
    realtime = createRealtime({
      model,
      authenticate,
      errorBody: (error) => errorPayload(error).body,
      limits: options.realtimeLimits,
    });
  } catch (error) {
    void objects?.close().catch(() => {});
    model.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    collectObjects: () => objects?.collect(),
    handleHttp,
    handleUpgrade: realtime.handleUpgrade,
    close() {
      closing ??= (async () => {
        closed = true;
        try {
          await realtime.close();
        } finally {
          try {
            await objects?.close();
          } finally {
            model.close();
          }
        }
      })();
      return closing;
    },
  };
}
