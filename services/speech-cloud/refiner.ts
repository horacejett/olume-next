import { createHash, randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type SpeechConfig,
  isRecord,
  requireSpeech,
  SpeechError,
} from "./config.ts";
import type { SpeechSessions, VoiceSession } from "./sessions.ts";
import type { SpeechLease, SpeechOutcome } from "./admission.ts";
import { validateMessages } from "./http.ts";

export async function proxyRefiner(
  request: IncomingMessage,
  response: ServerResponse,
  body: Record<string, unknown>,
  session: VoiceSession,
  token: string,
  store: SpeechSessions,
  config: SpeechConfig,
) {
  const route = config.refiner;
  requireSpeech(route && session.refiner, 503, "REFINER_UNAVAILABLE");
  validateMessages(body.messages);
  requireSpeech(
    body.stream === true &&
      isRecord(body.response_format) &&
      body.response_format.type === "json_object",
  );
  requireSpeech(
    body.prompt_cache_key === undefined ||
      (typeof body.prompt_cache_key === "string" &&
        body.prompt_cache_key.length <= 256),
  );
  requireSpeech(
    !session.refining && session.refines < config.limits.maxRefinesPerSession,
    429,
    "RATE_LIMITED",
  );
  session.refining = true;
  session.refines++;
  const controller = new AbortController();
  const abort = () => controller.abort(new SpeechError(499, "CANCELLED"));
  let checking = false;
  let lease: SpeechLease | undefined;
  let outcome: SpeechOutcome = "failed";
  let leaseTimeout: ReturnType<typeof setTimeout> | undefined;
  const onResponseClose = () => {
    if (!response.writableFinished) abort();
  };
  const timer = setTimeout(
    () => controller.abort(new SpeechError(504, "UPSTREAM_TIMEOUT")),
    config.limits.gatewayTimeoutMs,
  );
  const authTimer = setInterval(() => {
    if (checking) return;
    checking = true;
    void store
      .authorize(session, token)
      .then(() =>
        lease ? store.admission.check(lease, controller.signal) : undefined,
      )
      .catch((error) => controller.abort(error))
      .finally(() => {
        checking = false;
      });
  }, config.limits.authCheckMs);
  session.cancel.add(abort);
  response.once("close", onResponseClose);
  request.once("aborted", abort);
  try {
    const requestBody = JSON.stringify({
      model: route.model,
      messages: body.messages,
      response_format: { type: "json_object" },
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 1024,
      ...(body.prompt_cache_key
        ? {
            prompt_cache_key: createHash("sha256")
              .update(
                `${session.principal.region}:${session.principal.ownerId}:${body.prompt_cache_key}`,
              )
              .digest("hex"),
          }
        : {}),
    });
    const requestBytes = Buffer.byteLength(requestBody);
    requireSpeech(requestBytes <= 128 * 1024, 413, "INVALID_PARAMS");
    lease = await store.admission.reserve(
      {
        operationId: randomUUID(),
        voiceSessionId: session.id,
        principal: session.principal,
        operation: "refine",
        provider: "auto",
        model: route.model,
        expiresAt: Math.min(
          session.expiresAt,
          store.now() + config.limits.gatewayTimeoutMs,
        ),
        maxRequestBytes: 128 * 1024,
        maxResponseBytes: config.limits.maxRefinerBytes,
        maxOutputTokens: 1024,
      },
      controller.signal,
    );
    leaseTimeout = setTimeout(
      () => controller.abort(new SpeechError(429, "RATE_LIMITED")),
      Math.max(0, lease.expiresAt - store.now()),
    );
    await store.admission.check(lease, controller.signal);
    await store.authorize(session, token);
    lease.receivedBytes = requestBytes;
    const upstream = await fetch(route.url, {
      method: "POST",
      headers: {
        ...route.headers,
        "Content-Type": "application/json",
        "x-olume-speech-operation-id": lease.operationId,
      },
      redirect: "error",
      signal: controller.signal,
      body: requestBody,
    });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      throw new SpeechError(
        upstream.status === 429 ? 429 : 502,
        upstream.status === 429 ? "RATE_LIMITED" : "UPSTREAM_UNAVAILABLE",
      );
    }
    await store.authorize(session, token);
    const type = upstream.headers.get("content-type")?.split(";")[0];
    if (type !== "text/event-stream" && type !== "application/json") {
      await upstream.body.cancel();
      throw new SpeechError(502, "UPSTREAM_PROTOCOL_ERROR");
    }
    requireSpeech(!controller.signal.aborted, 504, "UPSTREAM_TIMEOUT");
    response.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    let size = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (lease) lease.sentBytes += chunk.length;
        callback(
          size > config.limits.maxRefinerBytes
            ? new SpeechError(502, "UPSTREAM_RESPONSE_TOO_LARGE")
            : null,
          chunk,
        );
      },
    });
    await pipeline(
      Readable.from(
        (async function* () {
          const reader = upstream.body!.getReader();
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) return;
              yield part.value;
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
        })(),
      ),
      bounded,
      response,
      {
        signal: controller.signal,
      },
    );
    outcome = "completed";
  } catch (error) {
    if (controller.signal.aborted)
      outcome =
        controller.signal.reason instanceof SpeechError &&
        controller.signal.reason.code === "RATE_LIMITED"
          ? "expired"
          : "cancelled";
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    controller.abort();
    if (lease) store.admission.finish(lease, outcome);
    clearTimeout(timer);
    if (leaseTimeout) clearTimeout(leaseTimeout);
    clearInterval(authTimer);
    session.cancel.delete(abort);
    response.off("close", onResponseClose);
    request.off("aborted", abort);
    session.refining = false;
  }
}
