import { pipeline } from "node:stream/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  unlinkSync,
  existsSync,
  statSync,
  createReadStream,
} from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { canonical, hash, object, requireValue, text } from "./store.ts";
import { sameIdentity } from "./realtime.ts";
import { byteRange, matchesEntityTag } from "./objectRange.ts";
import { openObjectMetadata, type StoredObject } from "./object-store.ts";

interface Ticket {
  accessKey?: string;
  id: string;
  method: "GET" | "PUT";
  token: string;
  principal: CloudPrincipal;
  expiresAt: number;
  actor?: string;
}
export interface ObjectOptions {
  publicBaseUrl: string;
  allowLoopback?: boolean;
  storageMode?: "json" | "sqlite";
  ownerBytes?: number;
  totalBytes?: number;
  uploadLifetimeMs?: number;
  orphanLifetimeMs?: number;
  /** 仅在宿主保证账户及其他业务不引用新上传头像时启用；旧对象仍保留。 */
  avatarRetention?: "retain" | "companion-only";
}
interface ObjectDependencies {
  dataDir: string;
  now: () => number;
  options: ObjectOptions;
  authenticate: (token: string) => Promise<CloudPrincipal>;
  authorize: (
    principal: CloudPrincipal,
    room: string,
    actor: string | undefined,
    write: boolean,
  ) => string;
  published: (principal: CloudPrincipal, room: string, id: string) => boolean;
  referenced: () => Set<string>;
  referencedAvatars: () => Set<string>;
}
const ownerKey = (principal: CloudPrincipal) =>
  hash(`${principal.region}\0${principal.ownerId}`);
const uuid = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const imageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
function validImage(bytes: Buffer, type: string) {
  if (type === "image/png")
    return bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (type === "image/jpeg")
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === "image/gif")
    return ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString());
  return (
    type === "image/webp" &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  );
}
export function createObjects(deps: ObjectDependencies) {
  const { options, now } = deps;
  const base = new URL(options.publicBaseUrl);
  requireValue(
    !base.username &&
      !base.password &&
      !base.search &&
      !base.hash &&
      base.pathname === "/" &&
      (base.protocol === "https:" ||
        (options.allowLoopback &&
          base.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))),
    500,
    "INVALID_PUBLIC_BASE_URL",
  );
  const origin = base.origin;
  const ownerBytes = options.ownerBytes ?? 1024 ** 3;
  const totalBytes = options.totalBytes ?? 10 * 1024 ** 3;
  const uploadLifetime = options.uploadLifetimeMs ?? 15 * 60_000;
  const orphanLifetime = options.orphanLifetimeMs ?? 24 * 3600_000;
  requireValue(
    options.avatarRetention === undefined ||
      ["retain", "companion-only"].includes(options.avatarRetention),
    500,
    "INVALID_AVATAR_RETENTION",
  );
  for (const limit of [ownerBytes, totalBytes, uploadLifetime, orphanLifetime])
    requireValue(
      Number.isSafeInteger(limit) && limit > 0,
      500,
      "INVALID_OBJECT_LIMIT",
    );
  const directory = path.join(deps.dataDir, "objects");
  const bytesDirectory = path.join(directory, "bytes");
  mkdirSync(bytesDirectory, { recursive: true, mode: 0o700 });
  const store = openObjectMetadata(directory, options.storageMode);
  const fileOf = (id: string) => path.join(bytesDirectory, id);
  // 崩溃产生的临时文件和未入账字节只按服务生成的文件名回收。
  try {
    const known = store.byteIds();
    for (const name of readdirSync(bytesDirectory))
      if (
        (uuid.test(name) || /^[a-f\d-]+\.part$/.test(name)) &&
        !known.has(name)
      )
        unlinkSync(fileOf(name));
  } catch (error) {
    store.close();
    throw error;
  }
  const tickets = new Map<string, Ticket>();
  const active = new Map<string, { request: IncomingMessage; owner: string }>();
  let closed = false;
  const downloads = new Map<ServerResponse, string>();
  const stopping = new AbortController();
  let authenticating = 0;
  async function authenticateTicket(token: string, signal?: AbortSignal) {
    requireValue(!closed && authenticating < 32, 503, "OBJECT_AUTH_BUSY");
    requireValue(!signal?.aborted, 503, "DOWNLOAD_CANCELLED");
    authenticating++;
    const request = Promise.resolve()
      .then(() => deps.authenticate(token))
      .finally(() => {
        authenticating--;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let aborted = () => {};
    const deadline = new Promise<never>((_resolve, reject) => {
      aborted = () => reject(new Error("对象服务已停止"));
      stopping.signal.addEventListener("abort", aborted, { once: true });
      signal?.addEventListener("abort", aborted, { once: true });
      timer = setTimeout(() => reject(new Error("对象认证超时")), 10_000);
    });
    try {
      return await Promise.race([request, deadline]);
    } finally {
      clearTimeout(timer);
      stopping.signal.removeEventListener("abort", aborted);
      signal?.removeEventListener("abort", aborted);
    }
  }
  function row(id: string) {
    const found = store.byId(id);
    requireValue(found, 404, "MEDIA_NOT_FOUND");
    return found;
  }
  function authorize(
    principal: CloudPrincipal,
    entry: StoredObject,
    write = false,
  ) {
    requireValue(!closed, 503, "SERVICE_CLOSED");
    if (entry.owner !== ownerKey(principal)) {
      requireValue(!write && entry.room, 404, "MEDIA_NOT_FOUND");
      deps.authorize(principal, entry.room, undefined, false);
      requireValue(
        deps.published(principal, entry.room, entry.id),
        404,
        "MEDIA_NOT_FOUND",
      );
    }
    if (entry.room) {
      const currentAccess = deps.authorize(
        principal,
        entry.room,
        write ? (entry.actor ?? undefined) : undefined,
        write,
      );
      if (write && entry.accessKey)
        requireValue(
          currentAccess === entry.accessKey,
          403,
          "MEDIA_ACCESS_REVOKED",
        );
    }
  }
  function mint(
    entry: StoredObject,
    method: "GET" | "PUT",
    principal: CloudPrincipal,
    token: string,
    actor?: string,
  ) {
    for (const [key, ticket] of tickets)
      if (ticket.expiresAt <= now()) tickets.delete(key);
    requireValue(tickets.size < 4096, 429, "OBJECT_TICKET_LIMIT");
    const key = randomBytes(32).toString("base64url");
    tickets.set(key, {
      id: entry.id,
      method,
      principal,
      token,
      actor,
      accessKey: entry.room
        ? deps.authorize(
            principal,
            entry.room,
            method === "PUT" ? (entry.actor ?? undefined) : actor,
            method === "PUT",
          )
        : undefined,
      expiresAt: Math.min(now() + 5 * 60_000, principal.expiresAt),
    });
    return `${origin}/objects/${entry.id}?ticket=${key}`;
  }
  function prepare(
    principal: CloudPrincipal,
    token: string,
    input: unknown,
    room: string | null,
    actor?: string,
  ) {
    const body = object(input);
    const accessKey = room
      ? deps.authorize(principal, room, actor, true)
      : undefined;
    if (!room) requireValue(body.scene === "avatar");
    const type = text(room ? body.type : body.contentType, 150);
    requireValue(/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(type));
    requireValue(room || imageTypes.has(type), 415, "UNSUPPORTED_IMAGE_TYPE");
    const size = Number(body.size);
    requireValue(
      typeof body.size === "number" &&
        Number.isSafeInteger(size) &&
        size > 0 &&
        size <= (room ? 100 : 5) * 1024 ** 2,
      413,
      "ATTACHMENT_TOO_LARGE",
    );
    const name = room ? text(body.name, 240) : "avatar";
    const operation = room ? text(body.operationId, 240) : randomUUID();
    const receipt = hash(
      canonical([ownerKey(principal), room, actor ?? null, operation]),
    );
    const requestHash = hash(canonical({ name, type, size }));
    let entry = store.byReceipt(receipt);
    if (entry) {
      authorize(principal, entry, true);
      requireValue(
        entry.requestHash === requestHash,
        409,
        "OPERATION_CONFLICT",
      );
      requireValue(
        entry.status === "sealed" || entry.createdAt + uploadLifetime > now(),
        410,
        "UPLOAD_EXPIRED",
      );
    } else {
      const usage = store.usage(ownerKey(principal));
      requireValue(
        usage.totalCount < 20_000 && usage.ownerCount < 2000,
        507,
        "OBJECT_LIMIT",
      );
      requireValue(
        usage.totalBytes + size <= totalBytes &&
          usage.ownerBytes + size <= ownerBytes,
        507,
        "OBJECT_QUOTA_EXCEEDED",
      );
      entry = {
        id: randomUUID(),
        owner: ownerKey(principal),
        room,
        accessKey,
        actor: actor ?? null,
        name,
        type,
        size,
        createdAt: now(),
        status: "pending",
        receipt,
        requestHash,
        ...(!room && options.avatarRetention === "companion-only"
          ? { avatarManaged: true as const }
          : {}),
      };
      store.add(entry);
    }
    const putUrl = mint(entry, "PUT", principal, token);
    return room
      ? { id: entry.id, uploadUrl: putUrl }
      : {
          putUrl,
          publicUrl: `${origin}/public/avatars/${entry.id}`,
          key: entry.id,
          headers: { "Content-Type": entry.type },
          expiresAt: new Date(now() + 5 * 60_000).toISOString(),
        };
  }
  function complete(
    principal: CloudPrincipal,
    room: string,
    id: string,
    actor: string | undefined,
    input: unknown,
  ) {
    text(object(input).operationId, 240);
    const entry = row(id);
    authorize(principal, entry, true);
    deps.authorize(principal, room, actor, true);
    requireValue(
      entry.room === room && entry.actor === (actor ?? null),
      403,
      "PERMISSION_DENIED",
    );
    requireValue(entry.status !== "pending", 409, "UPLOAD_INCOMPLETE");
    requireValue(
      entry.status === "sealed" || entry.createdAt + uploadLifetime > now(),
      410,
      "UPLOAD_EXPIRED",
    );
    if (entry.status !== "sealed")
      store.edit([id], (saved) => {
        saved.status = "sealed";
      });
    return { id };
  }
  function media(principal: CloudPrincipal, room: string, id: string) {
    const entry = row(id);
    authorize(principal, entry);
    requireValue(
      entry.room === room && entry.status === "sealed",
      404,
      "MEDIA_NOT_FOUND",
    );
    return entry;
  }
  async function transfer(req: IncomingMessage, res: ServerResponse, url: URL) {
    const match = /^\/(objects|public\/avatars)\/([a-f\d-]+)$/.exec(
      url.pathname,
    );
    if (!match) return false;
    const entry = row(match[2]!);
    let verify: (signal?: AbortSignal) => Promise<void> = async () => {};
    if (match[1] === "public/avatars") {
      requireValue(
        (req.method === "GET" || req.method === "HEAD") &&
          entry.room === null &&
          entry.status === "sealed",
        404,
        "MEDIA_NOT_FOUND",
      );
    } else {
      const ticket = tickets.get(url.searchParams.get("ticket") ?? "");
      requireValue(
        ticket &&
          ticket.id === entry.id &&
          (ticket.method === req.method ||
            (ticket.method === "GET" && req.method === "HEAD")) &&
          ticket.expiresAt > now(),
        403,
        "OBJECT_URL_EXPIRED",
      );
      const check = async (signal?: AbortSignal) => {
        const current = await authenticateTicket(ticket.token, signal);
        requireValue(
          !closed &&
            sameIdentity(current, ticket.principal) &&
            ticket.expiresAt > now(),
          403,
          "OBJECT_URL_EXPIRED",
        );
        authorize(current, entry, req.method === "PUT");
        if (entry.room)
          requireValue(
            deps.authorize(
              current,
              entry.room,
              req.method === "PUT" ? (entry.actor ?? undefined) : ticket.actor,
              req.method === "PUT",
            ) === ticket.accessKey,
            403,
            "MEDIA_ACCESS_REVOKED",
          );
      };
      verify = check;
      if (req.method === "PUT") {
        await check();
        return upload(req, res, entry, check);
      }
      requireValue(entry.status === "sealed", 404, "MEDIA_NOT_FOUND");
    }
    return download(req, res, entry, verify);
  }
  async function upload(
    req: IncomingMessage,
    res: ServerResponse,
    entry: StoredObject,
    check: () => Promise<void>,
  ) {
    requireValue(
      active.size < 4 &&
        [...active.values()].filter((value) => value.owner === entry.owner)
          .length < 3,
      429,
      "UPLOAD_BUSY",
    );
    requireValue(!active.has(entry.id), 409, "UPLOAD_BUSY");
    requireValue(
      req.headers["content-type"] === entry.type,
      415,
      "CONTENT_TYPE_MISMATCH",
    );
    requireValue(
      entry.status === "sealed" || entry.createdAt + uploadLifetime > now(),
      410,
      "UPLOAD_EXPIRED",
    );
    const temporary = fileOf(`${randomUUID()}.part`);
    active.set(entry.id, { request: req, owner: entry.owner });
    const timeout = setTimeout(() => req.destroy(), 60_000);
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      file = await open(temporary, "wx", 0o600);
      const digest = createHash("sha256");
      let size = 0;
      let prefix = Buffer.alloc(0);
      for await (const value of req) {
        const bytes = Buffer.from(value);
        size += bytes.length;
        requireValue(!closed && size <= entry.size, 413, "SIZE_MISMATCH");
        if (prefix.length < 16)
          prefix = Buffer.concat([
            prefix,
            bytes.subarray(0, 16 - prefix.length),
          ]);
        digest.update(bytes);
        await file.writeFile(bytes);
      }
      requireValue(size === entry.size, 400, "SIZE_MISMATCH");
      requireValue(
        entry.room !== null || validImage(prefix, entry.type),
        415,
        "INVALID_MEDIA_IMAGE",
      );
      const checksum = digest.digest("hex");
      requireValue(
        !entry.digest || entry.digest === checksum,
        409,
        "OBJECT_CONTENT_CONFLICT",
      );
      await file.sync();
      await file.close();
      file = undefined;
      await check();
      await rename(temporary, fileOf(entry.id));
      const parent = await open(bytesDirectory, "r");
      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
      await check();
      store.edit([entry.id], (saved) => {
        saved.digest = checksum;
        saved.status = entry.room
          ? entry.status === "sealed"
            ? "sealed"
            : "uploaded"
          : "sealed";
      });
      res.writeHead(200, { "Cache-Control": "no-store" });
      res.end();
      return true;
    } finally {
      clearTimeout(timeout);
      await file?.close();
      await unlink(temporary).catch(() => {});
      active.delete(entry.id);
    }
  }
  async function download(
    req: IncomingMessage,
    res: ServerResponse,
    entry: StoredObject,
    verify: (signal?: AbortSignal) => Promise<void>,
  ) {
    requireValue(downloads.size < 4, 429, "DOWNLOAD_BUSY");
    downloads.set(res, entry.id);
    const cancelled = new AbortController();
    const cancel = () => cancelled.abort();
    res.once("close", cancel);
    if (res.destroyed) cancel();
    const timeout = setTimeout(() => res.destroy(), 60_000);
    try {
      await verify(cancelled.signal);
      cancelled.signal.throwIfAborted();
      requireValue(
        statSync(fileOf(entry.id)).size === entry.size,
        503,
        "OBJECT_UNAVAILABLE",
      );
      const checksum = createHash("sha256");
      for await (const chunk of createReadStream(fileOf(entry.id), {
        highWaterMark: 64 * 1024,
        signal: cancelled.signal,
      })) {
        requireValue(!closed && !res.destroyed, 503, "SERVICE_CLOSED");
        checksum.update(chunk);
      }
      await verify(cancelled.signal);
      cancelled.signal.throwIfAborted();
      requireValue(
        !closed && checksum.digest("hex") === entry.digest,
        503,
        "OBJECT_UNAVAILABLE",
      );
      const tag = `"sha256-${entry.digest}"`;
      const headers = {
        "Content-Type": entry.type,
        "Accept-Ranges": "bytes",
        ETag: tag,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Content-Disposition": entry.room
          ? `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`
          : "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      };
      if (
        req.headers["if-match"] &&
        !matchesEntityTag(req.headers["if-match"], tag)
      ) {
        res.writeHead(412, { ...headers, "Content-Length": 0 });
        res.end();
        return true;
      }
      if (matchesEntityTag(req.headers["if-none-match"], tag, true)) {
        res.writeHead(304, headers);
        res.end();
        return true;
      }
      const range =
        req.method === "GET" &&
        (!req.headers["if-range"] || req.headers["if-range"] === tag)
          ? byteRange(req.headers.range, entry.size)
          : undefined;
      if (range === "unsatisfiable") {
        res.writeHead(416, {
          ...headers,
          "Content-Range": `bytes */${entry.size}`,
          "Content-Length": 0,
        });
        res.end();
        return true;
      }
      res.writeHead(range ? 206 : 200, {
        ...headers,
        "Content-Length": range ? range.end - range.start + 1 : entry.size,
        ...(range
          ? {
              "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}`,
            }
          : {}),
      });
      if (req.method === "HEAD") {
        res.end();
        return true;
      }
      await pipeline(
        createReadStream(fileOf(entry.id), {
          highWaterMark: 64 * 1024,
          ...range,
          signal: cancelled.signal,
        }),
        res,
        { signal: cancelled.signal },
      );
      return true;
    } finally {
      clearTimeout(timeout);
      res.removeListener("close", cancel);
      downloads.delete(res);
    }
  }

  function collect() {
    if (closed) return;
    const manageAvatars = options.avatarRetention === "companion-only";
    const managedAvatars = manageAvatars ? store.managedAvatars() : [];
    const avatars = new Set<string>();
    if (managedAvatars.length) {
      for (const url of deps.referencedAvatars()) {
        // 迁移公开域名后，旧资料中的同一对象 URL 也必须保留引用。
        try {
          const id = /^\/public\/avatars\/([a-f\d-]+)$/.exec(
            new URL(url).pathname,
          )?.[1];
          if (id) avatars.add(id);
        } catch {
          /* 外部头像不是本对象服务的引用。 */
        }
      }
    }
    const referenceChanges = managedAvatars.filter((entry) =>
      avatars.has(entry.id)
        ? entry.unreferencedAt !== undefined
        : entry.unreferencedAt === undefined,
    );
    if (referenceChanges.length) {
      store.edit(
        referenceChanges.map((entry) => entry.id),
        (entry) => {
          if (avatars.has(entry.id)) delete entry.unreferencedAt;
          else entry.unreferencedAt = now();
        },
      );
    }
    const current = now();
    const candidates = store.expiryCandidates(
      current - uploadLifetime,
      current - orphanLifetime,
      manageAvatars,
    );
    if (!candidates.length) return;
    const referenced = candidates.some(
      (entry) => entry.status === "sealed" && entry.room !== null,
    )
      ? deps.referenced()
      : new Set<string>();
    const reading = new Set(downloads.values());
    const expired = candidates.filter((entry) => {
      if (active.has(entry.id) || reading.has(entry.id)) return false;
      if (entry.status !== "sealed") return true;
      return !(entry.room === null ? avatars : referenced).has(entry.id);
    });
    if (!expired.length) return;
    const ids = expired.map((entry) => entry.id);
    store.remove(ids);
    for (const id of ids) {
      if (existsSync(fileOf(id))) unlinkSync(fileOf(id));
    }
  }
  const timer = setInterval(() => {
    try {
      collect();
    } catch {
      /* 保留文件，下次重试；不将业务信息写日志。 */
    }
  }, 60_000);
  timer.unref();
  return {
    prepare,
    complete,
    transfer,
    collect,
    hasPendingTransfers() {
      if (active.size || downloads.size) return true;
      // 已签发的上传和下载链接只存在于本进程，切换会使尚未使用的链接失效。
      const time = now();
      for (const ticket of tickets.values()) if (ticket.expiresAt > time) return true;
      return false;
    },
    metadata(
      principal: CloudPrincipal,
      token: string,
      room: string,
      id: string,
      actor?: string,
    ) {
      deps.authorize(principal, room, actor, false);
      const entry = media(principal, room, id);
      return {
        name: entry.name,
        type: entry.type,
        size: entry.size,
        url: mint(entry, "GET", principal, token, actor),
      };
    },
    assertMedia(principal: CloudPrincipal, room: string, id: string) {
      media(principal, room, id);
    },
    assertAvatar(principal: CloudPrincipal, url: string) {
      const prefix = `${origin}/public/avatars/`;
      requireValue(url.startsWith(prefix), 400, "INVALID_AVATAR");
      const entry = row(url.slice(prefix.length));
      authorize(principal, entry);
      requireValue(
        entry.room === null && entry.status === "sealed",
        400,
        "INVALID_AVATAR",
      );
      // 先撤销回收候选标记；即使后续资料事务失败，也只会延后回收，不会误删。
      if (entry.unreferencedAt !== undefined)
        store.edit([entry.id], (saved) => {
          delete saved.unreferencedAt;
        });
    },
    async close() {
      closed = true;
      clearInterval(timer);
      tickets.clear();
      stopping.abort();
      for (const response of downloads.keys()) response.destroy();
      for (const upload of active.values()) upload.request.destroy();
      while (active.size || downloads.size)
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      store.close();
    },
  };
}
