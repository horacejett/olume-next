import type { ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { readConfig } from '../apps/account-service/src/config.ts';
import type { GatewayAdapter } from '../apps/account-service/src/contracts.ts';
import { createAccountHttpServer } from '../apps/account-service/src/http-server.ts';
import { createAccountService } from '../apps/account-service/src/service.ts';
import { validateModelGatewayEndpoint } from '../apps/account-service/src/model-gateway-endpoint.ts';
import { startModelAuthBridge } from './model-auth-bridge.ts';
import { startBotAuthBridge } from './bot-auth-bridge.ts';
import { BOT_CLOUD_WEB_SOCKET_PATH, isBotCloudHttpPath } from './bot-worker-routing.ts';
import { createInternationalGateway } from '../apps/account-service/src/new-api.ts';
import { createIdentityCardIssuer, createIdentityCardIssuerFromSigner, type IdentityCardKey } from '../apps/account-service/src/identity-cards.ts';
import { createSessions } from '../apps/account-service/src/sessions.ts';
import { openFileStore } from '../apps/account-service/src/store.ts';
import { createCloudAuthenticate, createCloudReadAccountProfile, createCloudRevokeDeviceSessions, createCloudIsSessionActive, createCloudReadAccountAuthorization } from '../apps/account-service/src/cloud-authenticate.ts';
import { createDeviceLinkService } from './device-link/index.ts';
import { openIdentityKeyring, type IdentityKeyring } from './device-link/identity-keys/keyring.ts';
import { readTurnConfiguration } from './device-link/turn.ts';
import { readPushConfiguration } from './device-link/apns.ts';
import { createCompanionCloud } from './companion-cloud/index.ts';
import { createPublicModelCatalog } from './model-catalog/index.ts';
import { createPluginMarket, isPluginMarketHttpPath } from './plugin-market/index.ts';
import { createOAuthBroker, type OAuthBrokerOptions } from './oauth-broker/index.ts';
import { readOAuthConfiguration, createConfiguredOAuthBroker } from './oauth-broker/config.ts';
import { createSkillHub, isSkillHubHttpPath, startSkillHubReviewControl, createSkillHubReviewController } from './skillhub-cloud/index.ts';
import { createSpeechCloud } from './speech-cloud/index.ts';
import { readSpeechConfiguration, createSpeechAdmission } from './speech-configuration.ts';

const modelReadPaths = new Set([
  '/api/model-access/models', '/api/model-access/invocation-guide', '/api/model-access/invocation-guides',
  '/api/olume/balance', '/api/olume/usage',
]);

async function startOptional<T>(name: string, start: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await start();
  } catch {
    // 配置和持久层异常可能包含凭据、来源地址或用户数据。
    console.error(`OLUME ${name}启动失败，仅该服务暂停。`);
    return undefined;
  }
}

function optionalUnavailable(response: ServerResponse, code: string, message: string) {
  response.writeHead(503, {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Connection': 'close',
  });
  response.end(JSON.stringify({ error: { code, message } }));
  return true;
}

export interface CloudRuntimeOptions {
  config: ReturnType<typeof readConfig>;
  /** 根/A显式提供既有RSA名片材料；缺省不启用分享，不改变登录签名配置。 */
  identityCards?: IdentityCardKey;
  /** 共享任务独立能力；默认关闭，不随keyring或环境配置自动启用。 */
  sharedTasks?: boolean;
  /** 个人社区市场与本机审核；统一发布入口显式启用，不授予组织发证能力。 */
  pluginMarket?: boolean;
  /** 显式服务商和准入策略；缺省仅提供关闭响应，不启用第三方授权。 */
  oauthBroker?: Omit<OAuthBrokerOptions, 'authenticate'>;
  /** 与显式依赖注入互斥；缺省保持关闭。 */
  oauthConfigurationFile?: string;
  /** 私有语音配置；缺省关闭，不读取用户录音或自动配置付费供应商。 */
  speechConfigurationFile?: string;
  /** 独立个人技能市场；库默认关闭，由统一发布入口显式启用。 */
  skillHub?: boolean;
  gateway: GatewayAdapter;
  modelBridge?: { key: string; port?: number; endpoint?: string } | null;
  /** 显式切出 BOT。密钥失效时只关闭 BOT 授权，账户仍独立运行。 */
  botAuthBridge?: { key: string; port?: number } | null;
  /** 由宿主显式提供的仓库外文件；缺省不启用 TURN。 */
  turnConfigurationFile?: string;
  /** 可选推送配置；无配置不声明notify，不连接Apple。 */
  pushConfigurationFile?: string;
  /** 仅合成测试显式覆盖，适配器只接受回环HTTP；环境配置不能提供该地址。 */
  pushTestEndpoint?: string;
  /** 集成测试可缩短排空期，生产默认保留 10 秒。 */
  drainTimeoutMs?: number;
}

/** 同一实例锁、身份库与监听端口；模块保持自己的合同和存储边界。 */
export async function createCloudRuntime({
  config, gateway, identityCards, sharedTasks, pluginMarket, oauthBroker,
  oauthConfigurationFile, speechConfigurationFile, skillHub, turnConfigurationFile,
  pushConfigurationFile, pushTestEndpoint, modelBridge, botAuthBridge, drainTimeoutMs = 10_000,
}: CloudRuntimeOptions) {
  if (oauthConfigurationFile !== undefined && oauthBroker !== undefined) throw new Error('OAUTH_CONFIG_CONFLICT');
  const account = openFileStore(config.dataDirectory, config.storageKey, config);
  let bridge: Awaited<ReturnType<typeof startModelAuthBridge>> | undefined;
  let botBridge: Awaited<ReturnType<typeof startBotAuthBridge>> | undefined;
  let keyring: IdentityKeyring | undefined;
  let deviceLink: ReturnType<typeof createDeviceLinkService> | undefined;
  let companions: ReturnType<typeof createCompanionCloud> | undefined;
  let market: ReturnType<typeof createPluginMarket> | undefined;
  let broker: ReturnType<typeof createOAuthBroker> | undefined;
  let speech: ReturnType<typeof createSpeechCloud> | undefined;
  let skills: ReturnType<typeof createSkillHub> | undefined;
  let skillReview: Awaited<ReturnType<typeof startSkillHubReviewControl>> | undefined;
  async function closeSkills() {
    try { await skillReview?.close(); }
    finally { await skills?.close(); }
  }
  try {
    const sessions = createSessions({ ...config, store: account.store, issuer: config.publicUrl });
    const authenticate = createCloudAuthenticate(sessions);
    keyring = await openIdentityKeyring({ directory: config.dataDirectory, storageKey: config.storageKey,
      issuer: config.publicUrl, region: config.region, assertLocked: account.assertLocked });
    if (identityCards && keyring) throw Error("不能同时配置持久名片密钥与注入材料");
    const cards = keyring ? createIdentityCardIssuerFromSigner(keyring, config.publicUrl)
      : identityCards ? await createIdentityCardIssuer(identityCards, config.publicUrl) : undefined;
    const readAuthorization = createCloudReadAccountAuthorization(sessions);
    const turn = await startOptional('TURN 凭据配置', () => ({ value: readTurnConfiguration(turnConfigurationFile) }));
    const push = await startOptional('APNs 推送配置', () => ({ value: readPushConfiguration(pushConfigurationFile) }));
    deviceLink = createDeviceLinkService({
      authenticate, region: config.region, dataDirectory: path.join(config.dataDirectory, 'device-link'),
      isSessionActive: (identity) => sessions.isSessionActiveSync(identity),
      revokeDeviceSessions: createCloudRevokeDeviceSessions(sessions),
      sharedTasks: sharedTasks ? {
        assertLocked: account.assertLocked,
        readSubject: principal => sessions.readIdentityCardProfile(principal).subject,
        readAccountStatus: identity => {
          const state = readAuthorization(identity);
          return state ? { active: state.active, generation: String(state.generation) } : null;
        },
      } : undefined,
      providerSharing: cards ? {
        available: cards.ready,
        publicBaseUrl: config.publicUrl,
        identity: { issuer: config.publicUrl, readKeys: cards.readKeys,
          readSubject: principal => sessions.readIdentityCardProfile(principal).subject },
        readAccountStatus: identity => {
          const state = readAuthorization(identity);
          return state ? { active: state.active, generation: String(state.generation) } : null;
        },
        direct: { isSessionActive: sessions.isSessionActiveSync },
      } : undefined,
      turn: turn ? turn.value : null,
      push: push ? {
        configuration: push.value,
        storageKey: config.storageKey,
        isSessionActive: createCloudIsSessionActive(sessions),
        testEndpoint: pushTestEndpoint,
      } : null,
      media: {
        publicBaseUrl: config.publicUrl,
        allowLoopback: new URL(config.publicUrl).protocol === 'http:',
      },
    });
    if (botAuthBridge === undefined) {
      companions = createCompanionCloud({
        authenticate, region: config.region, dataDir: path.join(config.dataDirectory, 'companions'),
        readAccountProfile: createCloudReadAccountProfile(sessions),
        readAccountAuthorization: readAuthorization,
        canUseHomeDevice: deviceLink.canUseHomeDevice,
        groupSingleSpeaker: true,
        objects: {
          publicBaseUrl: config.publicUrl,
          // 由部署配置决定公开地址，不从请求 Host 推导签名 URL。
          allowLoopback: new URL(config.publicUrl).protocol === 'http:',
        },
      });
    } else if (botAuthBridge) {
      botBridge = await startBotAuthBridge({
        ...botAuthBridge, authenticate,
        readAccountProfile: createCloudReadAccountProfile(sessions),
        readAccountAuthorizations: sessions.readAccountAuthorizations,
        canUseHomeDevice: deviceLink.canUseHomeDevice,
      }).catch(() => {
        console.error('OLUME BOT 授权桥启动失败。');
        return undefined;
      });
    }
    const modules = companions ? [deviceLink, companions] : [deviceLink];
    const scope = { authority: config.publicUrl, region: config.region };
    broker = await startOptional('OAuth 授权服务', () => {
      const oauth = readOAuthConfiguration(oauthConfigurationFile, scope);
      return createOAuthBroker({
        ...(oauthBroker ?? createConfiguredOAuthBroker(oauth, sessions.readMembership)), authenticate,
      });
    }) ?? createOAuthBroker({ authenticate });
    speech = await startOptional('托管语音', () => {
      const voice = readSpeechConfiguration(speechConfigurationFile, scope);
      return createSpeechCloud({
        config: voice?.service, authenticate, authorize: createSpeechAdmission(voice, sessions.readMembership),
      });
    }) ?? createSpeechCloud({ authenticate });
    if (pluginMarket) {
      market = await startOptional('插件市场', async () => {
        const instance = createPluginMarket({
          dataDir: path.join(config.dataDirectory, 'plugin-market'), region: config.region,
          authority: config.publicUrl, publicBaseUrl: config.publicUrl,
          authenticate, readAccountProfile: createCloudReadAccountProfile(sessions),
          readSubject: principal => sessions.readIdentityCardProfile(principal).subject,
          allowLoopbackHttp: new URL(config.publicUrl).protocol === 'http:',
        });
        try {
          await instance.startReviewControl();
          return instance;
        } catch (error) {
          await instance.close();
          throw error;
        }
      });
    }
    if (skillHub) {
      const dataDir = path.join(config.dataDirectory, 'skillhub');
      skills = await startOptional('技能市场', async () => {
        const instance = createSkillHub({
          dataDir, region: config.region, authority: config.publicUrl, publicBaseUrl: config.publicUrl,
          authenticate, readAccountProfile: createCloudReadAccountProfile(sessions),
          readMembership: async principal => sessions.readMembership(principal),
          allowLoopbackHttp: new URL(config.publicUrl).protocol === 'http:',
        });
        try {
          skillReview = await startSkillHubReviewControl(dataDir, createSkillHubReviewController(instance.repository));
          return instance;
        } catch (error) {
          await instance.close();
          throw error;
        }
      });
    }
    let modelEndpoint: string | undefined;
    if (modelBridge?.endpoint !== undefined) {
      try {
        modelEndpoint = validateModelGatewayEndpoint(modelBridge.endpoint);
      } catch {
        modelBridge = null;
        console.error('OLUME 模型服务入口无效，仅模型服务暂停。');
      }
    }
    const modelCatalog = createPublicModelCatalog();
    const accountHandler = createAccountService({
      ...config, store: account.store, gateway, identityCards: cards,
      internationalGateway: createInternationalGateway(config.internationalGatewayConfig),
      modelGatewayEndpoint: modelEndpoint,
    });
    if (modelBridge) {
      const { key, port } = modelBridge;
      bridge = await startOptional('模型授权桥', () => startModelAuthBridge({
        key, port, authorize: accountHandler.authorizeModel,
      }));
    }
    const shutdown = new AbortController();
    const upgradeSockets = new Set<Duplex>();
    let closing: Promise<void> | undefined;
    const server = createAccountHttpServer({
      publicUrl: config.publicUrl,
      trustLoopbackProxy: config.trustLoopbackProxy,
      shutdownSignal: shutdown.signal,
      extendedBodyTimeout: {
        milliseconds: 300_000,
        matches: (request) => request.method === 'PUT' &&
          ((request.url ?? '').startsWith('/api/device-link/relay/blob/') ||
            (Boolean(market) && ['/api/plugin-uploads', '/dev-local/member-upload'].includes((request.url ?? '').split('?')[0])) ||
            (Boolean(skills) && (request.url ?? '').startsWith('/api/skills-hub/uploads/'))),
      },
      handle: accountHandler,
      async beforeHandle(request, response) {
        if (closing) {
          response.writeHead(503, { 'Content-Type': 'application/json', 'Connection': 'close' });
          response.end('{"error":{"code":"SERVICE_STOPPING"}}');
          return true;
        }
        const pathname = new URL(request.url ?? '/', config.publicUrl).pathname;
        if (botAuthBridge !== undefined && isBotCloudHttpPath(pathname)) {
          response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          response.end('{"error":{"code":"BOT_SERVICE_EXTERNAL"}}');
          return true;
        }
        if (modelBridge !== undefined && (pathname.startsWith('/gateway/') || modelReadPaths.has(pathname) ||
            (!bridge && (pathname === '/api/model-access/credentials' || pathname === '/api/model-access/credentials/rotate')))) {
          response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
          response.end('{"error":{"code":"MODEL_SERVICE_EXTERNAL"}}');
          return true;
        }
        if (modelCatalog.handleHttp(request, response)) return true;
        if (pluginMarket && !market && isPluginMarketHttpPath(pathname))
          return optionalUnavailable(response, 'STORAGE_UNAVAILABLE', '插件市场暂不可用');
        if (skillHub && !skills && isSkillHubHttpPath(pathname))
          return optionalUnavailable(response, 'SERVICE_UNAVAILABLE', '技能市场暂不可用');
        if (market && await market.handle(request, response)) return true;
        if (broker && await broker.handle(request, response)) return true;
        if (skills && await skills.handle(request, response)) return true;
        if (speech && await speech.handleHttp(request, response)) return true;
        for (const module of modules) if (await module.handleHttp(request, response)) return true;
        return false;
      },
    });
    server.on('upgrade', (request, socket, head) => {
      upgradeSockets.add(socket);
      socket.once('close', () => upgradeSockets.delete(socket));
      const target = request.url ?? '';
      if (closing || !target.startsWith('/') || target.startsWith('//')) {
        socket.destroy();
        return;
      }
      // 升级期间的 TCP 错误不能变成未处理异常；不把请求头写入日志。
      const failed = () => socket.destroy();
      socket.on('error', failed);
      void (async () => {
        if (botAuthBridge !== undefined && new URL(target, config.publicUrl).pathname === BOT_CLOUD_WEB_SOCKET_PATH) {
          socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          return;
        }
        if (speech?.handleUpgrade(request, socket, head)) return;
        for (const module of modules) if (await module.handleUpgrade(request, socket, head)) return;
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      })().catch(failed);
    });

    function close(): Promise<void> {
      if (closing) return closing;
      closing = (async () => {
        const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeIdleConnections();
        const timeout = setTimeout(() => {
          shutdown.abort();
          server.closeAllConnections();
          for (const socket of upgradeSockets) socket.destroy();
        }, drainTimeoutMs);
        timeout.unref();
        try {
          const results = await Promise.allSettled([
            ...modules.map((module) => module.close()), market?.close(), broker?.close(),
            speech?.close(), closeSkills(), bridge?.close(), botBridge?.close(), httpClosed,
          ]);
          if (results.some((result) => result.status === 'rejected')) throw new Error('云服务关闭未完成');
        } finally {
          clearTimeout(timeout);
          shutdown.abort();
          server.closeAllConnections();
          for (const socket of upgradeSockets) socket.destroy();
          keyring?.close();
          account.close();
        }
      })();
      return closing;
    }
    return { server, close, modelAuthServer: bridge?.server, botAuthServer: botBridge?.server };
  } catch (error) {
    await Promise.allSettled([deviceLink?.close(), companions?.close(), market?.close(), broker?.close(),
      speech?.close(), closeSkills(), bridge?.close(), botBridge?.close()]);
    keyring?.close();
    account.close();
    throw error;
  }
}
