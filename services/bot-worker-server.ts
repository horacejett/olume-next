import { networkInterfaces } from 'node:os';
import { BotAuthBridgeError, createBotAuthClient } from './bot-auth-bridge.ts';
import { botOwnerKey } from './bot-owner-key.ts';
import {
  createBotWorker,
  createScopedBotWorkerAuthorization,
  readBotWorkerConfiguration,
} from './bot-worker.ts';
import { CloudError } from './companion-cloud/store.ts';
import { startConfiguredRuntimeHealth } from './runtime-health.ts';

async function bridgeOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof BotAuthBridgeError)
      throw error.status === 401
        ? new CloudError(401, 'UNAUTHENTICATED')
        : new CloudError(503, 'ACCOUNT_AUTHORIZATION_UNAVAILABLE');
    throw error;
  }
}

// 随独立 BOT 版本回退。兼容版只执行已有群规则，切换到开启版前须先验证兼容版。
const groupJoinRelease = 'enabled' as const;
// 开启新签发后，回退版本必须识别普通成员链接和关联申请。
const groupMemberInvites = true;
// 允许修改 BOT 邀请策略前，前一版必须已能执行管理员限制。
const groupBotInvites = false;
// 先发布 compatible 并核验同库回退，再随独立 BOT 版本切换到 enabled。环境变量不能开启。
const groupChatRelease = 'enabled' as const;

async function main() {
  if (process.getuid?.() === 0) throw new Error('BOT_WORKER_REQUIRES_SERVICE_USER');
  const { bridgeKey, ...config } = readBotWorkerConfiguration(process.env, groupJoinRelease, groupChatRelease);
  const client = createBotAuthClient({ key: bridgeKey });
  const authorization = createScopedBotWorkerAuthorization({
    authenticate: token => bridgeOperation(() => client.authenticate(token)),
    readAccountProfile: principal => bridgeOperation(() => client.readAccountProfile(principal)),
    readAuthorizations: (token, ownerKeys) =>
      bridgeOperation(() => client.readAuthorizations(token, ownerKeys)),
    canUseHomeDevice: (principal, deviceId) =>
      bridgeOperation(() => client.canUseHomeDevice(principal, deviceId)),
    check: () => client.check(),
  }, botOwnerKey);
  // 仅限没有外部网络接口的隔离演练，普通启动不创建任何控制通道。
  const isolatedDrain = process.argv.includes('--isolated-drain');
  if (isolatedDrain && (!process.connected || !process.send || process.platform !== 'linux' ||
      Object.values(networkInterfaces()).flat().some(address => !address?.internal)))
    throw new Error('BOT_DRAIN_REQUIRES_ISOLATED_IPC');
  const starting = createBotWorker({ ...config, authorization, isolatedDrain, groupMemberInvites, groupBotInvites });
  let stopping = false;
  let stopHealth: (() => void) | undefined;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    stopHealth?.();
    void starting.then(worker => worker.close()).catch(() => {
      console.error('OLUME BOT 服务关闭失败，请核对进程和存储锁。');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const worker = await starting;
  const { drain } = worker;
  if (drain) {
    const disconnected = () => {
      if (drain.disconnect()) stop();
    };
    if (!process.connected) disconnected();
    else {
      process.once('disconnect', disconnected);
      process.on('message', async message => {
        try {
          const result = await drain.control(message);
          if (process.connected) process.send?.(result, error => {
            if (error) disconnected();
          });
        } catch {
          process.exitCode = 1;
          stop();
        }
      });
      // 释放监听后，进程不因 IPC 仍连接而滞留。
      process.channel?.unref();
    }
  }
  worker.server.on('error', () => {
    console.error('OLUME BOT 服务监听失败。');
    process.exitCode = 1;
    stop();
  });
  if (!stopping) {
    stopHealth = startConfiguredRuntimeHealth('bot');
    console.info('OLUME BOT 服务已启动。');
  }
}

void main().catch(() => {
  console.error('OLUME BOT 服务启动失败，请核对配置和存储锁。');
  process.exitCode = 1;
});
