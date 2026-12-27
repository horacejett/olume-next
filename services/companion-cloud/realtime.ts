import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { BOT_CLOUD_WEB_SOCKET_PATH } from "../bot-worker-routing.ts";
import { keepAlive } from "../speech-cloud/upstream/keepAlive.ts";
import type { CompanionCloudOptions } from "./index.ts";
import type { ReadAccountAuthorization } from "./invitationAccount.ts";
import type { Change } from "./state.ts";
import type { ReadReceipt } from "./messageReaders.ts";
import type { createModel } from "./model.ts";
import { createWorkReadBudget, type WorkSubscription } from "./workNotifications.ts";
import { CloudError, object, requireValue, text } from "./store.ts";

const HEARTBEAT_SECONDS = 20;
const RESTART_CLOSE_TIMEOUT_MS = 250;
const WORK_READ_TIMEOUT_MS = 500;
const MAX_NOTIFIED_EXECUTIONS = 512;
interface WorkHint {
  botId: string;
  conversationId: string;
}

export interface RealtimeLimits {
  connections: number;
  ownerConnections: number;
  pendingFrames: number;
  pendingBytes: number;
  authTimeoutMs: number;
  authRequests: number;
}
const defaults: RealtimeLimits = {
  connections: 128,
  ownerConnections: 8,
  pendingFrames: 32,
  pendingBytes: 64 * 1024,
  authTimeoutMs: 10_000,
  authRequests: 256,
};

export function sameIdentity(a: CloudPrincipal, b: CloudPrincipal) {
  return (
    a.ownerId === b.ownerId &&
    a.region === b.region &&
    a.deviceId === b.deviceId &&
    a.sessionId === b.sessionId
  );
}

// 只停止等待，实际请求结束前仍占用并发预算。
async function withDeadline<T>(request: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new CloudError(503, "AUTH_TIMEOUT")), timeoutMs);
  });
  try {
    return await Promise.race([request, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function createRealtime(options: {
  model: ReturnType<typeof createModel>;
  authenticate(token: string): Promise<CloudPrincipal>;
  errorBody(error: unknown): unknown;
  limits?: Partial<RealtimeLimits>;
  work?: {
    read: ReadAccountAuthorization;
    authorize?: CompanionCloudOptions["withAccountAuthorizations"];
  };
}) {
  const limits = { ...defaults, ...options.limits };
  for (const value of Object.values(limits))
    requireValue(Number.isSafeInteger(value) && value > 0);
  const server = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    perMessageDeflate: false,
  });
  const owners = new Map<string, number>();
  let closed = false;
  let authRequests = 0;
  const acquireWorkRead = createWorkReadBudget();

  async function authenticate(token: string) {
    requireValue(
      !closed && authRequests < limits.authRequests,
      503,
      "AUTH_BUSY",
    );
    authRequests++;
    // 断连不能释放尚未结束的认证预算，防止慢认证与反复重连累积无限 Promise。
    const request = Promise.resolve()
      .then(() => options.authenticate(token))
      .finally(() => {
        authRequests--;
      });
    return withDeadline(request, limits.authTimeoutMs);
  }

  function attach(ws: WebSocket) {
    let active = true;
    let stopHeartbeat: (() => void) | undefined;
    let token: string | undefined;
    let principal: CloudPrincipal | undefined;
    let ownerKey: string | undefined;
    let pending = Promise.resolve();
    let pendingFrames = 0;
    let pendingBytes = 0;
    let flushScheduled = false;
    let workChanged = false;
    let subscribing: string | undefined;
    const subscription: WorkSubscription = {
      deadlines: new Map(),
      notified: new Map(),
    };
    const scopes = new Map<string, string>();
    const receipts = new Map<string, ReadReceipt>();
    let selfId: string | undefined;
    const isOpen = () => active && !closed && ws.readyState === WebSocket.OPEN;

    function send(value: unknown, optional = false) {
      if (!isOpen()) return false;
      const payload = JSON.stringify(value);
      if (Buffer.byteLength(payload) + ws.bufferedAmount > 1024 * 1024) {
        if (!optional) ws.terminate();
        return false;
      }
      ws.send(payload);
      return true;
    }
    async function check() {
      requireValue(isOpen() && token && principal, 401, "UNAUTHENTICATED");
      const fresh = await authenticate(token);
      // 认证可能等待外部服务；关闭或超时期间完成的认证不能重新激活连接。
      requireValue(
        isOpen() && sameIdentity(principal, fresh),
        401,
        "UNAUTHENTICATED",
      );
      return fresh;
    }
    async function sendWork(
      identity: CloudPrincipal,
      changes: Change[],
      deliver: (hints?: WorkHint[]) => boolean,
    ) {
      const { work } = options;
      const credential = token;
      if (!work || !ownerKey || !credential) return deliver();
      const targets = options.model.notificationTargets(identity, changes, subscription);
      if (!targets) return deliver();
      const release = acquireWorkRead(ownerKey);
      if (!release) return deliver();

      // 在授权快照有效的同步回调中复查并投递。超时后忽略迟到的结果。
      let waiting = true;
      const confirm = () => {
        if (!waiting || !isOpen()) return;
        requireValue(work.read(identity)?.active === true, 401, "UNAUTHENTICATED");
        const current = options.model.currentWork(identity, targets);
        waiting = false;
        if (!deliver(current.map(({ botId, conversationId }) => ({ botId, conversationId })))) return;
        const { notified } = subscription;
        for (const { id, botId } of current) {
          notified.set(id, botId);
          if (notified.size > MAX_NOTIFIED_EXECUTIONS) notified.delete(notified.keys().next().value!);
        }
      };
      const request = Promise.resolve()
        .then(() => work.authorize
          ? work.authorize(credential, identity, [...targets.keys], confirm)
          : confirm())
        .finally(release);
      try {
        await withDeadline(request, Math.min(WORK_READ_TIMEOUT_MS, limits.authTimeoutMs));
      } catch (error) {
        if (!(error instanceof CloudError && error.status === 503)) throw error;
        if (!waiting) return;
        waiting = false;
        await check();
        deliver();
      }
    }
    async function sendScope(scope: string, after: string, identity: CloudPrincipal, initial: boolean) {
      try {
        // v206 即使不协商工作提示，也会用本人游标重连，收到 CURSOR_AHEAD 后从零重订。
        const actorScope = scope.startsWith("actor:");
        const batch = options.model.changes({ principal: identity }, scope, after, actorScope);
        const notifyWork = actorScope && options.work;
        const ordinary = initial || batch.changes.length > 0;
        if (!ordinary && !notifyWork) return;
        const deliver = (hints?: WorkHint[]) => {
          // 纯提示沿用这条连接已投递的游标。缓冲不足时省略提示，保留普通事件。
          const cursor = ordinary ? batch.cursor : after;
          const frame = { type: "changes", scope, cursor, changes: batch.changes };
          let hinted = false;
          if (hints?.length) {
            const hint = { type: "work.available", entityId: scope.slice(6), data: { work: hints } };
            hinted = send({ ...frame, changes: [...batch.changes, hint] }, true);
          }
          if (ordinary && (hinted || send(frame))) scopes.set(scope, cursor);
          return hinted;
        };
        if (!notifyWork) return deliver();
        const changes = initial || workChanged ? batch.changes : [];
        workChanged = false;
        // 历史事件按请求重放，已发送过的增量不再触发工作查询。
        const last = scopes.get(scope);
        const unseen = last ? changes.filter(c => Number(c.seq) > Number(last)) : changes;
        await sendWork(identity, unseen, deliver);
      } catch (error) {
        if (error instanceof CloudError && error.status === 401) throw error;
        if (!initial && !(error instanceof CloudError && error.code === "RESET_REQUIRED")) throw error;
        send({
          type: "scope_error",
          scope,
          ...object(options.errorBody(error)),
        });
        if (scopes.delete(scope) && scope.startsWith("actor:")) {
          subscription.recovery = undefined;
          subscription.deadlines.clear();
        }
      }
    }
    async function flush() {
      // 本轮等待授权期间若又有写入，只追加一次刷新。
      flushScheduled = false;
      try {
        const identity = await check();
        // 临时回执不占用变更游标。拥塞丢弃后由下一份群快照校准。
        for (const receipt of receipts.values()) {
          const frame = options.model.receiptFrame(identity, receipt);
          if (frame && scopes.has(frame.scope)) send(frame, true);
        }
        receipts.clear();
        // 本人订阅可能等待授权桥，先同步完成其他订阅的读取。
        const actorScope = [...scopes.keys()].find(scope => scope.startsWith("actor:"));
        for (const [scope, after] of scopes)
          if (scope !== actorScope) await sendScope(scope, after, identity, false);
        if (actorScope) await sendScope(actorScope, scopes.get(actorScope)!, identity, false);
      } catch {
        ws.terminate();
      }
    }
    async function receive(data: RawData) {
      if (!isOpen()) return;
      const value = object(JSON.parse(data.toString()));
      if (!principal) {
        requireValue(value.type === "auth");
        const candidateToken = text(value.token, 16300);
        const candidate = await authenticate(candidateToken);
        requireValue(isOpen(), 401, "UNAUTHENTICATED");
        const key = JSON.stringify([candidate.region, candidate.ownerId]);
        const count = owners.get(key) ?? 0;
        requireValue(
          count < limits.ownerConnections,
          429,
          "TOO_MANY_CONNECTIONS",
        );
        owners.set(key, count + 1);
        ownerKey = key;
        token = candidateToken;
        principal = candidate;
        const me = options.model.request(
          { principal },
          "/me",
          "GET",
          undefined,
          new URLSearchParams(),
        ) as { actor: { id: string } };
        selfId = me.actor.id;
        clearTimeout(deadline);
        // v0.1.206 以 ready 的间隔计算静默上限。旧端也会自动回应原生 ping。
        if (send({ type: "ready", actorId: me.actor.id, heartbeatSeconds: HEARTBEAT_SECONDS }))
          stopHeartbeat = keepAlive(ws, () => ws.terminate(), HEARTBEAT_SECONDS * 1000);
        return;
      }
      const identity = await check();
      requireValue(value.type === "subscribe" || value.type === "ack");
      const scope = text(value.scope);
      const cursor = text(
        value.type === "subscribe" ? value.after : value.cursor,
        16,
      );
      requireValue(/^\d+$/.test(cursor));
      if (value.type === "subscribe") {
        requireValue(
          scopes.has(scope) || scopes.size < 100,
          429,
          "TOO_MANY_SCOPES",
        );
        subscribing = scope;
        try {
          await sendScope(scope, cursor, identity, true);
        } finally {
          subscribing = undefined;
        }
      } else {
        requireValue(
          scopes.has(scope) && BigInt(cursor) <= BigInt(scopes.get(scope)!),
          400,
          "INVALID_CURSOR",
        );
      }
    }

    function scheduleFlush() {
      if (flushScheduled || !principal || !isOpen()) return;
      flushScheduled = true;
      // 与 subscribe、ack 共用每条连接的串行队列，慢授权不能让旧批次覆盖新游标。
      pending = pending.then(flush);
    }
    const unlisten = options.model.listen((events) => {
      const receipt = selfId && events.receipts?.get(selfId);
      if (receipt && scopes.has("actor:" + selfId)) {
        const key = JSON.stringify([receipt.conversationId, receipt.threadRootId, receipt.actorId]);
        receipts.set(key, receipt);
        if (receipts.size > limits.pendingFrames) receipts.delete(receipts.keys().next().value!);
        scheduleFlush();
      }
      for (const scope of events.scopes) {
        if (!scopes.has(scope) && subscribing !== scope) continue;
        if (events.workChanged) workChanged = true;
        scheduleFlush();
        break;
      }
    });
    const deadline = setTimeout(() => {
      if (!principal) ws.terminate();
    }, limits.authTimeoutMs);
    // 每秒检查撤销；每次读取、订阅、ack 和推送还会重新验证。
    const timer = setInterval(scheduleFlush, 1000);
    timer.unref();
    ws.on("message", (data, binary) => {
      const bytes = Array.isArray(data)
        ? data.reduce((sum, chunk) => sum + chunk.length, 0)
        : data.byteLength;
      if (
        binary ||
        ++pendingFrames > limits.pendingFrames ||
        (pendingBytes += bytes) > limits.pendingBytes
      ) {
        ws.terminate();
        return;
      }
      pending = pending
        .then(() => receive(data))
        .catch((error) => {
          send({ type: "error", ...object(options.errorBody(error)) });
          ws.terminate();
        })
        .finally(() => {
          pendingFrames--;
          pendingBytes -= bytes;
        });
    });
    ws.on("close", () => {
      active = false;
      clearTimeout(deadline);
      clearInterval(timer);
      stopHeartbeat?.();
      unlisten();
      token = undefined;
      scopes.clear();
      if (ownerKey) {
        const remaining = (owners.get(ownerKey) ?? 1) - 1;
        if (remaining) owners.set(ownerKey, remaining);
        else owners.delete(ownerKey);
      }
    });
    ws.on("error", () => ws.terminate());
  }

  return {
    async handleUpgrade(
      req: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ): Promise<boolean> {
      if (new URL(req.url ?? "/", "http://localhost").pathname !== BOT_CLOUD_WEB_SOCKET_PATH)
        return false;
      // server.clients 包含未鉴权连接，避免认证窗口绕过总连接预算。
      if (closed || server.clients.size >= limits.connections) {
        socket.end(
          "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return true;
      }
      server.handleUpgrade(req, socket, head, attach);
      return true;
    },
    async close() {
      closed = true;
      for (const client of server.clients) client.close(1012, "service restart");
      const deadline = setTimeout(() => {
        for (const client of server.clients) client.terminate();
      }, RESTART_CLOSE_TIMEOUT_MS);
      deadline.unref();
      try {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      } finally {
        clearTimeout(deadline);
      }
    },
  };
}
