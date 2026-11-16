import { createAccountHttpServer } from "./http-server.ts";
import { readConfig } from "./config.ts";
import { openFileStore } from "./store.ts";
import { createInternationalGateway, createNewApiAdapter } from "./new-api.ts";
import { createAccountService } from "./service.ts";

async function main(): Promise<void> {
  const config = readConfig();
  const fileStore = openFileStore(
    config.dataDirectory,
    config.storageKey,
    config,
  );
  const gateway = createNewApiAdapter({
    baseUrl: config.gatewayUrl,
    identityOnly: config.gatewayMode === "identity-only",
    region: config.region,
    tokenNamespace: config.tokenNamespace,
    catalog: config.catalog,
    liveModels: config.liveModels,
  });
  const handle = createAccountService({
    ...config,
    store: fileStore.store,
    gateway,
    internationalGateway: createInternationalGateway(config.internationalGatewayConfig),
  });
  const shutdown = new AbortController();
  const server = createAccountHttpServer({
    publicUrl: config.publicUrl,
    trustLoopbackProxy: config.trustLoopbackProxy,
    handle,
    shutdownSignal: shutdown.signal,
  });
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
      shutdown.abort();
      fileStore.close();
    });
    server.closeIdleConnections();
    setTimeout(() => {
      shutdown.abort();
      server.closeAllConnections();
    }, 10_000).unref();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

void main().catch(() => {
  console.error("OLUME 账户服务启动失败，请检查配置、存储密钥与实例锁。");
  process.exitCode = 1;
});
