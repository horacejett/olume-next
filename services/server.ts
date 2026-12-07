import { readConfig } from '../apps/account-service/src/config.ts';
import { createNewApiAdapter } from '../apps/account-service/src/new-api.ts';
import { readModelBridgeKey } from './model-bridge-key.ts';
import { createCloudRuntime } from './runtime.ts';

async function main(): Promise<void> {
  const config = readConfig();
  const bridgeKeyFile = process.env.OLUME_MODEL_AUTH_BRIDGE_KEY_FILE;
  const endpoint = process.env.OLUME_MODEL_GATEWAY_ENDPOINT;
  if (endpoint !== undefined && bridgeKeyFile === undefined) throw new Error('MODEL_BRIDGE_REQUIRED');
  const botKeyFile = process.env.OLUME_BOT_AUTH_BRIDGE_KEY_FILE;
  let botAuthBridge: { key: string } | null | undefined;
  if (botKeyFile !== undefined) {
    try {
      botAuthBridge = { key: readModelBridgeKey(botKeyFile) };
    } catch {
      botAuthBridge = null;
      console.error('OLUME BOT 授权桥密钥不可用。');
    }
  }
  const runtime = await createCloudRuntime({
    config,
    ...(bridgeKeyFile !== undefined ? { modelBridge: { key: readModelBridgeKey(bridgeKeyFile), endpoint } } : {}),
    botAuthBridge,
    // 统一发布入口显式开放单任务协作；鉴权、范围和恢复撤销由宿主统一处理。
    sharedTasks: true,
    pluginMarket: true,
    skillHub: true,
    oauthConfigurationFile: process.env.OLUME_OAUTH_BROKER_CONFIG_FILE,
    speechConfigurationFile: process.env.OLUME_SPEECH_CONFIG_FILE,
    turnConfigurationFile: process.env.OLUME_TURN_CONFIG_FILE,
    pushConfigurationFile: process.env.OLUME_PUSH_CONFIG_FILE,
    gateway: createNewApiAdapter({
      baseUrl: config.gatewayUrl,
      identityOnly: config.gatewayMode === 'identity-only',
      region: config.region,
      tokenNamespace: config.tokenNamespace,
      catalog: config.catalog,
      liveModels: config.liveModels,
    }),
  });
  const stop = () => {
    void runtime.close().catch(() => {
      console.error('OLUME 云服务关闭失败，请核对进程和存储锁。');
      process.exitCode = 1;
    });
  };
  runtime.server.on('error', () => {
    console.error('OLUME 云服务无法监听，请检查地址和端口。');
    process.exitCode = 1;
    stop();
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  runtime.server.listen(config.port, config.host, () => console.info(`OLUME 云服务已启动（${config.region}）。`));
}

void main().catch(() => {
  console.error('OLUME 云服务启动失败，请检查配置和存储锁。');
  process.exitCode = 1;
});
