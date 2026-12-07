import { createNewApiAdapter } from '../apps/account-service/src/new-api.ts';
import { readModelGatewayConfig } from './model-gateway-config.ts';
import { createModelGatewayServer, modelGatewayHost, modelGatewayPort } from './model-gateway.ts';
import { startConfiguredRuntimeHealth } from './runtime-health.ts';

function main() {
  const config = readModelGatewayConfig();
  const shutdown = new AbortController();
  const adapters = new Map(config.deployments.map(({ id, region, origin }) => [id, createNewApiAdapter({
    baseUrl: origin, region, liveModels: true, tokenNamespace: 'olume-model-worker',
  })] as const));
  const server = createModelGatewayServer({ ...config, adapters, shutdownSignal: shutdown.signal });
  const stopHealth = startConfiguredRuntimeHealth('model');
  const stop = () => {
    if (shutdown.signal.aborted) return;
    stopHealth?.();
    shutdown.abort();
    server.close();
    server.closeAllConnections();
  };
  server.on('error', () => {
    console.error('OLUME 模型服务无法监听，请核对本机地址和端口。');
    process.exitCode = 1;
    stop();
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.listen(modelGatewayPort, modelGatewayHost, () => console.info('OLUME 模型服务已启动。'));
}

try { main(); }
catch {
  console.error('OLUME 模型服务启动失败，请核对模型服务配置。');
  process.exitCode = 1;
}
