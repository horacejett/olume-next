/**
 * Copyright XD Inc. / Apache-2.0.
 * 改编自 v0.1.121 RealtimeAsrWebSocketProvider 与 VolcengineSaucAsrProvider
 * 的 startKeepAlive/stopKeepAlive/armPongTimeout/clearPongTimeout。
 * 保留 25s ping / 8s pong deadline；把实例字段改为单连接闭包，清理交给代理生命周期。
 */
import { WebSocket } from "ws";
export const KEEPALIVE_PING_INTERVAL_MS = 25000;
export const KEEPALIVE_PONG_TIMEOUT_MS = 8000;
export function keepAlive(
  socket: WebSocket,
  onTimeout: () => void,
  intervalMs = KEEPALIVE_PING_INTERVAL_MS,
  timeoutMs = KEEPALIVE_PONG_TIMEOUT_MS,
): () => void {
  let pongTimeout: ReturnType<typeof setTimeout> | undefined;
  const clearPongTimeout = () => {
    if (pongTimeout !== undefined) clearTimeout(pongTimeout);
    pongTimeout = undefined;
  };
  const timer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.ping();
      clearPongTimeout();
      pongTimeout = setTimeout(() => {
        if (socket.readyState === WebSocket.OPEN) onTimeout();
      }, timeoutMs);
      pongTimeout.unref();
    } catch {
      onTimeout();
    }
  }, intervalMs);
  timer.unref();
  socket.on("pong", clearPongTimeout);
  return () => {
    clearInterval(timer);
    clearPongTimeout();
    socket.off("pong", clearPongTimeout);
  };
}
