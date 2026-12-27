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
  readInvitationAccountProof,
  type ReadAccountAuthorization,
} from "./invitationAccount.ts";
import { createModel, type Context, type ModelFeatures } from "./model.ts";
import type { ModelStorage } from "./modelStorage.ts";
import { CloudError, object, requireValue, text } from "./store.ts";
import { isBotCloudHttpPath } from "../bot-worker-routing.ts";

export interface CompanionCloudOptions extends ModelFeatures {
  dataDir: string;
  region: CloudPrincipal["region"];
  authenticate: CloudAuthenticate;
  now?: () => number;
  /** 逐项验收后由宿主显式启用；缺省保留旧群轮次，避免切换既有实例行为。 */
  groupSingleSpeaker?: boolean;
  /** 隔离联验开关。提示可独立消费，尚不允许客户端延长空闲补扫。 */
  workNotifications?: boolean;
  invitations?: InvitationPolicy;
  /** 邀请及访客执行的账户正本；缺省拒绝这些授权操作，不能用本地Actor状态代替。 */
  readAccountAuthorization?: ReadAccountAuthorization;
  /** 外部 BOT 在完成异步准备后，为本次同步操作取得当前账户代次。 */
  withAccountAuthorizations?: <T>(
    token: string,
    principal: CloudPrincipal,
    ownerKeys: readonly string[],
    run: () => T,
  ) => Promise<T>;
  /** 仅由独立 BOT 宿主选择；账户内嵌路径沿用默认存储。 */
  openStorage?: (dataDir: string) => ModelStorage;
  /** 仅独立宿主可暂停新租约，不能由客户端声明。 */
  claimsPaused?: () => boolean;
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
    retryAfter: e.retryAfter,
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
    options.readAccountAuthorization,
    options.openStorage?.(options.dataDir),
    {
      companionInstallRetirement: options.companionInstallRetirement === true && !!options.readAccountAuthorization,
      peerInbox: options.peerInbox === true && !!options.readAccountAuthorization,
      groupJoinControl: options.groupJoinControl,
      groupMemberInvites: options.groupMemberInvites,
      groupBotInvites: options.groupBotInvites,
      groupAvatar: options.groupAvatar,
      independentReplies: options.independentReplies,
      groupTopicMode: options.groupTopicMode,
      groupProject: options.groupProject,
      groupSlowmode: options.groupSlowmode,
      groupBotReplyInThread: options.groupBotReplyInThread,
      groupMentionAudiences: options.groupMentionAudiences,
      personalMentionHistory: options.personalMentionHistory,
    },
    options.claimsPaused,
  );
  let closed = false;
  async function authenticate(token: string) {
    let p: CloudPrincipal;
    try {
      p = await options.authenticate(token);
    } catch (error) {
      if (error instanceof CloudError && error.status === 503) throw error;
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
  function respond(res: ServerResponse, status: number, body: unknown, retryAfter?: number) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(retryAfter === undefined ? {} : { "Retry-After": String(retryAfter) }),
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
    if (!isBotCloudHttpPath(url.pathname)) return false;
    try {
      requireValue(!closed, 503, "SERVICE_CLOSED");
      if (objectPath) {
        requireValue(objects, 501, "OBJECTS_UNAVAILABLE");
        return await objects.transfer(req, res, url);
      }
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      requireValue(token, 401, "UNAUTHENTICATED");
      const initial = await authenticate(token);
      const withdrawing = req.method === "DELETE" &&
        /^\/v1\/conversations\/[^/]+\/join-requests\/mine$/.test(url.pathname);
      const body = withdrawing || ["POST", "PATCH"].includes(req.method ?? "")
        ? await jsonBody(req)
        : undefined;
      const acceptingInvite =
        (url.pathname === "/v1/invite-links/accept" ||
          (options.groupJoinControl && url.pathname === "/v1/invite-links/request")) && req.method === "POST";
      let profile:
        | Awaited<
            ReturnType<NonNullable<CompanionCloudOptions["readAccountProfile"]>>
          >
        | undefined;
      if (
        (url.pathname === "/v1/profile/refresh" && req.method === "POST") ||
        (options.readAccountProfile &&
          (acceptingInvite || (url.pathname === "/v1/me" && req.method === "GET")))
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
        object(body).homeDeviceId != null &&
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
      const media =
        /^\/v1\/conversations\/([^/]+)\/media(?:\/([^/]+)(\/complete)?)?$/.exec(
          url.pathname,
        );
      const acting = req.headers["x-chat-actor"];
      requireValue(!acting || typeof acting === "string");
      const ctx: Context = {
        principal: p,
        actorId: acting as string | undefined,
        approvedHomeDeviceId,
        inviteeProfile: acceptingInvite ? profile : undefined,
      };
      const route = url.pathname.slice(3);
      const method = req.method ?? "GET";
      const complete = () => {
        requireValue(!closed && !req.aborted && !res.destroyed, 503, "SERVICE_UNAVAILABLE");
        const invitationAccount = model.invitationAccount(ctx, route, method, body);
        if (invitationAccount) {
          ctx.invitationAccountProof = readInvitationAccountProof(
            options.readAccountAuthorization,
            invitationAccount,
          );
        }
        let result: unknown;
        if (profile && !acceptingInvite) model.refreshProfile(ctx, profile);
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
            route,
            method,
            body,
            url.searchParams,
          );
        return result;
      };
      if (!options.withAccountAuthorizations || presign || media) {
        respond(res, 200, complete());
        return true;
      }
      const scopeChanged = Symbol();
      for (let attempt = 0; attempt < 2; attempt++) {
        const keys = new Set(model.authorizationKeys(ctx, route, method, body));
        const result = await options.withAccountAuthorizations(token, p, [...keys], () => {
          // 同一快照明确停用或查无当前账户时，即使之前的会话验证通过也不执行请求。
          requireValue(options.readAccountAuthorization?.(p)?.active === true, 401, "UNAUTHENTICATED");
          // 成员可在桥查询期间变化。新增的授权对象未读取前不能执行同步事务。
          if (!model.authorizationKeys(ctx, route, method, body).every(key => keys.has(key))) return scopeChanged;
          return complete();
        });
        if (result !== scopeChanged) {
          respond(res, 200, result);
          return true;
        }
      }
      throw new CloudError(409, "AUTHORIZATION_SCOPE_CHANGED");
    } catch (error) {
      const e = errorPayload(error);
      respond(res, e.status, e.body, e.retryAfter);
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
      work: options.workNotifications === true && options.readAccountAuthorization ? {
        read: options.readAccountAuthorization,
        authorize: options.withAccountAuthorizations,
      } : undefined,
    });
  } catch (error) {
    void objects?.close().catch(() => {});
    model.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    collectObjects: () => objects?.collect(),
    hasPendingTransfers: () => objects?.hasPendingTransfers() ?? false,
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
