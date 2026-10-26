import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { readConfig } from "./config.ts";
import { openFileStore } from "./store.ts";
import { createNewApiAdapter } from "./new-api.ts";
import { createAccountService } from "./service.ts";

async function* streamChunks(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const fileStore = openFileStore(config.dataDirectory, config.storageKey);
  const gateway = createNewApiAdapter({
    baseUrl: config.gatewayUrl,
    region: config.region,
    catalog: config.catalog,
  });
  const handle = createAccountService({
    ...config,
    store: fileStore.store,
    gateway,
  });
  const server = createServer(async (incoming, outgoing) => {
    const controller = new AbortController();
    incoming.on("aborted", () => controller.abort());
    outgoing.on("close", () => {
      if (!outgoing.writableEnded) controller.abort();
    });
    try {
      const target = incoming.url ?? "/";
      // Host 与 absolute-form 不决定服务地址，避免反向代理和开放重定向歧义。
      if (!target.startsWith("/") || target.startsWith("//"))
        throw new Error("invalid target");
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
      const request = new Request(config.publicUrl + target, {
        method,
        headers,
        signal: controller.signal,
        ...(method !== "GET" && method !== "HEAD"
          ? { body: Buffer.concat(chunks) }
          : {}),
      });
      const response = await handle(
        request,
        incoming.socket.remoteAddress ?? "unknown",
      );
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      outgoing.statusCode = response.status;
      if (response.body)
        await pipeline(Readable.from(streamChunks(response.body)), outgoing, {
          signal: controller.signal,
        });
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
  server.on("error", () => {
    console.error("OLUME 账户服务无法监听，请检查地址和端口。");
    fileStore.close();
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, () =>
    console.info(`OLUME 账户服务已启动（${config.region}）。`),
  );
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      fileStore.close();
    });
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 10_000).unref();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

void main().catch(() => {
  console.error("OLUME 账户服务启动失败，请检查配置、存储密钥与实例锁。");
  process.exitCode = 1;
});
