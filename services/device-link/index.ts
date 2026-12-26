import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import path from "node:path";
import { AccountMedia, type AccountMediaOptions } from "./media.ts";
import { BLOB_PATH_PREFIX } from "../../packages/device-link-relay/src/media.ts";
import { RelayError } from "../../packages/device-link-relay/src/errors.ts";
import { createDevicePush, type DevicePushOptions } from "./push.ts";
import { PushError } from "./apns.ts";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import {
  CONTROL_KINDS,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  ROUTED_KINDS,
  WS_MAX_PAYLOAD_BYTES,
  SERVER_CAPABILITY_NOTIFY,
  PROVIDER_SHARE_RELAY_CAPABILITY,
  PROVIDER_SHARE_DIRECT_SIGNAL_CAPABILITY,
  parseProviderShareScope,
  parseSharedTaskScope,
  SHARED_TASK_RELAY_CAPABILITY,
  type Envelope,
  type PresenceSnapshot,
  type RelayErrorCode,
} from "../../packages/device-link-protocol/src/index.ts";
import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";
import {
  DeviceDirectory,
  deviceKey,
  ownerKey,
  type DeviceRecord,
} from "./directory.ts";
import {
  parseFrame,
  parseHello,
  parsePresence,
  record,
  text,
} from "./protocol.ts";
import { createTurnCredentialIssuer, type TurnConfiguration } from "./turn.ts";
import { AUTOMATION_HOST, createAutomationHosts } from "./plugin-automation-host.ts";
import { frameBytes } from "./frame-bytes.ts";

import {
  ProviderDelegations,
  ProviderDelegationError,
  providerDelegationAction,
  type ProviderDelegationOptions,
} from "./provider-delegations.ts";
import {
  ProviderSharing,
  PROVIDER_SHARE_PATH,
  type ProviderSharingOptions,
} from "./provider-sharing.ts";
import { ProviderShareError } from "./provider-share-store.ts";
import { providerDirectRoute } from "./provider-direct.ts";

import { SharedTaskService, SHARED_TASK_PATH, type SharedTaskConfiguration } from "./shared-task/service.ts";
import { SharedTaskError } from "./shared-task/store.ts";
import { SHARED_MEDIA_PREFIX, SHARED_MEDIA_QUERY } from "./shared-task/media.ts";

const PREFIX = "/api/device-link";
const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_QUEUE_BYTES = 64 * 1024 * 1024;

export interface DeviceLinkOptions {
  /** 显式配置 APNs 与账户会话校验后才开放 notify。null 表示配置读取失败。 */
  push?: DevicePushOptions | null;
  /** 显式提供全部账户/锁适配及媒体配置后才开放任务scope。 */
  sharedTasks?: SharedTaskConfiguration;
  authenticate: CloudAuthenticate;
  /** 最终投递只读同步复核；所有中继都必须提供，独立于分享和keyring。 */
  isSessionActive: ProviderDelegationOptions["isSessionActive"];
  region: CloudPrincipal["region"];
  dataDirectory: string;
  /** 显式配置后才下发短期 TURN 凭据。null 表示配置读取失败。 */
  turn?: TurnConfiguration | null;
  /** 账户层原子撤销该 owner/region/device 的全部现存会话；缺省时不开放 DELETE。 */
  revokeDeviceSessions?: (
    actor: CloudPrincipal,
    deviceId: string,
  ) => Promise<void>;
  /** 可调预算供合成测试；生产默认定时复核撤销与无心跳设备。 */
  maintenanceIntervalMs?: number;
  idleTimeoutMs?: number;
  helloTimeoutMs?: number;
  authTimeoutMs?: number;
  maxConnections?: number;
  /** 缺省不启用账户媒体；宿主提供固定公共 origin 和磁盘预算。 */
  media?: AccountMediaOptions;
  /** 真实分享/成员权威库接线前不配置；仅开放委派 REST，不声明 scoped relay。 */
  providerDelegations?: ProviderDelegationOptions;
  /** 同区域供应商分享：身份名片发行者、公钥与当前会员映射均须来自账户层。 */
  providerSharing?: ProviderSharingOptions;
}
interface Connection {
  ws: WebSocket;
  token: string;
  principal: CloudPrincipal;
  row?: DeviceRecord;
  lastSeenAt: number;
  queue: Promise<void>;
  queuedBytes: number;
  queuedFrames: number;
  closed: boolean;
  notifications: Promise<void>;
  notificationCount: number;
}

function bearer(request: IncomingMessage): string {
  const header = request.headers.authorization;
  if (!header || header.length > 16_384 || !/^Bearer [^\s]+$/.test(header))
    throw new Error("UNAUTHORIZED");
  return header.slice(7);
}
function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}
function routePath(request: IncomingMessage): string {
  return new URL(request.url ?? "/", "http://localhost").pathname;
}
function snapshot(row: DeviceRecord, online: boolean): PresenceSnapshot {
  return {
    deviceId: row.deviceId,
    deviceName: row.manualName ?? row.hello.deviceName,
    selfName: row.hello.deviceName,
    deviceInfo: row.hello.deviceInfo ?? null,
    platform: row.hello.platform,
    appVersion: row.hello.appVersion,
    lastSeenAt: row.lastSeenAt,
    online,
    busy: online && row.hello.busy,
    remoteControlEnabled: row.hello.remoteControlEnabled,
  };
}
async function readBody(
  request: IncomingMessage,
  options: { allowEmpty?: boolean; maxBytes?: number } = {},
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > (options.maxBytes ?? 4096)) throw new Error("BAD_REQUEST");
    chunks.push(bytes);
  }
  if (size === 0 && options.allowEmpty) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** 可组合的 HTTP/WS 模块；宿主持有端口、TLS、账户实现与总关闭顺序。 */
export function createDeviceLinkService(options: DeviceLinkOptions) {
  if (typeof options.isSessionActive !== "function")
    throw Error("设备中继需要同步会话核验器");
  if (options.providerDelegations && options.providerSharing?.direct)
    throw Error("分享委派不能配置两个权威来源");
  const isSharingSessionActive =
    options.providerSharing?.isSessionActive ??
    options.providerSharing?.direct?.isSessionActive ??
    options.isSessionActive;
  if (options.providerSharing && typeof isSharingSessionActive !== "function")
    throw Error("分享中继需要同步会话核验器");
  if (options.sharedTasks && !options.media) throw Error("共享任务需要专用媒体接线");
  const directory = new DeviceDirectory(options.dataDirectory);
  const sharing = options.providerSharing
    ? new ProviderSharing(options.dataDirectory, options.providerSharing)
    : undefined;
  const integratedDirect = sharing && options.providerSharing?.direct;
  let delegations: ProviderDelegations | undefined;
  if (integratedDirect) {
    delegations = new ProviderDelegations({
      readAuthority: input => sharing.ready() ? sharing.store.delegationAuthority(input, directory) : null,
      isSessionActive: integratedDirect.isSessionActive,
      now: options.providerSharing?.now,
    });
  } else if (options.providerDelegations) {
    delegations = new ProviderDelegations(options.providerDelegations);
  }
  const shareRoute = (actor: CloudPrincipal, frame: Envelope, register = false) => {
    if (!sharing?.ready()) return null;
    return providerDirectRoute(sharing.store, integratedDirect ? delegations : undefined, actor, frame, register);
  };
  const issueTurnCredentials = createTurnCredentialIssuer(options.turn ?? undefined);
  const media = options.media
    ? new AccountMedia(
        path.join(options.dataDirectory, "media"),
        options.media,
        authenticate,
      )
    : undefined;
  let push: ReturnType<typeof createDevicePush>;
  let pushUnavailable = options.push === null;
  try {
    push = createDevicePush(options.dataDirectory, options.push ?? undefined);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "PUSH_STORAGE_INVALID") throw error;
    pushUnavailable = true;
    console.error("OLUME APNs 推送状态无法读取，仅推送暂停。");
  }
  const sockets = new Set<Connection>();
  const routes = new Map<string, Connection>();
  const removing = new Set<string>();
  const automationHosts = createAutomationHosts(options.dataDirectory, directory,
    identity => !removing.has(deviceKey(identity)) && options.isSessionActive(identity));
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: WS_MAX_PAYLOAD_BYTES,
    perMessageDeflate: false,
  });
  let stopped = false;
  const tasks = options.sharedTasks && options.media ? new SharedTaskService(
    path.join(options.dataDirectory, "shared-task"), { ...options.sharedTasks,
      isSessionActive: options.isSessionActive,
      hostOnline: identity => { const peer = routes.get(deviceKey(identity)); return !!peer?.row && currentForDelivery(peer); },
    }, options.media, authenticate,
  ) : undefined;
  let queuedBytes = 0;
  let pendingUpgrades = 0;
  let sweeping = false;

  async function authenticate(token: string): Promise<CloudPrincipal> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const principal = await Promise.race([
        options.authenticate(token),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("UNAUTHORIZED")),
            options.authTimeoutMs ?? 5000,
          );
        }),
      ]);
      if (
        stopped ||
        !text(principal.ownerId) ||
        !text(principal.deviceId) ||
        !text(principal.sessionId) ||
        principal.region !== options.region ||
        !Number.isFinite(principal.expiresAt) ||
        principal.expiresAt <= Date.now()
      )
        throw new Error("UNAUTHORIZED");
      return principal;
    } catch {
      throw new Error("UNAUTHORIZED");
    } finally {
      clearTimeout(timer);
    }
  }
  function send(connection: Connection, frame: Envelope): boolean {
    if (connection.closed || connection.ws.readyState !== WebSocket.OPEN)
      return false;
    const data = JSON.stringify(frame);
    if (
      connection.ws.bufferedAmount + Buffer.byteLength(data) >
      MAX_QUEUE_BYTES
    ) {
      disconnect(connection, 1013, "outbound backpressure");
      return false;
    }
    connection.ws.send(data, (error) => {
      if (error) disconnect(connection, 1011, "send failed");
    });
    return true;
  }
  function relayError(
    connection: Connection,
    code: RelayErrorCode,
    frame?: Pick<Envelope, "id" | "dst" | "providerShare" | "sharedTask">,
  ): void {
    send(connection, {
      v: PROTOCOL_VERSION,
      kind: "relay-error",
      id: frame?.id,
      ...(frame?.providerShare ? { providerShare: frame.providerShare } : {}),
      ...(frame?.sharedTask ? { sharedTask: frame.sharedTask } : {}),
      payload: {
        code,
        message: code,
        ...(frame?.dst ? { dst: frame.dst } : {}),
      },
    });
  }
  async function current(connection: Connection): Promise<boolean> {
    if (connection.closed || stopped) return false;
    if (removing.has(deviceKey(connection.principal))) return false;
    try {
      const principal = await authenticate(connection.token);
      if (
        connection.closed ||
        stopped ||
        removing.has(deviceKey(connection.principal))
      )
        return false;
      if (
        deviceKey(principal) !== deviceKey(connection.principal) ||
        principal.sessionId !== connection.principal.sessionId
      )
        throw new Error("UNAUTHORIZED");
      connection.principal = principal;
      return true;
    } catch {
      disconnect(connection, 4401, "unauthorized");
      return false;
    }
  }
  /** 所有异步鉴权结束后使用；检查到send之间不能再await。 */
  function currentForDelivery(peer: Connection): boolean {
    try {
      return (
        !stopped &&
        !peer.closed &&
        peer.ws.readyState === WebSocket.OPEN &&
        peer.principal.expiresAt > Date.now() &&
        !removing.has(deviceKey(peer.principal)) &&
        routes.get(deviceKey(peer.principal)) === peer &&
        options.isSessionActive(peer.principal) === true
      );
    } catch {
      return false;
    }
  }
  function broadcast(row: DeviceRecord, online: boolean): void {
    const presence = snapshot(row, online);
    for (const connection of routes.values()) {
      if (ownerKey(connection.principal) !== ownerKey(row)) continue;
      // 目录变化也不能发送给已撤销的接收者。只发仍属同代路由的快照。
      if (connection.notificationCount >= 128) {
        disconnect(connection, 1013, "presence backpressure");
        continue;
      }
      connection.notificationCount++;
      connection.notifications = connection.notifications
        .then(async () => {
          if (
            (await current(connection)) &&
            routes.get(deviceKey(connection.principal)) === connection
          )
            send(connection, {
              v: PROTOCOL_VERSION,
              kind: "presence-changed",
              payload: presence,
            });
        })
        .finally(() => {
          connection.notificationCount--;
        });
    }
  }
  function disconnect(
    connection: Connection,
    code = 1000,
    reason = "closed",
  ): void {
    if (connection.closed) return;
    connection.closed = true;
    connection.token = "";
    sockets.delete(connection);
    const key = deviceKey(connection.principal);
    if (routes.get(key) === connection) {
      routes.delete(key);
      if (!stopped) {
        try { tasks?.presenceChanged(); }
        catch { console.warn("[device-link] 共享任务离线状态保存失败"); }
      }
      if (connection.row) {
        // 心跳只更新内存；断线持久化最后活动时间，避免每次 ping 重写目录。
        try {
          directory.save(connection.row);
        } catch {
          console.warn("[device-link] 保存离线设备时间失败，保留上次持久快照");
        }
        broadcast(connection.row, false);
      }
    }
    connection.ws.close(code, reason);
    const timer = setTimeout(() => connection.ws.terminate(), 250);
    timer.unref();
    connection.ws.once("close", () => clearTimeout(timer));
  }
  async function processFrame(
    connection: Connection,
    raw: RawData,
    binary: boolean,
  ): Promise<void> {
    if (!(await current(connection))) return;
    if (binary) {
      relayError(connection, "BAD_REQUEST");
      return;
    }
    const bytes = frameBytes(raw);
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      relayError(
        connection,
        bytes.length > MAX_FRAME_BYTES ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
      );
      return;
    }
    const reference = record(value)
      ? {
          id: text(value.id) ? value.id : undefined,
          dst: text(value.dst) ? value.dst : undefined,
          ...(value.providerShare === undefined && parseSharedTaskScope(value.sharedTask)
            ? { sharedTask: parseSharedTaskScope(value.sharedTask)! } : {}),
          ...(value.sharedTask === undefined && parseProviderShareScope(value.providerShare)
            ? { providerShare: parseProviderShareScope(value.providerShare)! } : {}),
        }
      : undefined;
    if (bytes.length > MAX_FRAME_BYTES) {
      relayError(connection, "PAYLOAD_TOO_LARGE", reference);
      return;
    }
    if (record(value) && value.v !== PROTOCOL_VERSION) {
      relayError(connection, "VERSION_MISMATCH", reference);
      disconnect(connection, 4400, "protocol version mismatch");
      return;
    }
    const frame = parseFrame(value, !!sharing, !!tasks);
    if (!frame) {
      relayError(connection, "BAD_REQUEST", reference);
      return;
    }
    if (!connection.row && frame.kind !== "hello") {
      relayError(connection, "BAD_REQUEST", frame);
      disconnect(connection, 4400, "hello required");
      return;
    }
    if (frame.kind === "hello") {
      if (connection.row) {
        relayError(connection, "BAD_REQUEST", frame);
        return;
      }
      const hello = parseHello(frame.payload, connection.principal.deviceId);
      if (!hello) {
        relayError(connection, "BAD_REQUEST", frame);
        return;
      }
      const row: DeviceRecord = {
        ownerId: connection.principal.ownerId,
        region: connection.principal.region,
        deviceId: connection.principal.deviceId,
        hello,
        authorization: directory.authorization(connection.principal, hello),
        manualName: directory.get(connection.principal)?.manualName ?? null,
        lastSeenAt: Date.now(),
      };
      directory.save(row);
      const key = deviceKey(connection.principal);
      const previous = routes.get(key);
      connection.row = row;
      // 先发布新路由，旧连接清理不能覆盖新元数据或广播过时的离线状态。
      routes.set(key, connection);
      try { tasks?.presenceChanged(); }
      catch { console.warn("[device-link] 共享任务重连状态保存失败"); }
      if (previous) disconnect(previous, 4409, "replaced");
      send(connection, {
        v: PROTOCOL_VERSION,
        kind: "hello-ack",
        payload: {
          serverProtocolVersion: PROTOCOL_VERSION,
          deviceId: row.deviceId,
          userId: row.ownerId,
          capabilities: [
            ...(push ? [SERVER_CAPABILITY_NOTIFY] : []),
            ...(tasks?.store.ready() ? [SHARED_TASK_RELAY_CAPABILITY] : []),
            ...(sharing?.ready() ? [PROVIDER_SHARE_RELAY_CAPABILITY] : []),
            ...(integratedDirect && sharing?.ready() ? [PROVIDER_SHARE_DIRECT_SIGNAL_CAPABILITY] : []),
          ],
        },
      });
      broadcast(row, true);
    } else if (frame.sharedTask && tasks) {
      const route = tasks.store.route(connection.principal, frame);
      const destination = route && routes.get(deviceKey(route.destination));
      if (!route || !destination || !(await current(destination))) {
        relayError(connection, "DEVICE_OFFLINE", frame); return;
      }
      if (!(await current(connection))) return;
      const fresh = tasks.store.route(connection.principal, frame);
      if (!fresh || fresh.generation !== route.generation ||
        !currentForDelivery(connection) || !currentForDelivery(destination)) {
        relayError(connection, "DEVICE_OFFLINE", frame); return;
      }
      if (![connection, destination].every(peer => peer.row?.hello.capabilities?.includes(SHARED_TASK_RELAY_CAPABILITY))) {
        relayError(connection, "VERSION_MISMATCH", frame); return;
      }
      // 任务作用域由成员关系授权，独立于同账号整机远控开关；客户端仍须校验具体任务操作。
      if (!send(destination, { ...frame, src: connection.principal.deviceId, sharedTask: fresh.scope }))
        relayError(connection, "DEVICE_OFFLINE", frame);
    } else if (frame.providerShare && sharing) {
      const route = shareRoute(connection.principal, frame);
      const destination = route && routes.get(deviceKey(route.destination));
      if (!route || !destination || !(await current(destination))) {
        relayError(connection, "DEVICE_OFFLINE", frame);
        return;
      }
      if (!(await current(connection))) return;
      const fresh = shareRoute(connection.principal, frame);
      if (
        !fresh ||
        fresh.version !== route.version ||
        !currentForDelivery(connection) ||
        !currentForDelivery(destination)
      ) {
        relayError(connection, "DEVICE_OFFLINE", frame);
        return;
      }
      if (![connection, destination].every(peer =>
        peer.row?.hello.capabilities?.includes(PROVIDER_SHARE_RELAY_CAPABILITY),
      )) {
        relayError(connection, "VERSION_MISMATCH", frame);
        return;
      }
      if (
        fresh.scope.target.role === "host" &&
        ["link-open", "invoke"].includes(frame.kind) &&
        !destination.row?.hello.remoteControlEnabled
      ) {
        relayError(connection, "REMOTE_DISABLED", frame);
        return;
      }
      // 最后一个await之后同步复核双方会话；轮流await查询不能构成同一投递时点的检查。
      try {
        if (![connection, destination].every(peer => isSharingSessionActive?.(peer.principal) === true)) {
          relayError(connection, "DEVICE_OFFLINE", frame);
          return;
        }
      } catch {
        relayError(connection, "DEVICE_OFFLINE", frame);
        return;
      }
      // 鉴权 await 后重新读取成员代次，登记与投递间无 await；不能把 scope 降格成同账号连接。
      const committed = shareRoute(connection.principal, frame, true);
      if (!committed || !send(destination, { ...frame, src: connection.principal.deviceId, providerShare: committed.scope }))
        relayError(connection, "DEVICE_OFFLINE", frame);
    } else if (frame.kind === "ping") {
      if (frame.payload !== undefined && frame.payload !== null) {
        relayError(connection, "BAD_REQUEST", frame);
        return;
      }
      send(connection, { v: PROTOCOL_VERSION, kind: "pong", id: frame.id });
    } else if (frame.kind === "presence-set") {
      const patch = parsePresence(frame.payload);
      if (!patch) {
        relayError(connection, "BAD_REQUEST", frame);
        return;
      }
      const row = {
        ...connection.row!,
        hello: { ...connection.row!.hello, ...patch },
        lastSeenAt: Date.now(),
      };
      row.authorization = directory.authorization(connection.principal, row.hello);
      directory.save(row);
      connection.row = row;
      broadcast(row, true);
    } else if (frame.kind === "notify" && push) {
      try {
        push.notify(
          connection.principal, frame.id, frame.payload,
          () => current(connection),
          code => {
            if (!connection.closed) relayError(connection, code, frame);
          },
        );
      } catch (error) {
        relayError(
          connection,
          error instanceof PushError && error.code !== "NOT_SUPPORTED"
            ? error.code : "INTERNAL",
          frame,
        );
      }
    } else if (ROUTED_KINDS.has(frame.kind)) {
      const destination = routes.get(
        deviceKey({ ...connection.principal, deviceId: frame.dst! }),
      );
      if (!destination || !(await current(destination))) {
        relayError(connection, "DEVICE_OFFLINE", frame);
        return;
      }
      if (!(await current(connection))) return;
      if (!currentForDelivery(connection) || !currentForDelivery(destination)) {
        relayError(connection, "DEVICE_OFFLINE", frame);
        return;
      }
      if (
        CONTROL_KINDS.has(frame.kind) &&
        !destination.row!.hello.remoteControlEnabled
      ) {
        relayError(connection, "REMOTE_DISABLED", frame);
        return;
      }
      // payload 原样转发，包括可靠传输分片/ACK；只覆写来源，不解析业务 channel。
      if (!send(destination, { ...frame, src: connection.principal.deviceId }))
        relayError(connection, "DEVICE_OFFLINE", frame);
    } else {
      relayError(connection, "BAD_REQUEST", frame); // notify 等未实现能力明确拒绝。
      return;
    }
    connection.lastSeenAt = Date.now();
    if (connection.row)
      connection.row = { ...connection.row, lastSeenAt: connection.lastSeenAt };
  }
  function connected(
    ws: WebSocket,
    token: string,
    principal: CloudPrincipal,
  ): void {
    const connection: Connection = {
      ws,
      token,
      principal,
      lastSeenAt: Date.now(),
      queue: Promise.resolve(),
      queuedBytes: 0,
      queuedFrames: 0,
      closed: false,
      notifications: Promise.resolve(),
      notificationCount: 0,
    };
    sockets.add(connection);
    ws.on("error", () => disconnect(connection, 1011, "socket failed"));
    ws.on("close", () => disconnect(connection));
    ws.on("message", (data, binary) => {
      if (connection.closed) return;
      const size = Array.isArray(data)
        ? data.reduce((sum, part) => sum + part.length, 0)
        : data.byteLength;
      if (
        connection.queuedBytes + size > MAX_QUEUE_BYTES ||
        queuedBytes + size > MAX_TOTAL_QUEUE_BYTES ||
        connection.queuedFrames >= 128
      ) {
        disconnect(connection, 1013, "inbound backpressure");
        return;
      }
      connection.queuedBytes += size;
      connection.queuedFrames++;
      queuedBytes += size;
      // 同一来源严格 FIFO；异步鉴权不得把 link-accept 提前到早先路由错误之前。
      connection.queue = connection.queue
        .then(() => processFrame(connection, data, binary))
        .catch(() => {
          relayError(connection, "INTERNAL");
          disconnect(connection, 1011, "internal error");
        })
        .finally(() => {
          connection.queuedBytes -= size;
          connection.queuedFrames--;
          queuedBytes -= size;
        });
    });
  }
  const maintenance = setInterval(() => {
    media?.maintain();
    try { tasks?.maintain(); } catch { console.warn("[device-link] 共享任务维护失败，继续失败关闭"); }
    try { sharing?.store.maintain(); } catch { console.warn("[device-link] 分享过期清理失败，接口仍按期限拒绝授权"); }
    if (sweeping || stopped) return;
    sweeping = true;
    void Promise.all(
      [...sockets].map(async (connection) => {
        const budget = connection.row
          ? (options.idleTimeoutMs ?? 65_000)
          : (options.helloTimeoutMs ?? 10_000);
        if (Date.now() - connection.lastSeenAt > budget)
          disconnect(connection, 4408, "idle timeout");
        else await current(connection);
      }),
    ).finally(() => {
      sweeping = false;
    });
  }, options.maintenanceIntervalMs ?? 1000);
  maintenance.unref();

  return {
    /** 仅接收账户模块已验证的身份；伙伴服务提交前还会重验调用方会话。 */
    async canUseHomeDevice(principal: CloudPrincipal, deviceId: string): Promise<boolean> {
      if (stopped || principal.region !== options.region || !text(deviceId) ||
          !Number.isFinite(principal.expiresAt) || principal.expiresAt <= Date.now()) return false;
      const key = deviceKey({ ...principal, deviceId });
      const peer = routes.get(key);
      if (!peer || !(await current(peer))) return false;
      // 异步鉴权期间可能重连、被移除或修改远控设置，只接受仍在用的这一代连接。
      return routes.get(key) === peer && peer.ws.readyState === WebSocket.OPEN &&
        !!peer.row && ["darwin", "linux", "win32"].includes(peer.row.hello.platform) &&
        peer.row.hello.remoteControlEnabled;
    },
    async handleHttp(
      request: IncomingMessage,
      response: ServerResponse,
    ): Promise<boolean> {
      const pathname = routePath(request);
      if (tasks && pathname === "/shared-task/join") {
        if (stopped || !tasks.store.ready()) { json(response, 503, { error: "SERVICE_UNAVAILABLE" }); return true; }
        if (!["GET", "HEAD"].includes(request.method ?? "")) { json(response, 405, { error: "METHOD_NOT_ALLOWED" }); return true; }
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": tasks.page.csp, "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" });
        response.end(request.method === "HEAD" ? undefined : tasks.page.html); return true;
      }
      if (sharing && pathname === "/provider-share/join") {
        if (stopped) {
          json(response, 503, { error: "SERVICE_UNAVAILABLE" });
          return true;
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
          json(response, 405, { error: "METHOD_NOT_ALLOWED" });
          return true;
        }
        response.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": sharing.page.csp,
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(request.method === "HEAD" ? undefined : sharing.page.html);
        return true;
      }
      if (pathname !== PREFIX && !pathname.startsWith(PREFIX + "/"))
        return false;
      if (stopped) {
        json(response, 503, { error: "SERVICE_UNAVAILABLE" });
        return true;
      }
      if (sharing && (pathname === PROVIDER_SHARE_PATH + "/x" || pathname.startsWith(PROVIDER_SHARE_PATH + "/x/"))) {
        json(response, 403, { error: { code: "PROVIDER_SHARE_CROSS_REGION_DISABLED", message: "PROVIDER_SHARE_CROSS_REGION_DISABLED" } });
        return true;
      }
      if (media && pathname.startsWith(BLOB_PATH_PREFIX)) {
        const scoped = new URL(request.url!, "http://localhost").searchParams.has(SHARED_MEDIA_QUERY);
        if (scoped && !tasks) { json(response, 403, { error: "FORBIDDEN" }); return true; }
        await (scoped ? tasks!.media : media).handleBlob(request, response);
        return true;
      }
      let principal: CloudPrincipal;
      let token: string;
      try {
        token = bearer(request);
        principal = await authenticate(token);
      } catch {
        json(response, 401, { error: "UNAUTHORIZED" });
        return true;
      }
      try {
        const delegationAction = providerDelegationAction(pathname);
        if (pathname === AUTOMATION_HOST || pathname === AUTOMATION_HOST + "/run") {
          const method = request.method ?? "";
          if (pathname === AUTOMATION_HOST ? method !== "GET" && method !== "PUT" : method !== "POST")
            throw Error("BAD_REQUEST");
          const query = new URL(request.url!, "http://localhost").searchParams;
          if (method === "GET" ? query.size !== 1 || !query.has("key") : query.size !== 0)
            throw Error("BAD_REQUEST");
          const generation = directory.get(principal)?.authorization?.generation;
          const input = method === "GET" ? { key: query.get("key") } : await readBody(request);
          const current = method === "GET" ? principal : await authenticate(token);
          if (deviceKey(current) !== deviceKey(principal) || current.sessionId !== principal.sessionId)
            throw Error("UNAUTHORIZED");
          if (generation !== directory.get(current)?.authorization?.generation)
            throw new RelayError("FORBIDDEN", "请求期间设备登记已变更");
          json(response, 200, automationHosts(current, method, input));
        } else if (tasks && (pathname === SHARED_TASK_PATH || pathname.startsWith(SHARED_TASK_PATH + "/"))) {
          const original = principal;
          const input = request.method === "POST" ? await readBody(request, { maxBytes: 16 * 1024 }) : undefined;
          principal = await authenticate(token);
          if (deviceKey(principal) !== deviceKey(original) || principal.sessionId !== original.sessionId) throw Error("UNAUTHORIZED");
          json(response, 200, tasks.execute(request.method ?? "GET", pathname, input, principal));
        } else if (delegations && delegationAction && request.method === "POST") {
          if (integratedDirect) sharing.assertReady();
          const original = principal;
          const input = await readBody(request);
          principal = await authenticate(token);
          if (
            deviceKey(principal) !== deviceKey(original) ||
            principal.sessionId !== original.sessionId
          )
            throw new Error("UNAUTHORIZED");
          if (integratedDirect) sharing.assertReady();
          json(
            response,
            200,
            delegations.execute(delegationAction, input, principal),
          );
        } else if (
          sharing && (pathname === PROVIDER_SHARE_PATH || pathname.startsWith(PROVIDER_SHARE_PATH + "/"))
        ) {
          const original = principal;
          const input = request.method === "POST"
            ? await readBody(request, { maxBytes: 16 * 1024 }) : undefined;
          const commit = await sharing.prepare(
            request.method ?? "GET", pathname, input, principal,
            device => {
              const peer = routes.get(deviceKey(device));
              return {
                online: !!peer && !peer.closed && peer.principal.expiresAt > Date.now(),
                capable: !!peer?.row?.hello.capabilities?.includes(PROVIDER_SHARE_RELAY_CAPABILITY),
              };
            },
          );
          principal = await authenticate(token);
          if (deviceKey(principal) !== deviceKey(original) || principal.sessionId !== original.sessionId)
            throw new Error("UNAUTHORIZED");
          json(response, 200, commit());
        } else if (
          media &&
          ((request.method === "POST" &&
            [PREFIX + "/media/presign-put", PREFIX + "/media/presign-get"].includes(pathname)) ||
            (request.method === "DELETE" && pathname === PREFIX + "/media"))
        ) {
          const input = await readBody(request);
          if (!record(input)) throw new Error("BAD_REQUEST");
          const scoped = input.sharedTaskId !== undefined || (typeof input.key === "string" && input.key.startsWith(SHARED_MEDIA_PREFIX));
          if (scoped && !tasks) { json(response, 501, { error: "NOT_SUPPORTED" }); return true; }
          const selected = scoped ? tasks!.media : media;
          if (pathname.endsWith("/presign-put")) {
            json(response, 200, await selected.presignPut(token, principal, input));
          } else if (pathname.endsWith("/presign-get")) {
            json(
              response,
              200,
              await selected.presignGet(token, principal, input.key),
            );
          } else {
            await selected.delete(token, principal, input.key);
            json(response, 200, { deleted: true });
          }
        } else if (
          pathname === PREFIX + "/push-token" &&
          ["PUT", "DELETE"].includes(request.method ?? "")
        ) {
          if (!push) {
            if (pushUnavailable) json(response, 503, { error: "SERVICE_UNAVAILABLE" });
            else json(response, 501, { error: "NOT_SUPPORTED" });
            return true;
          }
          const input = await readBody(request, { allowEmpty: request.method === "DELETE" });
          const current = await authenticate(token);
          if (
            deviceKey(current) !== deviceKey(principal) ||
            current.sessionId !== principal.sessionId
          ) throw new Error("UNAUTHORIZED");
          if (request.method === "PUT") await push.register(current, input);
          else await push.unregister(current, input);
          response.writeHead(204, { "Cache-Control": "no-store" });
          response.end();
        } else if (pathname === PREFIX + "/devices" && request.method === "GET") {
          // 读目录前确认在线路由；离线元数据仍保留，重启后不会伪报在线。
          await Promise.all(
            [...routes.values()]
              .filter(
                (peer) => ownerKey(peer.principal) === ownerKey(principal),
              )
              .map(current),
          );
          principal = await authenticate(token);
          const devices = directory.list(principal).map((saved) => {
            const peer = routes.get(deviceKey(saved));
            const row = peer?.row ?? saved;
            const presence = snapshot(row, !!peer);
            return {
              deviceId: row.deviceId,
              name: presence.deviceName,
              selfName: presence.selfName,
              deviceInfo: presence.deviceInfo,
              platform: presence.platform,
              appVersion: presence.appVersion,
              lastSeenAt: new Date(row.lastSeenAt).toISOString(),
              online: !!peer,
              busy: presence.busy,
              remoteControlEnabled: presence.remoteControlEnabled,
              isSelf: row.deviceId === principal.deviceId,
            };
          });
          json(response, 200, { devices });
        } else if (
          pathname.startsWith(PREFIX + "/devices/") &&
          request.method === "PATCH"
        ) {
          const deviceId = decodeURIComponent(
            pathname.slice((PREFIX + "/devices/").length),
          );
          const input = await readBody(request);
          if (
            !text(deviceId) ||
            !record(input) ||
            Object.keys(input).some((key) => key !== "name") ||
            (input.name !== null && !text(input.name, 256))
          ) {
            json(response, 400, { error: "BAD_REQUEST" });
            return true;
          }
          principal = await authenticate(token);
          const target = { ...principal, deviceId };
          if (removing.has(deviceKey(target))) {
            json(response, 409, { error: "DEVICE_REMOVING" });
            return true;
          }
          const peer = routes.get(deviceKey(target));
          const saved = peer?.row ?? directory.get(target);
          if (!saved) {
            json(response, 404, { error: "NOT_FOUND" });
            return true;
          }
          const row = {
            ...saved,
            manualName:
              typeof input.name === "string" ? input.name.trim() : null,
          };
          directory.save(row);
          if (peer) peer.row = row;
          broadcast(row, !!peer);
          json(response, 200, {
            deviceId,
            name: row.manualName ?? row.hello.deviceName,
            manualName: row.manualName,
          });
        } else if (
          pathname.startsWith(PREFIX + "/devices/") &&
          request.method === "DELETE" &&
          options.revokeDeviceSessions
        ) {
          const deviceId = decodeURIComponent(
            pathname.slice((PREFIX + "/devices/").length),
          );
          if (!text(deviceId)) {
            json(response, 400, { error: "BAD_REQUEST" });
            return true;
          }
          const target = { ...principal, deviceId };
          const key = deviceKey(target);
          if (removing.has(key)) {
            json(response, 409, { error: "DEVICE_REMOVING" });
            return true;
          }
          if (!directory.get(target)) {
            json(response, 404, { error: "NOT_FOUND" });
            return true;
          }
          removing.add(key);
          try {
            // 先持久化分享撤权，再提交账户撤销；磁盘失败不能留下可在重启后复活的分享。
            tasks?.store.removeDevice(principal, deviceId);
            tasks?.media.maintain();
            sharing?.store.revokeDevice({ ...principal, deviceId });
            await options.revokeDeviceSessions(principal, deviceId);
            delegations?.revokeDevice(principal, deviceId);
            // 撤销是不可回滚的账户事实；即使随后磁盘故障也不恢复旧会话或路由。
            const peer = routes.get(key);
            if (peer) disconnect(peer, 4410, "device removed");
            directory.remove(target);
            push?.revokeDevice(principal, deviceId);
            json(response, 200, { deviceId, deleted: true });
          } finally {
            removing.delete(key);
          }
        } else if (
          pathname === PREFIX + "/ice-servers" &&
          request.method === "GET"
        ) {
          if (options.turn === null) json(response, 503, { error: "SERVICE_UNAVAILABLE" });
          else json(response, 200, issueTurnCredentials(principal));
        } else {
          json(response, 501, { error: "NOT_SUPPORTED" });
        }
      } catch (error) {
        if (
          error instanceof SharedTaskError ||
          error instanceof RelayError ||
          error instanceof ProviderDelegationError || error instanceof ProviderShareError
        ) {
          json(response, error.status, {
            error: { code: error.code, message: error.code },
          });
          return true;
        }
        if (error instanceof PushError) {
          const status = {
            BAD_REQUEST: 400, RATE_LIMITED: 429, INTERNAL: 500, NOT_SUPPORTED: 501,
          }[error.code];
          json(response, status, { error: { code: error.code, message: error.code } });
          return true;
        }
        const invalid =
          error instanceof SyntaxError ||
          error instanceof URIError ||
          (error instanceof Error && ["BAD_REQUEST", "INVALID_PARAMS"].includes(error.message));
        const unauthorized =
          error instanceof Error && error.message === "UNAUTHORIZED";
        if (invalid) response.shouldKeepAlive = false;
        json(response, invalid ? 400 : unauthorized ? 401 : 500, {
          error: invalid
            ? "BAD_REQUEST"
            : unauthorized
              ? "UNAUTHORIZED"
              : "INTERNAL",
        });
      }
      return true;
    },
    async handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ): Promise<boolean> {
      if (routePath(request) !== PREFIX + "/ws") return false;
      // 预鉴权阶段也计入预算；慢认证不能无限占用握手资源。
      pendingUpgrades++;
      const reject = (status: number) => {
        if (!socket.destroyed)
          socket.end(
            `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
          );
      };
      try {
        if (
          stopped ||
          sockets.size + pendingUpgrades > (options.maxConnections ?? 1000)
        ) {
          reject(503);
          return true;
        }
        if (request.url !== PREFIX + "/ws") {
          reject(400);
          return true;
        }
        const token = bearer(request);
        const principal = await authenticate(token);
        if (stopped || socket.destroyed) {
          reject(503);
          return true;
        }
        if (removing.has(deviceKey(principal))) {
          reject(409);
          return true;
        }
        wss.handleUpgrade(request, socket, head, (ws) =>
          connected(ws, token, principal),
        );
      } catch {
        reject(401);
      } finally {
        pendingUpgrades--;
      }
      return true;
    },
    async close(): Promise<void> {
      if (stopped) return;
      stopped = true;
      clearInterval(maintenance);
      const connections = [...sockets];
      const pending = connections.flatMap((connection) => [
        connection.queue,
        connection.notifications,
      ]);
      // 在关闭磁盘资源前让设备收到重连信号；disconnect 已限制关闭握手时间。
      for (const connection of connections)
        disconnect(connection, 1012, "service restart");
      const socketsClosed = new Promise<void>((resolve) => wss.close(() => resolve()));
      delegations?.close();
      sharing?.close();
      await tasks?.close();
      await media?.close();
      await push?.close();
      await Promise.all(pending);
      await socketsClosed;
    },
  };
}
