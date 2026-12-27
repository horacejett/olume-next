import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { lstatSync, realpathSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { createAccountHttpServer } from '../apps/account-service/src/http-server.ts';
import { createBotWorkerDrain } from './bot-worker-drain.ts';
import { BOT_CLOUD_WEB_SOCKET_PATH, isBotCloudHttpPath } from './bot-worker-routing.ts';
import type { CloudAccountAuthorization, CloudPrincipal } from './cloud-contract.ts';
import { createCompanionCloud, type CompanionCloudOptions } from './companion-cloud/index.ts';
import { sameIdentity } from './companion-cloud/realtime.ts';
import { CloudError } from './companion-cloud/store.ts';
import { readModelBridgeKey } from './model-bridge-key.ts';

export const botWorkerHost = '127.0.0.1';
export const botWorkerPort = 8793;

export type BotWorkerAuthorization = Required<Pick<CompanionCloudOptions,
  'authenticate' | 'readAccountProfile' | 'readAccountAuthorization' | 'canUseHomeDevice'
>> & {
  check(): Promise<void>;
  withAccountAuthorizations?<T>(
    token: string,
    principal: CloudPrincipal,
    ownerKeys: readonly string[],
    run: () => T,
  ): Promise<T>;
};

export type BotWorkerAuthorizationSource = Pick<BotWorkerAuthorization,
  'authenticate' | 'readAccountProfile' | 'canUseHomeDevice' | 'check'
> & {
  readAuthorizations(token: string, ownerKeys: readonly string[]): Promise<{
    principal: CloudPrincipal;
    authorizations: readonly { ownerKey: string; access: CloudAccountAuthorization | null }[];
  }>;
};

/** 只在已复核的同一段同步业务代码内暴露授权读视图。 */
export function createScopedBotWorkerAuthorization(
  source: BotWorkerAuthorizationSource,
  ownerKeyOf: (identity: Pick<CloudPrincipal, 'region' | 'ownerId'>) => string,
): BotWorkerAuthorization {
  const contexts = new AsyncLocalStorage<{
    region: CloudPrincipal['region'];
    authorizations: ReadonlyMap<string, CloudAccountAuthorization | null>;
    active: boolean;
  }>();
  return {
    authenticate: token => source.authenticate(token),
    check: () => source.check(),
    readAccountProfile: principal => source.readAccountProfile(principal),
    canUseHomeDevice: (principal, deviceId) => source.canUseHomeDevice(principal, deviceId),
    readAccountAuthorization(identity) {
      const context = contexts.getStore();
      if (!context?.active || context.region !== identity.region) return null;
      return context.authorizations.get(ownerKeyOf(identity)) ?? null;
    },
    async withAccountAuthorizations(token, principal, ownerKeys, run) {
      const keys = new Set([ownerKeyOf(principal), ...ownerKeys]);
      const snapshot = await source.readAuthorizations(token, [...keys]);
      if (!sameIdentity(principal, snapshot.principal) ||
          Math.min(principal.expiresAt, snapshot.principal.expiresAt) <= Date.now())
        throw new CloudError(401, 'UNAUTHENTICATED');
      const authorizations = new Map(snapshot.authorizations.map(({ ownerKey, access }) => [ownerKey, access]));
      if (snapshot.authorizations.length !== keys.size ||
          [...keys].some(key => !authorizations.has(key)))
        throw new CloudError(503, 'ACCOUNT_AUTHORIZATION_UNAVAILABLE');
      const context = { region: principal.region, authorizations, active: true };
      return contexts.run(context, () => {
        try { return run(); }
        finally { context.active = false; }
      });
    },
  };
}

type GroupChatOptions = Pick<CompanionCloudOptions,
  'independentReplies' | 'groupTopicMode' | 'groupSlowmode' | 'groupBotReplyInThread' | 'groupMentionAudiences' | 'personalMentionHistory'>;

interface BotWorkerOptions extends GroupChatOptions, Pick<CompanionCloudOptions,
  'groupProject' | 'companionInstallRetirement' | 'peerInbox' | 'groupJoinControl' | 'groupMemberInvites' | 'groupBotInvites'> {
  publicBaseUrl: string;
  region: CloudPrincipal['region'];
  dataDirectory: string;
  authorization: BotWorkerAuthorization;
  storageEngine?: 'sqlite';
  workNotifications?: boolean;
  /** 正式入口固定监听；0 供回环测试使用。 */
  port?: number;
  drainTimeoutMs?: number;
  /** 仅由隔离演练宿主显式开启。 */
  isolatedDrain?: boolean;
}

export function readBotWorkerConfiguration(
  env: NodeJS.ProcessEnv = process.env,
  join: 'existing' | 'enabled' = 'existing',
  groupChat: 'compatible' | 'enabled' = 'compatible',
):
  GroupChatOptions & Pick<BotWorkerOptions, 'publicBaseUrl' | 'region' | 'dataDirectory' | 'storageEngine' | 'groupJoinControl'> & { bridgeKey: string } {
  const region = env.OLUME_BOT_REGION;
  if (region !== 'cn' && region !== 'global') throw new Error('BOT_WORKER_REGION_INVALID');
  const raw = env.OLUME_BOT_PUBLIC_URL ?? '';
  const publicUrl = URL.parse(raw);
  const domain = region === 'cn' ? 'olume.cn' : 'olume.ai';
  if (!publicUrl || publicUrl.protocol !== 'https:' || publicUrl.port ||
      (publicUrl.hostname !== domain && !publicUrl.hostname.endsWith('.' + domain)) ||
      (raw !== publicUrl.origin && raw !== publicUrl.origin + '/')) {
    throw new Error('BOT_WORKER_PUBLIC_URL_INVALID');
  }
  const dataDirectory = env.OLUME_BOT_DATA_DIR ?? '';
  if (!path.isAbsolute(dataDirectory) || path.normalize(dataDirectory) !== dataDirectory)
    throw new Error('BOT_WORKER_DATA_DIRECTORY_INVALID');
  const storageEngine = env.OLUME_BOT_STORAGE;
  if (storageEngine !== undefined && storageEngine !== 'sqlite')
    throw new Error('BOT_WORKER_STORAGE_INVALID');
  if (join === 'enabled' && storageEngine !== 'sqlite')
    throw new Error('BOT_WORKER_GROUP_JOIN_CONTROL_INVALID');
  const enabled = groupChat === 'enabled';
  if (enabled && join !== 'enabled') throw new Error('BOT_WORKER_GROUP_CHAT_REQUIRES_JOIN_CONTROL');
  return {
    publicBaseUrl: publicUrl.origin,
    region,
    dataDirectory,
    ...(storageEngine ? {
      storageEngine, groupJoinControl: join === 'enabled' ? true : 'existing',
      // 兼容期不宣告新能力，接受已发出的独立消息和带范围的提醒，保留群内已有规则。
      independentReplies: enabled ? true : 'accept',
      groupMentionAudiences: enabled ? true : 'accept',
      personalMentionHistory: 'accept',
      groupBotReplyInThread: enabled, groupSlowmode: enabled, groupTopicMode: enabled,
    } : {}),
    bridgeKey: readModelBridgeKey(env.OLUME_BOT_AUTH_BRIDGE_KEY_FILE ?? ''),
  };
}

function reply(response: ServerResponse, status: number, body: unknown) {
  if (response.destroyed || response.writableEnded) return true;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
  return true;
}

/** 独立进程只实例化 BOT 模块，复用原入口的正文期限和连接排空。 */
export async function createBotWorker({
  publicBaseUrl,
  region,
  dataDirectory,
  authorization,
  storageEngine,
  workNotifications,
  companionInstallRetirement,
  peerInbox,
  groupJoinControl,
  groupMemberInvites,
  groupBotInvites,
  independentReplies,
  groupTopicMode,
  groupProject,
  groupSlowmode,
  groupBotReplyInThread,
  groupMentionAudiences,
  personalMentionHistory,
  port = botWorkerPort,
  drainTimeoutMs = 10_000,
  isolatedDrain = false,
}: BotWorkerOptions) {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535 ||
      !Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs < 1)
    throw new Error('BOT_WORKER_LISTENER_INVALID');
  if (!path.isAbsolute(dataDirectory) || realpathSync(dataDirectory) !== dataDirectory)
    throw new Error('BOT_WORKER_DATA_DIRECTORY_INVALID');
  if (storageEngine === 'sqlite') {
    const objects = path.join(dataDirectory, 'objects');
    const database = path.join(objects, 'state.sqlite');
    if (!lstatSync(database, { throwIfNoEntry: false })?.isFile() || realpathSync(objects) !== objects)
      throw new Error('BOT_WORKER_OBJECT_STORAGE_REQUIRED');
  }
  if (groupJoinControl && port !== 0 && (storageEngine !== 'sqlite' || !authorization.withAccountAuthorizations))
    throw new Error('BOT_WORKER_GROUP_JOIN_BRIDGE_REQUIRED');
  const openStorage = storageEngine === 'sqlite'
    ? (await import('./companion-cloud/modelStorage.ts')).openSqliteModelStorage
    : undefined;
  if (isolatedDrain && !openStorage) throw new Error('BOT_DRAIN_REQUIRES_SQLITE');
  let connections = 0;
  let handling = 0;
  const drain = isolatedDrain ? createBotWorkerDrain({
    directory: dataDirectory,
    busy: (): boolean => connections !== 0 || handling !== 0 || service.hasPendingTransfers(),
    check: () => authorization.check(),
    close,
  }) : undefined;
  const service = createCompanionCloud({
    ...authorization,
    dataDir: dataDirectory,
    region,
    openStorage,
    claimsPaused: drain?.claimsPaused,
    groupSingleSpeaker: true,
    independentReplies,
    groupTopicMode,
    groupProject,
    groupSlowmode,
    groupBotReplyInThread,
    groupMentionAudiences,
    personalMentionHistory,
    groupAvatar: true,
    groupJoinControl,
    groupMemberInvites,
    groupBotInvites,
    // 以下三项仅供临时回环实例联验，固定服务端口保持原协议。
    workNotifications: port === 0 && workNotifications === true,
    companionInstallRetirement: port === 0 && companionInstallRetirement === true,
    peerInbox: port === 0 && peerInbox === true,
    objects: {
      publicBaseUrl,
      allowLoopback: new URL(publicBaseUrl).protocol === 'http:',
      storageMode: storageEngine,
    },
  });
  const shutdown = new AbortController();
  const upgrades = new Set<Duplex>();
  let closing: Promise<void> | undefined;
  const server = createAccountHttpServer({
    publicUrl: publicBaseUrl,
    shutdownSignal: shutdown.signal,
    async beforeHandle(request, response) {
      if (closing) return reply(response, 503, { error: { code: 'SERVICE_STOPPING' } });
      if (request.method === 'GET' && request.url === '/healthz')
        return reply(response, 200, { status: 'ok' });
      if (drain && !drain.admitsRequests())
        return reply(response, 503, { error: { code: 'SERVICE_UNAVAILABLE' } });
      if (request.method === 'GET' && request.url === '/readyz') {
        try {
          await authorization.check();
          if (!closing) return reply(response, 200, { status: 'ok' });
        } catch { /* 桥故障和关闭均返回可重试状态。 */ }
        return reply(response, 503, { error: { code: 'SERVICE_UNAVAILABLE' } });
      }
      const pathname = new URL(request.url ?? '/', publicBaseUrl).pathname;
      if (isBotCloudHttpPath(pathname)) {
        // 客户端可能在授权桥返回前就断开，不能只数仍在传输的连接。
        handling++;
        try {
          if (await service.handleHttp(request, response)) return true;
        } finally {
          handling--;
        }
      }
      return reply(response, 404, { error: { code: 'NOT_FOUND' } });
    },
    handle: async () => new Response(null, { status: 404 }),
  });
  // 保守计入还没发完请求头的 TCP、上传下载、空闲保活和 WS。不得主动清连接换取零值。
  if (drain) server.on('connection', socket => {
    connections++;
    socket.once('close', () => connections--);
  });
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const target = request.url ?? '';
    const pathname = target.startsWith('/') && !target.startsWith('//')
      ? URL.parse(target, publicBaseUrl)?.pathname : undefined;
    if (drain && !drain.admitsRequests()) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (closing || pathname !== BOT_CLOUD_WEB_SOCKET_PATH) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    upgrades.add(socket);
    socket.once('close', () => upgrades.delete(socket));
    void service.handleUpgrade(request, socket, head).catch(() => socket.destroy());
  });
  function abortConnections() {
    shutdown.abort();
    server.closeAllConnections();
    for (const socket of upgrades) socket.destroy();
  }
  function close(): Promise<void> {
    return closing ??= (async () => {
      drain?.stop();
      const httpClosed = new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
      const timeout = setTimeout(abortConnections, drainTimeoutMs);
      timeout.unref();
      try {
        const results = await Promise.allSettled([service.close(), httpClosed]);
        if (results.some(result => result.status === 'rejected'))
          throw new Error('BOT_WORKER_SHUTDOWN_FAILED');
      } finally {
        clearTimeout(timeout);
        abortConnections();
      }
    })();
  }

  try {
    server.listen(port, botWorkerHost);
    await once(server, 'listening');
  } catch (error) {
    await service.close();
    abortConnections();
    throw error;
  }
  return { server, close, drain };
}
