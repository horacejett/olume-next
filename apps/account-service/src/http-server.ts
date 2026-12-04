import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { IMAGE_EDIT_PATH, IMAGE_GENERATE_PATH, MAX_EDIT_BYTES, MAX_GENERATE_BYTES } from "./gateway-images.ts";
import { resolveRequestAddress } from "./request-address.ts";

// 兼容和原生生图共用主进程预算。不能在鉴权后的路由里才限制已经缓冲的正文。
let imageRequestActive = false;
const imagePathLimits = new Map([
  ["/gateway" + IMAGE_GENERATE_PATH, MAX_GENERATE_BYTES],
  ["/gateway" + IMAGE_EDIT_PATH, MAX_EDIT_BYTES],
]);

function rejectImageRequest(incoming: IncomingMessage, outgoing: ServerResponse, status: 413 | 429): void {
  outgoing.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    Connection: "close",
    ...(status === 429 ? { "Retry-After": "2" } : {}),
  });
  const code = status === 429 ? "RATE_LIMITED" : "BODY_TOO_LARGE";
  outgoing.end(JSON.stringify({ error: { code } }), () => incoming.destroy());
}

async function* streamChunks(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  waitForCancellation = false,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let cancellation: Promise<void> | undefined;
  // generator.return() 不会中断在途 read；先取消 reader，才能释放挂起的上游连接。
  const cancel = () => {
    const closing = reader.cancel().catch(() => undefined);
    if (waitForCancellation) cancellation = closing;
  };
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    await (cancellation ?? reader.cancel().catch(() => undefined));
    reader.releaseLock();
  }
}

/** 生产与离线验收共用的 HTTP 桥；创建时不监听端口或读取配置。 */
export function createAccountHttpServer(options: {
  publicUrl: string;
  /** 只信任精确回环监听和回环 socket 上单一合法的 X-Real-IP；默认关闭。 */
  trustLoopbackProxy?: boolean;
  shutdownSignal?: AbortSignal;
  /** 正文接收期限与响应流寿命分开；普通请求默认30秒。 */
  bodyTimeoutMs?: number;
  extendedBodyTimeout?: {
    milliseconds: number;
    matches: (incoming: IncomingMessage) => boolean;
  };
  /** true 表示模块接管正文与响应；返回 false 前不得消费正文或写入响应。 */
  beforeHandle?: (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
  ) => Promise<boolean>;
  handle: (request: Request, remoteAddress: string) => Promise<Response>;
}): Server {
  const bodyTimeoutMs = options.bodyTimeoutMs ?? 30_000;
  const maximumBodyTimeout = Math.max(bodyTimeoutMs, options.extendedBodyTimeout?.milliseconds ?? bodyTimeoutMs);
  if (![bodyTimeoutMs, maximumBodyTimeout].every((value) => Number.isSafeInteger(value) && value > 0))
    throw new Error("正文接收期限必须是正整数");
  const handleRequest = async (incoming: IncomingMessage, outgoing: ServerResponse, expectContinue = false) => {
    let ownsImageSlot = false;
    const controller = new AbortController();
    const signal = options.shutdownSignal
      ? AbortSignal.any([controller.signal, options.shutdownSignal])
      : controller.signal;
    incoming.on("aborted", () => controller.abort());
    outgoing.on("close", () => {
      if (ownsImageSlot ? !outgoing.writableFinished : !outgoing.writableEnded) controller.abort();
    });
    const deadline = options.extendedBodyTimeout?.matches(incoming) ? maximumBodyTimeout : bodyTimeoutMs;
    const bodyTimer = setTimeout(() => {
      // GET或已收完整正文的长响应不属于慢上传，不能误杀SSE/下载。
      if (incoming.complete) return;
      controller.abort();
      if (outgoing.headersSent) incoming.destroy();
      else {
        outgoing.writeHead(408, { "Content-Type": "application/json", Connection: "close" });
        outgoing.end('{"error":{"code":"REQUEST_TIMEOUT"}}', () => incoming.destroy());
      }
    }, deadline);
    bodyTimer.unref();
    const received = () => clearTimeout(bodyTimer);
    incoming.once("end", received);
    incoming.once("close", received);
    try {
      const target = incoming.url ?? "/";
      // Host 与 absolute-form 不决定服务地址，避免反向代理和开放重定向歧义。
      if (!target.startsWith("/") || target.startsWith("//"))
        throw new Error("invalid target");
      const method = incoming.method ?? "GET";
      const imageMaximum = method === "POST"
        ? imagePathLimits.get(new URL(options.publicUrl + target).pathname)
        : undefined;
      if (imageMaximum !== undefined) {
        if (imageRequestActive) {
          rejectImageRequest(incoming, outgoing, 429);
          return;
        }
        if (Number(incoming.headers["content-length"]) > imageMaximum) {
          rejectImageRequest(incoming, outgoing, 413);
          return;
        }
        imageRequestActive = ownsImageSlot = true;
      }
      if (expectContinue) outgoing.writeContinue();
      if (await options.beforeHandle?.(incoming, outgoing)) return;
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value))
          value.forEach((item) => headers.append(key, item));
        else if (value !== undefined) headers.set(key, value);
      }
      const maximum = imageMaximum ?? (target.startsWith("/gateway/")
        ? 32 * 1024 * 1024
        : 16_384);
      const chunks: Buffer[] = [];
      let length = 0;
      // 拒绝超大的分块图片时先把 413 送达，避免迭代器提前销毁 socket。
      for await (const chunk of ownsImageSlot ? incoming.iterator({ destroyOnReturn: false }) : incoming) {
        const bytes: Buffer = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk);
        length += bytes.length;
        if (length > maximum) {
          if (ownsImageSlot) {
            rejectImageRequest(incoming, outgoing, 413);
            return;
          }
          outgoing.writeHead(413, {
            "Content-Type": "application/json",
            Connection: "close",
          });
          outgoing.end('{"error":{"code":"BODY_TOO_LARGE"}}');
          return;
        }
        chunks.push(bytes);
      }
      const request = new Request(options.publicUrl + target, {
        method,
        headers,
        signal,
        ...(method !== "GET" && method !== "HEAD"
          ? { body: Buffer.concat(chunks) }
          : {}),
      });
      const listener = server.address();
      // Node 达到数量上限时会截断 rawHeaders；无法证明字段唯一时不信代理头。
      const headersComplete = !server.maxHeadersCount || incoming.rawHeaders.length < server.maxHeadersCount * 2;
      const remoteAddress = resolveRequestAddress({
        trustLoopbackProxy: options.trustLoopbackProxy === true && headersComplete,
        listenAddress: listener && typeof listener !== "string" ? listener.address : undefined,
        remoteAddress: incoming.socket.remoteAddress,
        rawHeaders: incoming.rawHeaders,
      });
      const response = await options.handle(request, remoteAddress);
      if (ownsImageSlot && signal.aborted) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      outgoing.statusCode = response.status;
      if (response.body)
        await pipeline(
          Readable.from(streamChunks(response.body, signal, ownsImageSlot)),
          outgoing,
          {
            signal,
          },
        );
      else outgoing.end();
    } catch {
      // 日志不记录密码、Cookie、令牌、请求正文和上游响应。
      if (outgoing.headersSent) outgoing.destroy();
      else {
        outgoing.writeHead(503, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        outgoing.end('{"error":{"code":"SERVICE_UNAVAILABLE"}}');
      }
    } finally {
      if (ownsImageSlot) {
        if (!outgoing.writableFinished && !outgoing.destroyed) {
          await finished(outgoing, { cleanup: true }).catch(() => undefined);
        }
        imageRequestActive = false;
      }
    }
  };
  const server = createServer(handleRequest);
  server.on("checkContinue", (incoming, outgoing) => void handleRequest(incoming, outgoing, true));
  // Node的全局上限保留非零；逐请求计时器维持普通入口的更短期限。
  server.requestTimeout = maximumBodyTimeout;
  server.headersTimeout = 15_000;
  server.maxHeadersCount = 64;
  return server;
}
