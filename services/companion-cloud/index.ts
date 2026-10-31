import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createRealtime,
  sameIdentity,
  type RealtimeLimits,
} from "./realtime.ts";
import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";
import { createModel } from "./model.ts";
import { CloudError, object, requireValue, text } from "./store.ts";

export interface CompanionCloudOptions {
  dataDir: string;
  region: CloudPrincipal["region"];
  authenticate: CloudAuthenticate;
  now?: () => number;
  realtimeLimits?: Partial<RealtimeLimits>;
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
  const model = createModel(options.dataDir, now);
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
    if (!url.pathname.startsWith("/v1/")) return false;
    try {
      requireValue(!closed, 503, "SERVICE_CLOSED");
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      requireValue(token, 401, "UNAUTHENTICATED");
      const initial = await authenticate(token);
      const body = ["POST", "PATCH"].includes(req.method ?? "")
        ? await jsonBody(req)
        : undefined;
      const p = await authenticate(token);
      requireValue(sameIdentity(initial, p), 401, "UNAUTHENTICATED");
      const acting = req.headers["x-chat-actor"];
      requireValue(!acting || typeof acting === "string");
      const result = model.request(
        { principal: p, actorId: acting as string | undefined },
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
  const realtime = createRealtime({
    model,
    authenticate,
    errorBody: (error) => errorPayload(error).body,
    limits: options.realtimeLimits,
  });
  let closing: Promise<void> | undefined;
  return {
    handleHttp,
    handleUpgrade: realtime.handleUpgrade,
    close() {
      closing ??= (async () => {
        closed = true;
        await realtime.close();
        model.close();
      })();
      return closing;
    },
  };
}
