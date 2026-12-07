import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { BOT_CLOUD_WEB_SOCKET_PATH } from "../bot-worker-routing.ts";
import type { createModel } from "./model.ts";
import { CloudError, object, requireValue, text } from "./store.ts";

const RESTART_CLOSE_TIMEOUT_MS = 250;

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

export function createRealtime(options: {
  model: ReturnType<typeof createModel>;
  authenticate(token: string): Promise<CloudPrincipal>;
  errorBody(error: unknown): unknown;
  limits?: Partial<RealtimeLimits>;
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("认证超时")),
        limits.authTimeoutMs,
      );
    });
    try {
      return await Promise.race([request, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  function attach(ws: WebSocket) {
    let active = true;
    let token: string | undefined;
    let principal: CloudPrincipal | undefined;
    let ownerKey: string | undefined;
    let pending = Promise.resolve();
    let pendingFrames = 0;
    let pendingBytes = 0;
    let flushing = false;
    const scopes = new Map<string, string>();
    const isOpen = () => active && !closed && ws.readyState === WebSocket.OPEN;

    function send(value: unknown) {
      if (!isOpen()) return;
      const payload = JSON.stringify(value);
      if (ws.bufferedAmount + Buffer.byteLength(payload) > 1024 * 1024) {
        ws.terminate();
        return;
      }
      ws.send(payload);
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
    function sendScope(scope: string, after: string, identity: CloudPrincipal, initial: boolean) {
      try {
        const batch = options.model.changes(
          { principal: identity },
          scope,
          after,
        );
        if (initial || batch.changes.length) {
          send({ type: "changes", scope, ...batch });
          scopes.set(scope, batch.cursor);
        }
      } catch (error) {
        if (!initial && !(error instanceof CloudError && error.code === "RESET_REQUIRED")) throw error;
        send({
          type: "scope_error",
          scope,
          ...object(options.errorBody(error)),
        });
        scopes.delete(scope);
      }
    }
    async function flush() {
      if (flushing || !principal || !isOpen()) return;
      flushing = true;
      try {
        const identity = await check();
        for (const [scope, after] of scopes) sendScope(scope, after, identity, false);
      } catch {
        ws.terminate();
      } finally {
        flushing = false;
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
        clearTimeout(deadline);
        send({ type: "ready", actorId: me.actor.id });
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
        sendScope(scope, cursor, identity, true);
      } else {
        requireValue(
          scopes.has(scope) && BigInt(cursor) <= BigInt(scopes.get(scope)!),
          400,
          "INVALID_CURSOR",
        );
      }
    }

    const unlisten = options.model.listen(() => {
      void flush();
    });
    const deadline = setTimeout(() => {
      if (!principal) ws.terminate();
    }, limits.authTimeoutMs);
    // 每秒检查撤销；每次读取、订阅、ack 和推送还会重新验证。
    const timer = setInterval(() => {
      void flush();
    }, 1000);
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
