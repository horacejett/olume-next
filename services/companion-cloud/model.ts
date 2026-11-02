import { randomUUID } from "node:crypto";
import type { CloudPrincipal } from "../cloud-contract.ts";
import {
  canonical,
  hash,
  object,
  openStore,
  requireValue,
  text,
} from "./store.ts";

import type {
  Actor,
  Block,
  Message,
  Execution,
  Room,
  Owner,
  State,
} from "./state.ts";
import { validateState } from "./state.ts";
export interface Context {
  principal: CloudPrincipal;
  actorId?: string;
  approvedHomeDeviceId?: string;
}
const keyOf = (p: CloudPrincipal) => hash(`${p.region}\0${p.ownerId}`);
const publicExecution = ({
  executorId: _x,
  deviceId: _d,
  sessionId: _s,
  leaseUntil: _l,
  ...e
}: Execution) => e;
const publicMessage = ({ sourceId: _source, ...message }: Message) => message;
// 公开错误码合同：Cindy / packages/maker-shared/src/botGroupChat.ts，Apache-2.0；来源见专项文档。
const failureCodes = new Set([
  "IMAGE_INPUT_UNSUPPORTED",
  "MODEL_UNAVAILABLE",
  "AUTH_REQUIRED",
  "RATE_LIMITED",
  "UPSTREAM_OVERLOADED",
  "QUOTA_EXCEEDED",
  "NETWORK_ERROR",
  "RUNTIME_TIMEOUT",
  "RUNTIME_ERROR",
]);
function failureCode(detail: unknown): string {
  if (typeof detail !== "string" || !detail.startsWith("cindy-runtime-error:"))
    return "RUNTIME_ERROR";
  const code = detail.slice("cindy-runtime-error:".length);
  return failureCodes.has(code) ? code : "RUNTIME_ERROR";
}
export function createModel(
  dataDir: string,
  now: () => number,
  media?: {
    assertMedia(principal: CloudPrincipal, room: string, id: string): void;
    assertAvatar(principal: CloudPrincipal, url: string): void;
  },
) {
  const store = openStore<State>(
    dataDir,
    () => ({ version: 1, owners: {} }),
    validateState,
  );
  const listeners = new Set<() => void>();
  function owner(state: State, p: CloudPrincipal): Owner {
    const key = keyOf(p);
    return (state.owners[key] ??= {
      human: {
        id: randomUUID(),
        kind: "human",
        externalId: p.ownerId,
        name: "OLUME",
        avatar: null,
        homeDeviceId: null,
        disabled: false,
      },
      actors: [],
      rooms: [],
      preferences: {},
      receipts: {},
      seq: 0,
      changes: [],
    });
  }
  function actor(o: Owner, id?: string): Actor {
    const found =
      !id || id === o.human.id ? o.human : o.actors.find((a) => a.id === id);
    requireValue(found && !found.disabled, 403, "PERMISSION_DENIED");
    return found;
  }
  function home(a: Actor, p: CloudPrincipal) {
    requireValue(
      a.kind === "bot" && a.homeDeviceId === p.deviceId,
      403,
      "NOT_HOME",
    );
  }
  function room(o: Owner, id: string): Room {
    const r = o.rooms.find((r) => r.id === id);
    requireValue(r, 404, "CONVERSATION_NOT_FOUND");
    return r;
  }
  function event(
    o: Owner,
    scope: string,
    type: string,
    entityId: string,
    data: unknown,
  ) {
    o.changes.push({ seq: String(++o.seq), scope, type, entityId, data });
    if (o.changes.length > 2000) o.changes.splice(0, o.changes.length - 2000);
  }
  function notice(
    o: Owner,
    r: Room,
    type: string,
    entityId: string,
    data: unknown,
  ) {
    event(o, `conversation:${r.id}`, type, entityId, data);
    event(o, `actor:${o.human.id}`, type, entityId, {
      conversationId: r.id,
      ...object(data),
    });
  }
  function write<T>(ctx: Context, action: (o: Owner, a: Actor) => T): T {
    const value = store.transaction((s) => {
      const o = owner(s, ctx.principal);
      const result = action(o, actor(o, ctx.actorId));
      requireValue(
        Buffer.byteLength(JSON.stringify(o)) <= 8 * 1024 * 1024,
        507,
        "OWNER_STORAGE_LIMIT",
      );
      return result;
    });
    for (const listener of listeners) listener();
    return value;
  }
  function once<T>(
    o: Owner,
    a: Actor,
    route: string,
    body: Record<string, unknown>,
    action: () => T,
  ): T {
    const id = text(body.operationId, 240);
    const key = hash(`${a.id}\0${route}\0${id}`);
    const digest = hash(canonical(body));
    const known = o.receipts[key];
    if (known) {
      requireValue(known.digest === digest, 409, "OPERATION_CONFLICT");
      return known.result as T;
    }
    requireValue(Object.keys(o.receipts).length < 20000, 507, "STORAGE_LIMIT");
    const result = action();
    o.receipts[key] = { digest, result };
    return result;
  }
  function content(value: unknown, ctx: Context, roomId: string): Block[] {
    requireValue(
      Array.isArray(value) && value.length > 0 && value.length <= 40,
    );
    requireValue(Buffer.byteLength(JSON.stringify(value)) <= 64 * 1024);
    return value.map((v) => {
      const b = object(v);
      if (b.type === "media") {
        requireValue(media, 501, "MEDIA_NOT_IMPLEMENTED");
        const mediaId = text(b.mediaId);
        media.assertMedia(ctx.principal, roomId, mediaId);
        requireValue(
          Object.keys(b).every((key) =>
            ["type", "mediaId", "caption"].includes(key),
          ),
        );
        return {
          type: "media",
          mediaId,
          ...(b.caption === undefined ? {} : { caption: text(b.caption, 240) }),
        };
      }
      requireValue(b.type === "text", 501, "UNSUPPORTED_CONTENT");
      requireValue(
        Object.keys(b).every((key) => ["type", "text"].includes(key)),
      );
      return { type: "text", text: text(b.text, 64000) };
    });
  }
  function append(
    o: Owner,
    r: Room,
    author: Actor,
    blocks: Block[],
    date: string,
    sourceId?: string,
  ): Message {
    const m: Message = {
      id: randomUUID(),
      seq: String(++o.seq),
      authorId: author.id,
      author: { kind: author.kind, name: author.name },
      content: blocks,
      createdAt: date,
      deleted: false,
      threadRootId: null,
      origin: sourceId ? "import" : "user",
      ...(sourceId ? { sourceId } : {}),
    };
    r.messages.push(m);
    r.updated_at = new Date(now()).toISOString();
    notice(o, r, "message.created", m.id, {});
    return m;
  }
  function members(o: Owner, r: Room) {
    return [o.human, actor(o, r.botId)].map((a) => ({
      ...a,
      state: "joined",
      role: a.kind === "human" ? "owner" : "member",
      displayName: a.name,
      nickname: null,
      ownerActorId: o.human.id,
      ownerName: o.human.name,
      guestAccess: "none",
      accessRevision: 1,
    }));
  }
  function roomView(o: Owner, r: Room) {
    const { messages: _m, executions: _e, botId: _b, ...view } = r;
    return {
      ...view,
      topic: "",
      description: "",
      state: "joined",
      head: String(o.seq),
    };
  }
  function page(r: Room, query: URLSearchParams) {
    requireValue(
      !query.has("threadRootId") &&
        (!query.has("all") || query.get("all") === "true"),
      501,
      "UNSUPPORTED_CAPABILITY",
    );
    const limit = Number(query.get("limit") ?? 100);
    const before = query.get("before");
    requireValue(
      Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 100 &&
        (!before || /^\d{1,16}$/.test(before)),
    );
    return [...r.messages]
      .reverse()
      .filter((m) => !before || BigInt(m.seq) < BigInt(before))
      .slice(0, limit)
      .map(publicMessage);
  }
  function actorRequest(
    ctx: Context,
    route: string,
    method: string,
    b: Record<string, unknown>,
  ): unknown {
    const o = owner(store.read(), ctx.principal);
    const a = actor(o, ctx.actorId);
    const parts = route.split("/").filter(Boolean);
    if (route === "/actors" && method === "GET") return [o.human, ...o.actors];
    if (route === "/actors" && method === "POST")
      return write(ctx, (o, a) =>
        once(o, a, route, b, () => {
          requireValue(
            a.kind === "human" && b.kind === "bot",
            403,
            "PERMISSION_DENIED",
          );
          const externalId = text(b.externalId);
          const existing = o.actors.find((a) => a.externalId === externalId);
          if (existing) {
            requireValue(!existing.disabled, 409, "ACTOR_DISABLED");
            return existing;
          }
          requireValue(o.actors.length < 100, 507, "STORAGE_LIMIT");
          const result: Actor = {
            id: randomUUID(),
            kind: "bot",
            externalId,
            name: text(b.name, 160),
            avatar: null,
            homeDeviceId: null,
            disabled: false,
          };
          o.actors.push(result);
          event(o, `actor:${o.human.id}`, "actor.changed", result.id, {});
          return result;
        }),
      );
    if (
      parts[0] === "actors" &&
      parts.length === 3 &&
      parts[2] === "profile" &&
      method === "POST"
    )
      return write(ctx, (o, a) => {
        requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
        const target = actor(o, parts[1]);
        home(target, ctx.principal);
        requireValue(
          Object.keys(b).every((key) =>
            ["name", "avatar", "avatarSource"].includes(key),
          ),
        );
        const name = text(b.name, 160);
        requireValue(
          b.avatarSource === null ||
            (typeof b.avatarSource === "string" &&
              /^[a-f\d]{64}$/.test(b.avatarSource)),
        );
        if (b.avatar !== null) {
          requireValue(media, 501, "AVATAR_NOT_IMPLEMENTED");
          media.assertAvatar(ctx.principal, text(b.avatar, 2048));
        }
        target.name = name;
        target.avatar = b.avatar as string | null;
        target.avatarSource = b.avatarSource as string | null;
        event(o, `actor:${o.human.id}`, "actor.changed", target.id, {});
        return target;
      });
    if (parts[0] === "actors" && parts.length === 2 && method === "PATCH")
      return write(ctx, (o, a) => {
        requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
        const target = actor(o, parts[1]);
        requireValue(target.kind === "bot");
        if ("homeDeviceId" in b) {
          requireValue(
            Object.keys(b).every((key) =>
              ["homeDeviceId", "expectedHomeDeviceId"].includes(key),
            ),
          );
          requireValue(
            b.expectedHomeDeviceId === null ||
              typeof b.expectedHomeDeviceId === "string",
          );
          requireValue(
            target.homeDeviceId === b.expectedHomeDeviceId,
            409,
            "HOME_DEVICE_CONFLICT",
            { homeDeviceId: target.homeDeviceId },
          );
          // 其他目标设备必须经过宿主可信目录验证，仍在当前事务内执行 CAS。
          requireValue(
            b.homeDeviceId === ctx.principal.deviceId ||
              b.homeDeviceId === ctx.approvedHomeDeviceId,
            501,
            "REMOTE_HOME_NOT_IMPLEMENTED",
          );
          if (
            (target.homeDeviceId && target.homeDeviceId !== b.homeDeviceId) ||
            b.homeDeviceId !== ctx.principal.deviceId
          )
            requireValue(
              o.preferences[target.id]?.some(
                (p) =>
                  p.key === "companion.profile.v1" &&
                  p.value &&
                  typeof p.value === "object" &&
                  ["name", "description", "soul", "systemPrompt", "user"].every(
                    (key) =>
                      typeof (p.value as Record<string, unknown>)[key] ===
                      "string",
                  ),
              ),
              409,
              "PROFILE_REQUIRED",
            );
          const changedHome = target.homeDeviceId !== b.homeDeviceId;
          target.homeDeviceId = text(b.homeDeviceId);
          if (changedHome)
            for (const r of o.rooms.filter((r) => r.botId === target.id))
              for (const e of r.executions.filter(
                (e) => e.status === "running",
              )) {
                e.status = "failed";
                e.updated_at = new Date(now()).toISOString();
                e.failure_code = "RUNTIME_ERROR";
                e.epoch++;
                notice(o, r, "execution.changed", e.id, {
                  status: e.status,
                  botId: e.bot_id,
                });
              }
        } else {
          home(target, ctx.principal);
          if ("expectedHomeDeviceId" in b)
            requireValue(
              target.homeDeviceId === b.expectedHomeDeviceId,
              409,
              "HOME_DEVICE_CONFLICT",
              { homeDeviceId: target.homeDeviceId },
            );
          requireValue(
            Object.keys(b).every((k) =>
              ["name", "avatar", "disabled", "expectedHomeDeviceId"].includes(
                k,
              ),
            ),
          );
          if ("name" in b) target.name = text(b.name, 160);
          if ("avatar" in b) {
            if (b.avatar !== null) {
              requireValue(media, 501, "AVATAR_NOT_IMPLEMENTED");
              media.assertAvatar(ctx.principal, text(b.avatar, 2048));
            }
            target.avatar = b.avatar as string | null;
            target.avatarSource = null;
          }
          if ("disabled" in b) {
            requireValue(b.disabled === true);
            target.disabled = true;
          }
        }
        event(o, `actor:${o.human.id}`, "actor.changed", target.id, {});
        return target;
      });
    if (route === "/preferences" && method === "GET")
      return o.preferences[a.id] ?? [];
    if (route === "/preferences" && method === "POST")
      return write(ctx, (o, a) => {
        home(a, ctx.principal);
        return once(o, a, route, b, () => {
          const key = text(b.key, 160);
          requireValue(
            key.startsWith("companion.") &&
              Object.hasOwn(b, "value") &&
              Buffer.byteLength(JSON.stringify(b.value)) <= 60 * 1024,
          );
          const rows = (o.preferences[a.id] ??= []);
          const old = rows.find((r) => r.key === key);
          requireValue(
            b.expectedRevision === (old?.revision ?? 0),
            409,
            "REVISION_CONFLICT",
            { revision: old?.revision ?? 0 },
          );
          const row = {
            key,
            value: b.value,
            revision: (old?.revision ?? 0) + 1,
          };
          if (old) Object.assign(old, row);
          else rows.push(row);
          event(o, `actor:${o.human.id}`, "preference.changed", a.id, {});
          return row;
        });
      });
    requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
  }
  function conversationRequest(
    ctx: Context,
    route: string,
    method: string,
    b: Record<string, unknown>,
    query: URLSearchParams,
  ): unknown {
    const o = owner(store.read(), ctx.principal);
    const parts = route.split("/").filter(Boolean);
    if (route === "/conversations" && method === "GET") {
      const limit = Number(query.get("limit") ?? 100);
      requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100);
      return o.rooms
        .filter((r) => !query.get("after") || r.id > query.get("after")!)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, limit)
        .map((r) => roomView(o, r));
    }
    if (route === "/conversations" && method === "POST")
      return write(ctx, (o, a) =>
        once(o, a, route, b, () => {
          requireValue(
            a.kind === "human" && b.kind === "direct",
            501,
            "GROUPS_NOT_IMPLEMENTED",
          );
          requireValue(
            Array.isArray(b.participants) &&
              b.participants.length === 1 &&
              b.participants[0] === b.sourceId,
          );
          const bot = actor(o, text(b.sourceId));
          requireValue(bot.kind === "bot");
          const existing = o.rooms.find((r) => r.botId === bot.id);
          if (existing) return roomView(o, existing);
          const date = new Date(now()).toISOString();
          const r: Room = {
            id: randomUUID(),
            name: text(b.name, 160),
            kind: "direct",
            revision: 1,
            archived: false,
            created_at: date,
            updated_at: date,
            response_mode: "all",
            speaking_mode: "auto",
            botId: bot.id,
            messages: [],
            executions: [],
          };
          o.rooms.push(r);
          event(o, `actor:${o.human.id}`, "membership.changed", r.id, {});
          return roomView(o, r);
        }),
      );
    if (parts[0] === "conversations" && parts.length >= 2) {
      const r = room(o, parts[1]!);
      if (method === "GET") {
        if (parts[2] === "snapshot" && parts.length === 3)
          return {
            room: roomView(o, r),
            members: members(o, r),
            messages: page(r, new URLSearchParams()),
            cursor: String(o.seq),
            reads: [],
          };
        if (parts[2] === "members" && parts.length === 3) return members(o, r);
        if (parts[2] === "messages" && parts.length <= 4) {
          if (parts[3]) {
            const m = r.messages.find((m) => m.id === parts[3]);
            requireValue(m, 404, "MESSAGE_NOT_FOUND");
            return publicMessage(m);
          }
          return page(r, query);
        }
        if (parts[2] === "executions" || parts[2] === "execution-failures")
          return r.executions
            .filter(
              (execution) =>
                parts[2] !== "execution-failures" ||
                execution.status === "failed",
            )
            .map(publicExecution);
      }
      if (parts[2] === "import" && parts.length === 3 && method === "POST")
        return write(ctx, (o, a) => {
          const r = room(o, parts[1]!);
          home(actor(o, r.botId), ctx.principal);
          requireValue(a.id === o.human.id);
          return once(o, a, route, b, () => {
            requireValue(Array.isArray(b.messages) && b.messages.length <= 100);
            let imported = 0;
            for (const value of b.messages) {
              const m = object(value);
              const source = text(m.sourceId, 200);
              const author = actor(o, text(m.authorId));
              requireValue(
                [r.botId, o.human.id].includes(author.id),
                403,
                "PERMISSION_DENIED",
              );
              const date = text(m.createdAt, 40);
              requireValue(Number.isFinite(Date.parse(date)));
              const blocks = content(m.content, ctx, r.id);
              const previous = r.messages.find((v) => v.sourceId === source);
              if (previous) {
                requireValue(
                  previous.authorId === author.id &&
                    previous.createdAt === date &&
                    canonical(previous.content) === canonical(blocks),
                  409,
                  "OPERATION_CONFLICT",
                );
                continue;
              }
              append(o, r, author, blocks, date, source);
              imported++;
            }
            return { imported };
          });
        });
      if (parts[2] === "messages" && parts.length === 3 && method === "POST")
        return write(ctx, (o, a) => {
          const r = room(o, parts[1]!);
          requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
          const bot = actor(o, r.botId);
          requireValue(bot.homeDeviceId, 409, "HOME_REQUIRED");
          return once(o, a, route, b, () => {
            requireValue(
              Object.keys(b).every((k) =>
                ["operationId", "content", "mentions"].includes(k),
              ),
              501,
              "UNSUPPORTED_CAPABILITY",
            );
            const mentions = b.mentions;
            requireValue(
              mentions === undefined ||
                (Array.isArray(mentions) &&
                  mentions.every((id) => [r.botId, o.human.id].includes(id))),
            );
            const m = append(
              o,
              r,
              a,
              content(b.content, ctx, r.id),
              new Date(now()).toISOString(),
            );
            const date = new Date(now()).toISOString();
            const e: Execution = {
              id: randomUUID(),
              conversation_id: r.id,
              source_message_id: m.id,
              bot_id: r.botId,
              requester_id: a.id,
              context_seq: m.seq,
              epoch: 0,
              status: "queued",
              access_mode: "owner",
              access_revision: 1,
              leaseUntil: 0,
              created_at: date,
              updated_at: date,
            };
            r.executions.push(e);
            notice(o, r, "execution.changed", e.id, {
              status: "queued",
              botId: r.botId,
            });
            return publicMessage(m);
          });
        });
      if (parts[2] === "executions" && parts[3] && method === "POST")
        return write(ctx, (o, a) => {
          const r = room(o, parts[1]!);
          const e = r.executions.find((e) => e.id === parts[3]);
          requireValue(e, 404, "EXECUTION_NOT_FOUND");
          if (parts[4] === "control" && parts.length === 5) {
            requireValue(a.kind === "human", 403, "PERMISSION_DENIED");
            requireValue(b.action === "stop");
            return once(o, a, route, b, () => {
              if (["queued", "running"].includes(e.status)) {
                e.status = "cancelled";
                e.updated_at = new Date(now()).toISOString();
                e.epoch++;
                notice(o, r, "execution.changed", e.id, {
                  status: e.status,
                  botId: e.bot_id,
                });
              }
              return { id: e.id, status: e.status };
            });
          }
          home(actor(o, e.bot_id), ctx.principal);
          requireValue(a.id === e.bot_id, 403, "PERMISSION_DENIED");
          requireValue(parts.length === 4, 501, "UNSUPPORTED_CAPABILITY");
          const update = () => {
            requireValue(
              e.executorId === b.executorId &&
                e.deviceId === ctx.principal.deviceId &&
                e.sessionId === ctx.principal.sessionId &&
                e.epoch === b.epoch &&
                e.status === "running" &&
                e.leaseUntil > now(),
              409,
              "STALE_EXECUTOR",
            );
            requireValue(
              ["heartbeat", "complete", "fail"].includes(String(b.action)),
            );
            requireValue(
              !b.content,
              501,
              "DIRECT_COMPLETION_CONTENT_UNSUPPORTED",
            );
            if (b.action === "heartbeat") e.leaseUntil = now() + 60000;
            else {
              e.status = b.action === "complete" ? "completed" : "failed";
              if (e.status === "failed") e.failure_code = failureCode(b.detail);
              notice(o, r, "execution.changed", e.id, {
                status: e.status,
                botId: e.bot_id,
              });
            }
            e.updated_at = new Date(now()).toISOString();
            return { id: e.id, status: e.status, epoch: e.epoch };
          };
          text(b.operationId, 240);
          return b.action === "heartbeat"
            ? update()
            : once(o, a, route, b, update);
        });
    }
    requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
  }
  function claimExecution(
    ctx: Context,
    route: string,
    b: Record<string, unknown>,
  ): unknown {
    const o = owner(store.read(), ctx.principal);
    const a = actor(o, ctx.actorId);
    home(a, ctx.principal);
    requireValue(
      b.directRoomVersion === 1,
      501,
      "DIRECT_ROOM_VERSION_REQUIRED",
    );
    text(b.executorId);
    const operation = text(b.operationId, 240);
    const receiptKey = hash(`${a.id}\0${route}\0${operation}`);
    const executions = o.rooms
      .filter((room) => room.botId === a.id)
      .flatMap((room) => room.executions);
    const expired = executions.some(
      (execution) =>
        execution.status === "running" && execution.leaseUntil <= now(),
    );
    const running = executions.some(
      (execution) => execution.status === "running",
    );
    const queued = executions.some(
      (execution) =>
        execution.status === "queued" &&
        (!b.executionId || execution.id === b.executionId),
    );
    if (!o.receipts[receiptKey] && !expired && (running || !queued))
      return { execution: null };
    return write(ctx, (o, a) => {
      home(a, ctx.principal);
      requireValue(
        b.directRoomVersion === 1,
        501,
        "DIRECT_ROOM_VERSION_REQUIRED",
      );
      const executorId = text(b.executorId);
      return once(o, a, route, b, () => {
        const all = o.rooms
          .filter((r) => r.botId === a.id)
          .flatMap((r) => r.executions.map((e) => ({ r, e })));
        for (const { r, e } of all)
          if (e.status === "running" && e.leaseUntil <= now()) {
            e.status = "failed";
            e.updated_at = new Date(now()).toISOString();
            e.failure_code = "RUNTIME_TIMEOUT";
            notice(o, r, "execution.changed", e.id, {
              status: e.status,
              botId: a.id,
            });
          }
        if (all.some(({ e }) => e.status === "running"))
          return { execution: null };
        const found = all.find(
          ({ e }) =>
            e.status === "queued" && (!b.executionId || e.id === b.executionId),
        );
        if (!found) return { execution: null };
        const { r, e } = found;
        e.epoch++;
        e.status = "running";
        e.executorId = executorId;
        e.deviceId = ctx.principal.deviceId;
        e.sessionId = ctx.principal.sessionId;
        e.leaseUntil = now() + 60000;
        notice(o, r, "execution.changed", e.id, {
          status: "running",
          botId: a.id,
        });
        return { execution: publicExecution(e) };
      });
    });
  }
  function request(
    ctx: Context,
    route: string,
    method: string,
    body: unknown,
    query: URLSearchParams,
  ): unknown {
    // 初始化身份只写一次，随后 GET 不落盘。
    if (!store.read().owners[keyOf(ctx.principal)]) write(ctx, () => null);
    const o = owner(store.read(), ctx.principal);
    actor(o, ctx.actorId);
    const parts = route.split("/").filter(Boolean);
    const b = method === "GET" ? {} : object(body);
    if (route === "/me" && method === "GET")
      return {
        actor: o.human,
        deviceId: ctx.principal.deviceId,
        capabilities: { companionHome: true, directRoomClaim: true },
      };
    if (parts[0] === "actors" || route === "/preferences")
      return actorRequest(ctx, route, method, b);
    if (parts[0] === "conversations")
      return conversationRequest(ctx, route, method, b, query);
    if (route === "/executions/claim" && method === "POST")
      return claimExecution(ctx, route, b);
    requireValue(false, 501, "UNSUPPORTED_CAPABILITY");
  }
  return {
    request,
    authorizeMedia(
      principal: CloudPrincipal,
      roomId: string,
      actorId: string | undefined,
      writeAccess: boolean,
    ) {
      const o = store.read().owners[keyOf(principal)];
      requireValue(o, 404, "CONVERSATION_NOT_FOUND");
      const r = room(o, roomId);
      const a = actor(o, actorId);
      requireValue(
        a.id === o.human.id || a.id === r.botId,
        403,
        "PERMISSION_DENIED",
      );
      if (writeAccess && a.kind === "bot") home(a, principal);
    },
    referencedMedia() {
      return new Set(
        Object.values(store.read().owners).flatMap((o) =>
          o.rooms.flatMap((r) =>
            r.messages.flatMap((m) =>
              m.content.flatMap((b) => (b.mediaId ? [b.mediaId] : [])),
            ),
          ),
        ),
      );
    },
    referencedAvatars() {
      return new Set(
        Object.values(store.read().owners).flatMap((o) =>
          [o.human, ...o.actors].flatMap((a) => (a.avatar ? [a.avatar] : [])),
        ),
      );
    },
    refreshProfile(
      ctx: Context,
      profile: {
        ownerId: string;
        region: string;
        displayName: string;
        avatarUrl: string | null;
      },
    ) {
      requireValue(
        profile.ownerId === ctx.principal.ownerId &&
          profile.region === ctx.principal.region,
        403,
        "PROFILE_OWNER_MISMATCH",
      );
      text(profile.displayName, 160);
      requireValue(
        profile.avatarUrl === null ||
          (typeof profile.avatarUrl === "string" &&
            profile.avatarUrl.length <= 2048),
      );
      const existing = store.read().owners[keyOf(ctx.principal)]?.human;
      if (
        existing?.name === profile.displayName &&
        existing.avatar === profile.avatarUrl
      )
        return { actor: existing };
      return write(ctx, (o) => {
        o.human.name = profile.displayName;
        o.human.avatar = profile.avatarUrl;
        event(o, `actor:${o.human.id}`, "actor.changed", o.human.id, {});
        return { actor: o.human };
      });
    },
    close: () => store.close(),
    listen(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    changes(ctx: Context, scope: string, after: string) {
      const o = owner(store.read(), ctx.principal);
      requireValue(
        scope === `actor:${o.human.id}` ||
          o.rooms.some((r) => scope === `conversation:${r.id}`),
        403,
        "PERMISSION_DENIED",
      );
      requireValue(/^\d{1,16}$/.test(after) && BigInt(after) <= BigInt(o.seq));
      const first = o.changes[0];
      requireValue(
        !first || after === "0" || BigInt(after) >= BigInt(first.seq) - 1n,
        409,
        "RESET_REQUIRED",
        { head: String(o.seq) },
      );
      return {
        cursor: String(o.seq),
        changes: o.changes.filter(
          (c) => c.scope === scope && BigInt(c.seq) > BigInt(after),
        ),
      };
    },
  };
}
