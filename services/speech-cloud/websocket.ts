import { randomUUID } from "node:crypto";
import { WebSocket, type RawData } from "ws";
import { asrProfiles, type SpeechConfig } from "./config.ts";
import { keepAlive } from "./upstream/keepAlive.ts";
import type { SpeechOutcome } from "./admission.ts";
import type { SpeechSessions, VoiceSession } from "./sessions.ts";

/** 原始帧透明转发；只添加服务端配置的认证，不使用客户端请求头选路。 */
export function proxyAsr(
  client: WebSocket,
  session: VoiceSession,
  store: SpeechSessions,
  config: SpeechConfig,
) {
  const route = config.asr[session.provider]!;
  const limits = config.limits;
  const lease = session.asrLease!;
  const upstream = new WebSocket(route.url, {
    headers: {
      ...(session.provider === "litellm-gpt-realtime-whisper"
        ? { "x-litellm-model": asrProfiles[session.provider].model }
        : {}),
      ...route.headers,
      "x-olume-speech-operation-id": lease.operationId,
      ...(session.provider === "litellm-volcengine-sauc-asr"
        ? {
            "x-api-connect-id": randomUUID(),
            "x-api-resource-id": asrProfiles[session.provider].resourceId,
          }
        : {}),
    },
    followRedirects: false,
    handshakeTimeout: limits.gatewayTimeoutMs,
    maxPayload: limits.maxFrameBytes,
    perMessageDeflate: false,
  });
  let closed = false;
  let queuedBytes = 0;
  let checking = false;
  let clientFrames = 0;
  let upstreamFrames = 0;
  const queue: Array<{ data: RawData; binary: boolean }> = [];
  let stopClientHeartbeat = () => {};
  let stopUpstreamHeartbeat = () => {};
  function finish(code = 1011, outcome: SpeechOutcome = "failed") {
    if (closed) return;
    closed = true;
    clearInterval(authTimer);
    clearTimeout(expiryTimer);
    stopClientHeartbeat();
    stopUpstreamHeartbeat();
    store.admission.finish(lease, outcome);
    session.cancel.delete(cancel);
    queue.length = 0;
    if (upstream.readyState !== WebSocket.CLOSED) upstream.terminate();
    if (client.readyState === WebSocket.OPEN) {
      client.close(code, code === 1000 ? "" : "SPEECH_STREAM_CLOSED");
      const timeout = setTimeout(() => client.terminate(), 1000);
      timeout.unref();
      client.once("close", () => clearTimeout(timeout));
    } else if (client.readyState !== WebSocket.CLOSED) client.terminate();
  }
  const expiryTimer = setTimeout(
    () => finish(1008, "expired"),
    Math.max(0, lease.expiresAt - store.now()),
  );
  expiryTimer.unref();
  const cancel = () => finish(1008, "cancelled");
  const authTimer = setInterval(() => {
    if (checking || closed) return;
    checking = true;
    void store
      .authorize(session)
      .then(() => store.admission.check(lease))
      .catch(cancel)
      .finally(() => {
        checking = false;
      });
  }, limits.authCheckMs);
  authTimer.unref();
  session.cancel.add(cancel);
  stopClientHeartbeat = keepAlive(client, () => finish());
  function send(target: WebSocket, data: RawData, binary: boolean) {
    if (closed) return;
    if (
      target.readyState !== WebSocket.OPEN ||
      target.bufferedAmount + byteLength(data) > limits.maxBufferedBytes
    ) {
      finish(1013);
      return;
    }
    target.send(data, { binary }, (error) => {
      if (error) finish();
    });
  }
  client.on("message", (data, binary) => {
    if (++clientFrames > 250000) {
      finish(1008);
      return;
    }
    lease.receivedBytes += byteLength(data);
    if (lease.receivedBytes > limits.maxAudioBytes) {
      finish(1008);
      return;
    }
    if (upstream.readyState === WebSocket.CONNECTING) {
      queuedBytes += byteLength(data);
      if (queuedBytes > limits.maxBufferedBytes || queue.length >= 1024) {
        finish(1013);
        return;
      }
      queue.push({ data, binary });
    } else send(upstream, data, binary);
  });
  upstream.on("open", () => {
    if (closed) {
      upstream.terminate();
      return;
    }
    stopUpstreamHeartbeat = keepAlive(upstream, () => finish());
    for (const frame of queue) send(upstream, frame.data, frame.binary);
    queue.length = 0;
    queuedBytes = 0;
  });
  upstream.on("message", (data, binary) => {
    if (++upstreamFrames > 250000) {
      finish(1008);
      return;
    }
    lease.sentBytes += byteLength(data);
    if (lease.sentBytes > limits.maxAudioBytes) {
      finish(1008);
      return;
    }
    send(client, data, binary);
  });
  upstream.on("unexpected-response", (_request, response) => {
    response.resume();
    finish();
  });
  upstream.on("error", () => finish());
  client.on("error", () => finish());
  upstream.on("close", (code) =>
    finish(code === 1000 ? 1000 : 1011, code === 1000 ? "completed" : "failed"),
  );
  client.on("close", () => finish(1000, "cancelled"));
}
function byteLength(data: RawData): number {
  return Array.isArray(data)
    ? data.reduce((size, part) => size + part.length, 0)
    : data.byteLength;
}
