import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import {
  type SpeechOptions,
  SpeechError,
  requireSpeech,
  validateSpeechConfig,
} from "./config.ts";
import { bearer, fail, json, readBody } from "./http.ts";
import { SpeechSessions } from "./sessions.ts";
import { proxyAsr } from "./websocket.ts";
import { proxyRefiner } from "./refiner.ts";
export type { SpeechConfig, SpeechLimits, SpeechOptions } from "./config.ts";

/** 宿主显式挂载 HTTP/upgrade；默认关闭，不读取环境或自动公开 capabilities。 */
export function createSpeechCloud(options: SpeechOptions) {
  const config = validateSpeechConfig(options.config);
  const store = config
    ? new SpeechSessions(
        config,
        options.authenticate,
        options.now ?? Date.now,
        options.authorize,
      )
    : undefined;
  const websocket = new WebSocketServer({
    noServer: true,
    maxPayload: config?.limits.maxFrameBytes ?? 65536,
    perMessageDeflate: false,
  });
  const requests = new Set<IncomingMessage>();
  const upgrades = new Set<Duplex>();
  const pending = new Set<Promise<unknown>>();
  let closing = false;
  let closePromise: Promise<void> | undefined;
  const sweep = setInterval(() => store?.sweep(), 1000);
  sweep.unref();
  function track<T>(promise: Promise<T>) {
    pending.add(promise);
    void promise.finally(() => pending.delete(promise)).catch(() => {});
    return promise;
  }
  async function route(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ) {
    requests.add(request);
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort(new SpeechError(499, "CANCELLED"));
    const onClose = () => {
      if (!response.writableFinished) cancel();
    };
    request.once("aborted", cancel);
    response.once("close", onClose);
    if (request.aborted || response.destroyed) cancel();
    try {
      requireSpeech(!closing && config && store, 503, "SERVICE_UNAVAILABLE");
      requireSpeech(request.method === "POST", 405, "METHOD_NOT_ALLOWED");
      requireSpeech(
        !request.headers["content-encoding"] &&
          request.headers["content-type"]?.split(";")[0] === "application/json",
      );
      if (url.pathname === "/api/voice/sessions") {
        requireSpeech(!url.search);
        const token = bearer(request);
        // 先验证再读正文；分配时再次验证，避免慢上传越过撤销窗口。
        await store.identity(token, lifetime.signal);
        const body = await readBody(request, 4096);
        requireSpeech(
          !closing && !response.destroyed,
          503,
          "SERVICE_UNAVAILABLE",
        );
        const allocated = await store.allocate(body, token, lifetime.signal);
        if (closing || response.destroyed) {
          store.remove(store.get(allocated.sessionId));
          return;
        }
        json(response, 200, allocated);
        return;
      }
      const match =
        /^\/api\/voice\/sessions\/([a-f0-9-]{36})\/(refine|refine-warmup)$/.exec(
          url.pathname,
        );
      requireSpeech(match, 404, "NOT_FOUND");
      const token = bearer(request);
      await store.identity(token, lifetime.signal);
      const session = store.get(match[1]);
      await store.authorize(session, token, lifetime.signal);
      if (match[2] === "refine-warmup")
        throw new SpeechError(503, "REFINER_WARMUP_UNAVAILABLE");
      requireSpeech(
        url.searchParams.size === 1 &&
          url.searchParams.get("provider") === "auto",
      );
      const body = await readBody(request);
      await store.authorize(session, token, lifetime.signal);
      requireSpeech(
        !closing && !response.destroyed,
        503,
        "SERVICE_UNAVAILABLE",
      );
      await proxyRefiner(
        request,
        response,
        body,
        session,
        token,
        store,
        config,
      );
    } catch (error) {
      fail(response, error);
    } finally {
      request.off("aborted", cancel);
      response.off("close", onClose);
      cancel();
      requests.delete(request);
    }
  }
  async function upgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    url: URL,
  ) {
    upgrades.add(socket);
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort(new SpeechError(499, "CANCELLED"));
    socket.once("close", cancel);
    if (socket.destroyed) cancel();
    try {
      requireSpeech(!closing && config && store, 503, "SERVICE_UNAVAILABLE");
      const match = /^\/api\/voice\/sessions\/([a-f0-9-]{36})\/asr$/.exec(
        url.pathname,
      );
      requireSpeech(
        request.method === "GET" && match && !url.search,
        404,
        "NOT_FOUND",
      );
      const session = await store.claim(
        match[1],
        bearer(request),
        lifetime.signal,
      );
      requireSpeech(!closing && !socket.destroyed, 503, "SERVICE_UNAVAILABLE");
      websocket.handleUpgrade(request, socket, head, (client) => {
        try {
          proxyAsr(client, session, store, config);
        } catch {
          client.terminate();
        }
      });
    } catch (error) {
      const status = error instanceof SpeechError ? error.status : 503;
      if (!socket.destroyed)
        socket.end(
          `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
    } finally {
      socket.off("close", cancel);
      cancel();
      upgrades.delete(socket);
    }
  }
  return {
    enabled: !!config,
    handleHttp(
      request: IncomingMessage,
      response: ServerResponse,
      url = new URL(request.url ?? "/", "http://local.invalid"),
    ): Promise<boolean> {
      if (!url.pathname.startsWith("/api/voice/"))
        return Promise.resolve(false);
      return track(route(request, response, url).then(() => true));
    },
    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
      url = new URL(request.url ?? "/", "http://local.invalid"),
    ): boolean {
      if (!url.pathname.startsWith("/api/voice/")) return false;
      void track(upgrade(request, socket, head, url));
      return true;
    },
    close(): Promise<void> {
      if (closePromise) return closePromise;
      closing = true;
      clearInterval(sweep);
      for (const request of requests) request.destroy();
      for (const socket of upgrades) socket.destroy();
      store?.close();
      for (const client of websocket.clients) client.terminate();
      closePromise = (async () => {
        await Promise.allSettled([...pending]);
        store?.close();
        await new Promise<void>((resolve) => websocket.close(() => resolve()));
      })();
      return closePromise;
    },
  };
}
