import { Readable } from "node:stream";
import type WebSocket from "ws";
import {
  ATTACHMENT_LIMITS,
  ATTACHMENT_UPLOAD_FEATURE,
  MAX_ATTACHMENT_UPLOADS,
  TELEGRAM_UPLOAD_CHUNK,
  TELEGRAM_UPLOAD_FEATURE,
  makeToolResponse,
  makeWelcome,
  serializeHookMessage,
} from "./upstream/index.ts";

type Provider = keyof typeof ATTACHMENT_LIMITS;
interface Reference {
  telegramUploadId?: string;
  attachmentUploadId?: string;
}
interface Upload {
  size: number;
  offset: number;
  chunks: Buffer[];
  expires: number;
  delivering: boolean;
}
interface UploadReceiver {
  readonly feature: typeof TELEGRAM_UPLOAD_FEATURE | typeof ATTACHMENT_UPLOAD_FEATURE | undefined;
  close(): void;
  deliver(reference: Reference): Promise<void>;
}

interface Binding {
  /** 由宿主固定到已认证连接、原始账户代次、设备、会话与通道。 */
  current(): boolean;
  revoked?: AbortSignal;
  provider: Provider;
  deliver(id: string, body: Readable, size: number, signal: AbortSignal): Promise<void>;
}

const header = 84;
export const MAX_UPLOAD_FRAME = header + TELEGRAM_UPLOAD_CHUNK;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const lifetime = 10 * 60_000;

// 非上传宿主透传其它特性，禁止遗留配置误报上传能力。
export function welcome(features: readonly string[], uploads?: UploadReceiver) {
  const supported = features.filter((f) => f !== TELEGRAM_UPLOAD_FEATURE && f !== ATTACHMENT_UPLOAD_FEATURE);
  const feature = uploads?.feature;
  if (feature) supported.push(feature);
  return makeWelcome({ serverName: "OLUME", features: supported });
}

/** 池由同一宿主的所有连接共享。按声明总长预留预算，实际只保留已确认的分块。 */
export function createHookUploadPool(maxBytes: number, now = Date.now) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw Error("INVALID_UPLOAD_BUDGET");
  let reserved = 0;
  let slots = 0;

  return function attach(socket: WebSocket, binding: Binding): UploadReceiver | undefined {
    const { provider } = binding;
    const telegram = provider === "telegram";
    const limit = ATTACHMENT_LIMITS[provider];
    function active() {
      try {
        return socket.readyState === socket.OPEN && !binding.revoked?.aborted && binding.current();
      } catch {
        return false;
      }
    }
    if (!Object.hasOwn(ATTACHMENT_LIMITS, provider) || maxBytes < limit || !active()) return;
    const entries = new Map<string, Upload>();
    const controller = new AbortController();

    function drop(id: string, entry: Upload) {
      if (!entries.delete(id)) return;
      slots--;
      reserved -= entry.size;
    }

    function sweep() {
      if (!active()) return close();
      for (const [id, entry] of entries) if (!entry.delivering && entry.expires <= now()) drop(id, entry);
    }

    function append(frame: Buffer) {
      if (
        frame.length <= header ||
        frame.length > MAX_UPLOAD_FRAME ||
        frame.toString("latin1", 0, 4) !== (telegram ? "CTG1" : "CIM1")
      )
        return false;
      const id = frame.toString("latin1", 40, 76);
      const size = frame.readUInt32BE(76);
      const offset = frame.readUInt32BE(80);
      const data = frame.subarray(header);
      if (
        !uuid.test(id) ||
        !size ||
        size > limit ||
        offset >= size ||
        offset % TELEGRAM_UPLOAD_CHUNK ||
        data.length !== Math.min(size - offset, TELEGRAM_UPLOAD_CHUNK)
      )
        return false;
      let entry = entries.get(id);
      if (!entry) {
        if (offset || slots >= MAX_ATTACHMENT_UPLOADS || reserved + size > maxBytes) return false;
        entry = { size, offset: 0, chunks: [], expires: now() + lifetime, delivering: false };
        entries.set(id, entry);
        reserved += size;
        slots++;
      }
      if (size !== entry.size || entry.delivering || offset > entry.offset) return false;
      // ACK 遗失时桌面更换 requestId，原 uploadId、偏移和字节不变。
      if (offset < entry.offset) return entry.chunks[offset / TELEGRAM_UPLOAD_CHUNK]!.equals(data);
      entry.chunks.push(Buffer.from(data));
      entry.offset += data.length;
      entry.expires = now() + lifetime;
      return true;
    }

    function receive(data: WebSocket.RawData, binary: boolean) {
      if (!binary) return;
      sweep();
      if (controller.signal.aborted) return;
      const replyTo = Buffer.isBuffer(data) ? data.toString("latin1", 4, 40) : "";
      if (!Buffer.isBuffer(data) || !uuid.test(replyTo)) {
        close();
        socket.close(1008, "INVALID_UPLOAD_FRAME");
        return;
      }
      const ok = append(data);
      const response = makeToolResponse(
        ok
          ? { replyTo, ok }
          : { replyTo, ok, error: { code: "UPLOAD_REJECTED", message: "附件分块无效或暂存额度不足" } },
      );
      socket.send(serializeHookMessage(response));
    }

    function close() {
      if (controller.signal.aborted) return;
      controller.abort();
      clearInterval(timer);
      binding.revoked?.removeEventListener("abort", close);
      socket.off("message", receive);
      socket.off("close", close);
      socket.off("error", close);
      for (const [id, entry] of entries) if (!entry.delivering) drop(id, entry);
    }
    const timer = setInterval(sweep, 30_000);
    timer.unref();
    binding.revoked?.addEventListener("abort", close, { once: true });
    socket.on("message", receive).once("close", close).once("error", close);
    return {
      get feature(): UploadReceiver["feature"] {
        if (!controller.signal.aborted && active())
          return telegram ? TELEGRAM_UPLOAD_FEATURE : ATTACHMENT_UPLOAD_FEATURE;
      },
      close,
      async deliver(reference: Reference) {
        sweep();
        const id = telegram ? reference.telegramUploadId : reference.attachmentUploadId;
        const other = telegram ? reference.attachmentUploadId : reference.telegramUploadId;
        const entry = id && entries.get(id);
        if (
          !id ||
          other !== undefined ||
          !entry ||
          entry.delivering ||
          controller.signal.aborted ||
          entry.offset !== entry.size
        )
          throw Error("UPLOAD_UNAVAILABLE");
        entry.delivering = true;
        const stream = Readable.from(entry.chunks, { objectMode: false });
        const stop = () => {
          stream.destroy();
        };
        controller.signal.addEventListener("abort", stop, { once: true });
        try {
          await binding.deliver(id, stream, entry.size, controller.signal);
          if (!active()) close();
          controller.signal.throwIfAborted();
        } finally {
          controller.signal.removeEventListener("abort", stop);
          stream.destroy();
          drop(id, entry);
        }
      },
    };
  };
}
