import { randomUUID } from "node:crypto";
import { WebSocket, type RawData } from "ws";
import { asrProfiles, SpeechError, type SpeechConfig } from "./config.ts";
import { keepAlive } from "./upstream/keepAlive.ts";
import type { SpeechSessions, VoiceSession } from "./sessions.ts";

const CLOSE_HANDSHAKE_TIMEOUT_MS = 1_000;

function closeSocket(socket: WebSocket, code?: number, reason?: string) {
  if (socket.readyState === WebSocket.CLOSED) return;
  if (code === undefined || socket.readyState !== WebSocket.OPEN) {
    socket.terminate();
    return;
  }
  const clearDeadline = () => {
    clearTimeout(timer);
    socket.off("close", clearDeadline);
  };
  const forceClose = () => {
    clearDeadline();
    socket.terminate();
  };
  const timer = setTimeout(forceClose, CLOSE_HANDSHAKE_TIMEOUT_MS);
  timer.unref();
  socket.once("close", clearDeadline);
  try {
    socket.close(code, reason);
  } catch {
    forceClose();
  }
}

/** 原始帧透明转发；只添加服务端配置的认证，不使用客户端请求头选路。 */
export function proxyAsr(
  client: WebSocket,
  session: VoiceSession,
  store: SpeechSessions,
  config: SpeechConfig,
) {
  const route = config.asr[session.provider]!;
  const limits = config.limits;
  const upstream = new WebSocket(route.url, {
    headers: {
      ...(session.provider === "litellm-gpt-realtime-whisper"
        ? { "x-litellm-model": asrProfiles[session.provider].model }
        : {}),
      ...route.headers,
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
  let receivedBytes = 0;
  let sentBytes = 0;
  let checking = false;
  let clientFrames = 0;
  let upstreamFrames = 0;
  const lifetime = new AbortController();
  let stopClientHeartbeat = () => {};
  let stopUpstreamHeartbeat = () => {};
  const queue: Array<{ data: RawData; binary: boolean }> = [];
  function finish(code = 1011) {
    if (closed) return;
    closed = true;
    clearInterval(authTimer);
    lifetime.abort(new SpeechError(499, "CANCELLED"));
    stopClientHeartbeat();
    stopUpstreamHeartbeat();
    session.cancel.delete(cancel);
    queue.length = 0;
    closeSocket(upstream, code === 1000 ? 1000 : undefined);
    closeSocket(client, code, code === 1000 ? "" : "SPEECH_STREAM_CLOSED");
  }
  const cancel = () => finish(1008);
  const authTimer = setInterval(() => {
    if (checking || closed) return;
    checking = true;
    void store
      .authorize(session, undefined, lifetime.signal)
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
    if (closed) return;
    if (++clientFrames > 250000) {
      finish(1008);
      return;
    }
    receivedBytes += byteLength(data);
    if (receivedBytes > limits.maxAudioBytes) {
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
    if (closed) return;
    if (++upstreamFrames > 250000) {
      finish(1008);
      return;
    }
    sentBytes += byteLength(data);
    if (sentBytes > limits.maxAudioBytes) {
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
  upstream.on("close", (code) => finish(code === 1000 ? 1000 : 1011));
  // 桌面和移动端的 close() 可不附带状态码，ws 将此报告为 1005。
  client.on("close", (code) => {
    finish(code === 1000 || code === 1005 ? 1000 : 1011);
  });
}
function byteLength(data: RawData): number {
  return Array.isArray(data)
    ? data.reduce((size, part) => size + part.length, 0)
    : data.byteLength;
}
