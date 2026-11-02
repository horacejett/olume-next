import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolveRequestAddress } from "./request-address.ts";

async function* streamChunks(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  // generator.return() 不会中断在途 read；先取消 reader，才能释放挂起的上游连接。
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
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
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** 生产与离线验收共用的 HTTP 桥；创建时不监听端口或读取配置。 */
export function createAccountHttpServer(options: {
  publicUrl: string;
  /** 只信任精确回环监听和回环 socket 上单一合法的 X-Real-IP；默认关闭。 */
  trustLoopbackProxy?: boolean;
  shutdownSignal?: AbortSignal;
  /** true 表示模块接管正文与响应；返回 false 前不得消费正文或写入响应。 */
  beforeHandle?: (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
  ) => Promise<boolean>;
  handle: (request: Request, remoteAddress: string) => Promise<Response>;
}): Server {
  const server = createServer(async (incoming, outgoing) => {
    const controller = new AbortController();
    const signal = options.shutdownSignal
      ? AbortSignal.any([controller.signal, options.shutdownSignal])
      : controller.signal;
    incoming.on("aborted", () => controller.abort());
    outgoing.on("close", () => {
      if (!outgoing.writableEnded) controller.abort();
    });
    try {
      const target = incoming.url ?? "/";
      // Host 与 absolute-form 不决定服务地址，避免反向代理和开放重定向歧义。
      if (!target.startsWith("/") || target.startsWith("//"))
        throw new Error("invalid target");
      if (await options.beforeHandle?.(incoming, outgoing)) return;
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value))
          value.forEach((item) => headers.append(key, item));
        else if (value !== undefined) headers.set(key, value);
      }
      const method = incoming.method ?? "GET";
      const maximum = target.startsWith("/gateway/")
        ? 32 * 1024 * 1024
        : 16_384;
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of incoming) {
        const bytes: Buffer = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk);
        length += bytes.length;
        if (length > maximum) {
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
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      outgoing.statusCode = response.status;
      if (response.body)
        await pipeline(
          Readable.from(streamChunks(response.body, signal)),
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
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.maxHeadersCount = 64;
  return server;
}
